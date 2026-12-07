// Ask Claude from inside the catalog (7 Dec 2026).
//
// The app sends a question with a scope: "page" (only what is on screen),
// "brain" (the page plus the closest notes in the archive) or "web" (both of
// those plus a web search). The model is reached through OpenRouter, so it
// uses the OPENROUTER_API_KEY the function already has, and changing model is
// one line: ASK_MODEL below, or the ASK_MODEL secret.
//
// Nothing here writes to the archive. Claude answers; Stewart decides what, if
// anything, to save (the same "suggest, Stewart confirms" rule as the helpers).

export const ASK_MODEL_DEFAULT = "~anthropic/claude-sonnet-latest";
export const ASK_SCOPES = ["page", "brain", "web"] as const;
export type AskScope = typeof ASK_SCOPES[number];

export type AskTurn = { role: "user" | "assistant"; content: string };
export type AskPage = { view?: string; title?: string; text?: string };
export type AskSource = { id: string; title: string; snippet: string };
export type AskRequest = { question: string; scope: AskScope; page?: AskPage; history?: AskTurn[] };

export const ASK_LIMITS = { question: 4000, pageText: 24000, turns: 12, turnChars: 8000, notes: 8, noteChars: 3000 };

// Checks and trims what the browser sent. Returns an error string, or the
// cleaned request.
export function checkAsk(body: unknown): AskRequest | string {
  if (!body || typeof body !== "object") return "Send a JSON body.";
  const b = body as Record<string, unknown>;
  const question = typeof b.question === "string" ? b.question.trim() : "";
  if (!question) return "Ask a question.";
  if (question.length > ASK_LIMITS.question) return `Keep the question under ${ASK_LIMITS.question} characters.`;
  const scope = (ASK_SCOPES as readonly string[]).includes(b.scope as string) ? (b.scope as AskScope) : "page";
  const p = (b.page && typeof b.page === "object") ? b.page as Record<string, unknown> : {};
  const str = (v: unknown, n: number) => (typeof v === "string" ? v.slice(0, n) : undefined);
  const page: AskPage = { view: str(p.view, 40), title: str(p.title, 300), text: str(p.text, ASK_LIMITS.pageText) };
  const history = Array.isArray(b.history)
    ? (b.history as unknown[]).filter((t): t is AskTurn =>
        !!t && typeof t === "object" && ((t as AskTurn).role === "user" || (t as AskTurn).role === "assistant")
        && typeof (t as AskTurn).content === "string")
      .slice(-ASK_LIMITS.turns)
      .map((t) => ({ role: t.role, content: t.content.slice(0, ASK_LIMITS.turnChars) }))
    : [];
  return { question, scope, page, history };
}

const SYSTEM = `You are Claude, built into Open Brain: Stewart Morpurgo's personal notes app (his "second brain").
Answer in British English, plainly and briefly; use short paragraphs or a short list when it helps.
You are given what is on his screen, and sometimes notes found in his archive and results from the web.
Ground what you say in those. When you use one of his notes, cite it as [n] using the number it was given.
When something isn't in what you were given, say so rather than guessing.
You cannot change, save or delete anything in Open Brain; if he wants something saved, suggest the text and he will save it.`;

// Builds the chat messages sent to the model.
export function askMessages(req: AskRequest, notes: AskSource[]): { role: string; content: string }[] {
  const parts: string[] = [];
  const pg = req.page || {};
  if (pg.title || pg.text) {
    parts.push(`<screen view="${(pg.view || "unknown").replace(/"/g, "")}">\n${pg.title ? "Title: " + pg.title + "\n" : ""}${pg.text || ""}\n</screen>`);
  } else {
    parts.push("<screen>Nothing open: he is looking at a list.</screen>");
  }
  if (notes.length) {
    parts.push("<archive>\n" + notes.map((n, i) => `[${i + 1}] ${n.title}\n${n.snippet}`).join("\n\n") + "\n</archive>");
  }
  const scopeLine = req.scope === "page"
    ? "Answer from the screen only."
    : req.scope === "brain"
      ? "Answer from the screen and the archive notes."
      : "Answer from the screen, the archive notes and the web results.";
  return [
    { role: "system", content: SYSTEM },
    { role: "system", content: parts.join("\n\n") + "\n\n" + scopeLine },
    ...(req.history || []),
    { role: "user", content: req.question },
  ];
}

// The body for OpenRouter's chat completions endpoint.
export function askBody(req: AskRequest, notes: AskSource[], model: string) {
  const body: Record<string, unknown> = {
    model,
    messages: askMessages(req, notes),
    max_tokens: 1500,
  };
  if (req.scope === "web") body.plugins = [{ id: "web", max_results: 5 }];
  return body;
}

// Turns archive matches into numbered sources.
export function toSources(rows: { id: string; content?: string; metadata?: Record<string, unknown> }[]): AskSource[] {
  return rows.slice(0, ASK_LIMITS.notes).map((r) => {
    const title = String((r.metadata && (r.metadata as { title?: string }).title) || (r.content || "").split("\n")[0] || "Untitled").slice(0, 200);
    return { id: r.id, title, snippet: (r.content || "").slice(0, ASK_LIMITS.noteChars) };
  });
}

// Web citations OpenRouter attaches to the answer, as {title, url}.
export function webCitations(message: { annotations?: unknown[] } | undefined): { title: string; url: string }[] {
  const out: { title: string; url: string }[] = [];
  for (const a of (message?.annotations || []) as Record<string, unknown>[]) {
    const c = (a && (a.url_citation as Record<string, unknown>)) || null;
    if (c && typeof c.url === "string" && /^https?:\/\//.test(c.url)) {
      if (!out.some((x) => x.url === c.url)) out.push({ title: String(c.title || c.url).slice(0, 200), url: c.url });
    }
  }
  return out.slice(0, 8);
}
