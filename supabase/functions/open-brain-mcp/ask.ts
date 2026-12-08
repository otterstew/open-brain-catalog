// Ask Claude from inside the catalog (7 Dec 2026; agentic 7 Dec 2026).
//
// The app sends a question with a scope: "page" (only what is on screen),
// "brain" (the page, plus Claude searching the archive itself with read-only
// tools) or "web" (both, plus a web search). The model is reached through
// OpenRouter with the OPENROUTER_API_KEY the function already has; ASK_MODEL
// changes it.
//
// In "brain" and "web", Claude is not handed a fixed set of notes. It gets
// three tools — search_notes, list_notes, open_note — and calls them as often
// as it needs (up to ASK_LIMITS.rounds model calls), the way it would in a
// chat with the Open Brain connector. Every note any tool shows it is given a
// number, [1], [2]…, which Claude cites and the app turns into links.
//
// Nothing here writes to the archive. Claude answers; Stewart decides what, if
// anything, to save (the same "suggest, Stewart confirms" rule as the helpers).

// Haiku since 8 Dec 2026 (about a third of Sonnet's price); Sonnet was "~anthropic/claude-sonnet-latest".
export const ASK_MODEL_DEFAULT = "~anthropic/claude-haiku-latest";
export const ASK_SCOPES = ["page", "brain", "web"] as const;
export type AskScope = typeof ASK_SCOPES[number];

export type AskTurn = { role: "user" | "assistant"; content: string };
export type AskPage = { view?: string; title?: string; text?: string };
export type AskSource = { id: string; title: string; snippet: string };
// only: the notes the catalog is filtered to (8 Dec 2026). When it is set, the
// tools see those notes and no others; label says, in words, what the filter is.
export type AskOnly = { ids: string[]; label: string };
export type AskRequest = { question: string; scope: AskScope; page?: AskPage; history?: AskTurn[]; only?: AskOnly };

export const ASK_LIMITS = {
  question: 4000, pageText: 24000, turns: 12, turnChars: 8000,
  rounds: 10,          // model calls per question, the last one forced to answer
  listMax: 100,        // notes one list_notes or search_notes call may return
  openChars: 20000,    // characters of one note open_note returns
  toolChars: 160000,   // all tool output in one question, after which tools answer "budget spent"
  snippet: 240,
  onlyMax: 6000,       // note ids a filtered question may carry
};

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
  const only = checkOnly(b.only);
  return only ? { question, scope, page, history, only } : { question, scope, page, history };
}

// The filter's note ids, checked: uuid-shaped strings only, at most onlyMax.
// Anything else, or an empty list, means no filter.
export function checkOnly(v: unknown): AskOnly | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (!Array.isArray(o.ids)) return null;
  const ids = [...new Set((o.ids as unknown[]).filter((x): x is string => typeof x === "string" && /^[0-9a-f-]{8,40}$/i.test(x)))]
    .slice(0, ASK_LIMITS.onlyMax);
  if (!ids.length) return null;
  const label = typeof o.label === "string" ? o.label.replace(/\s+/g, " ").trim().slice(0, 200) : "";
  return { ids, label };
}

const SYSTEM = `You are Claude, built into Open Brain: Stewart Morpurgo's personal notes app (his "second brain", several hundred notes on meditation teaching, AI tools, work projects, his gîtes in Brittany, books, a daily journal and more).
Answer in British English, plainly and briefly; use short paragraphs or a short list when it helps. Dates day-first.
You are given what is on his screen.`;

const SYSTEM_TOOLS = `
You can read his whole archive with three read-only tools. Use them as much as the question needs before answering:
- search_notes finds notes by meaning (and by literal words). Try several phrasings, names and related terms; one search is rarely enough for a broad question.
- list_notes lists notes by tag, person, type or date range, newest first, up to 100 at a time. Use it for "everything about…", "how many…", "what did I do in November…".
- open_note returns a note's full text. Open the notes you rely on rather than answering from snippets, and follow linked notes when they matter.
Every note the tools show you has a number like [3]. Cite notes you use as [3], with the number exactly as given. Don't cite notes you haven't seen.
If after searching you still can't find something, say what you searched for and that it isn't there, rather than guessing.
You cannot change, save or delete anything; if he wants something kept, suggest the text and he will save it.`;

// Said when the question is limited to the notes he has filtered to.
export function onlyNote(only: AskOnly): string {
  return `\nHe has filtered his notes to ${only.ids.length} ${only.ids.length === 1 ? "note" : "notes"}${only.label ? " (" + only.label.replace(/[<>]/g, "") + ")" : ""}, and asked within that filter: the tools show you those notes and no others. If the answer may lie outside them, say so and suggest he asks again with "All notes".`;
}

const SYSTEM_PAGE = `
Answer from the screen only. If the answer needs the rest of his notes, say so and suggest switching to "Open Brain".`;

export const ASK_TOOLS = [
  { type: "function", function: {
    name: "search_notes",
    description: "Search the archive by meaning and literal words. Returns numbered notes with title, date, tags and a short snippet, best match first.",
    parameters: { type: "object", properties: {
      query: { type: "string", description: "What to look for, in words likely to appear in or describe the note." },
      limit: { type: "integer", description: "How many notes, 1–40. Default 12." },
    }, required: ["query"] } } },
  { type: "function", function: {
    name: "list_notes",
    description: "List notes newest first, filtered by tag, person, type and/or date. Returns numbered notes with title, date, tags and snippet. Use for broad, counting or time-based questions.",
    parameters: { type: "object", properties: {
      topic: { type: "string", description: "A tag, exactly as used (e.g. Meditation, Journal, MTTC, Gîtes)." },
      person: { type: "string", description: "A person named in notes." },
      type: { type: "string", enum: ["observation", "task", "idea", "reference", "person_note"] },
      since: { type: "string", description: "YYYY-MM-DD, inclusive." },
      until: { type: "string", description: "YYYY-MM-DD, inclusive." },
      limit: { type: "integer", description: "1–100. Default 30." },
    } } } },
  { type: "function", function: {
    name: "open_note",
    description: "Open one note by its number from a previous result (or its id) and return its full text, tags, people and linked notes.",
    parameters: { type: "object", properties: {
      note: { type: "string", description: "The note's number, e.g. \"3\", or its id." },
    }, required: ["note"] } } },
];

// A note as the tools return it.
export type NoteRow = { id: string; content?: string; created_at?: string; metadata?: Record<string, unknown> };

// Numbers every note the tools show, in order of first sight, so Claude can
// cite [n] and the app can link it.
export class NoteRegistry {
  private order: { id: string; title: string }[] = [];
  private byId = new Map<string, number>();
  num(id: string, title: string): number {
    const have = this.byId.get(id);
    if (have) return have;
    this.order.push({ id, title });
    this.byId.set(id, this.order.length);
    return this.order.length;
  }
  idFor(ref: string): string | null {
    const r = String(ref || "").trim().replace(/^\[|\]$/g, "");
    if (/^\d+$/.test(r)) return this.order[Number(r) - 1]?.id || null;
    return this.byId.has(r) ? r : (/^[0-9a-f-]{36}$/i.test(r) ? r : null);
  }
  get(n: number) { return this.order[n - 1]; }
  get size() { return this.order.length; }
}

export function noteTitle(r: NoteRow): string {
  const t = r.metadata && typeof r.metadata.title === "string" ? r.metadata.title.trim() : "";
  return (t || (r.content || "").replace(/\s+/g, " ").trim().slice(0, 80) || "Untitled").slice(0, 200);
}

function day(iso?: string) { return iso ? iso.slice(0, 10) : ""; }

// One line (and a snippet) per note, for search_notes and list_notes.
export function formatNoteList(rows: NoteRow[], reg: NoteRegistry, header: string): string {
  if (!rows.length) return header + "\nNo notes found.";
  return header + "\n" + rows.map((r) => {
    const m = r.metadata || {};
    const tags = Array.isArray(m.topics) ? (m.topics as string[]).map((t) => "#" + t).join(" ") : "";
    const snippet = (r.content || "").replace(/\s+/g, " ").trim().slice(0, ASK_LIMITS.snippet);
    return `[${reg.num(r.id, noteTitle(r))}] ${noteTitle(r)} · ${day(r.created_at)} · ${m.type || "note"}${tags ? " · " + tags : ""}\n    ${snippet}`;
  }).join("\n");
}

// A whole note, for open_note.
export function formatNote(r: NoteRow, reg: NoteRegistry): string {
  const m = r.metadata || {};
  const n = reg.num(r.id, noteTitle(r));
  const full = r.content || "";
  const body = full.length > ASK_LIMITS.openChars ? full.slice(0, ASK_LIMITS.openChars) + `\n[… ${full.length - ASK_LIMITS.openChars} more characters not shown]` : full;
  const list = (k: string) => Array.isArray(m[k]) ? (m[k] as string[]).join(", ") : "";
  return [
    `[${n}] ${noteTitle(r)}`,
    `Date: ${day(r.created_at)} · Type: ${m.type || "note"}`,
    list("topics") && `Tags: ${list("topics")}`,
    list("people") && `People: ${list("people")}`,
    m.source_name ? `Source: ${m.source_name}` : "",
    Array.isArray(m.linked_thought_ids) && (m.linked_thought_ids as string[]).length
      ? `Linked notes (open by id): ${(m.linked_thought_ids as string[]).slice(0, 12).join(", ")}` : "",
    "",
    body,
  ].filter((x) => x !== "").join("\n");
}

// The opening messages. In page scope there are no tools; otherwise Claude
// is told to use them.
export function askMessages(req: AskRequest): { role: string; content: string }[] {
  const pg = req.page || {};
  const screen = (pg.title || pg.text)
    ? `<screen view="${(pg.view || "unknown").replace(/"/g, "")}">\n${pg.title ? "Title: " + pg.title + "\n" : ""}${pg.text || ""}\n</screen>`
    : "<screen>Nothing open: he is looking at a list.</screen>";
  const today = new Date().toISOString().slice(0, 10);
  return [
    { role: "system", content: SYSTEM + (req.scope === "page" ? SYSTEM_PAGE : SYSTEM_TOOLS)
      + (req.scope !== "page" && req.only ? onlyNote(req.only) : "")
      + (req.scope === "web" ? "\nYou also have web results for this question; cite web sources by name." : "")
      + `\nToday is ${today}.` },
    { role: "system", content: screen },
    ...(req.history || []),
    { role: "user", content: req.question },
  ];
}

// The body for one call to OpenRouter's chat completions endpoint.
export function askBody(req: AskRequest, messages: unknown[], model: string, allowTools: boolean, firstRound = true) {
  const body: Record<string, unknown> = { model, messages, max_tokens: 2000 };
  if (req.scope !== "page") {
    body.tools = ASK_TOOLS;
    body.tool_choice = allowTools ? "auto" : "none";
  }
  // The web search runs once, on the first call: its results stay in the
  // conversation, and searching again every round would multiply the cost.
  if (req.scope === "web" && firstRound) body.plugins = [{ id: "web", max_results: 5 }];
  return body;
}

export type ToolCall = { id: string; type?: string; function: { name: string; arguments: string } };
export type ModelMessage = { role: string; content?: string | null; tool_calls?: ToolCall[]; annotations?: unknown[] };
export type AskStep = { tool: string; detail: string };

// Runs the conversation: call the model, run any tools it asks for, feed the
// results back, until it answers or the rounds run out (the last call is made
// with tools switched off, so it must answer). callModel and runTool are passed
// in so this can be tested without a network or a database.
export async function runAsk(
  req: AskRequest,
  model: string,
  callModel: (body: Record<string, unknown>) => Promise<{ message: ModelMessage; model?: string }>,
  runTool: (name: string, args: Record<string, unknown>, reg: NoteRegistry) => Promise<{ text: string; detail: string }>,
) {
  const reg = new NoteRegistry();
  const messages: unknown[] = askMessages(req);
  const steps: AskStep[] = [];
  let spent = 0, used = model, last: ModelMessage | null = null;
  const web: { title: string; url: string }[] = [];
  for (let round = 1; round <= ASK_LIMITS.rounds; round++) {
    const allow = round < ASK_LIMITS.rounds;
    const { message, model: m } = await callModel(askBody(req, messages, model, allow, round === 1));
    used = m || used; last = message;
    for (const w of webCitations(message)) if (!web.some((x) => x.url === w.url)) web.push(w);
    const calls = allow && req.scope !== "page" ? (message.tool_calls || []) : [];
    if (!calls.length) break;
    messages.push({ role: "assistant", content: message.content || "", tool_calls: calls });
    for (const c of calls) {
      let args: Record<string, unknown> = {};
      try { args = JSON.parse(c.function.arguments || "{}"); } catch (_) { /* empty args */ }
      let out: { text: string; detail: string };
      if (spent > ASK_LIMITS.toolChars) out = { text: "Reading budget for this question is spent: answer from what you have.", detail: "" };
      else {
        try { out = await runTool(c.function.name, args, reg); }
        catch (err) { out = { text: "Tool error: " + (err as Error).message, detail: "" }; }
      }
      spent += out.text.length;
      if (out.detail) steps.push({ tool: c.function.name, detail: out.detail });
      messages.push({ role: "tool", tool_call_id: c.id, content: out.text });
    }
  }
  const answer = String(last?.content || "").trim() || "No answer came back.";
  // Return only the notes the answer cites, keyed by their number.
  const cited = new Set<number>();
  for (const m of answer.matchAll(/\[(\d{1,3})\]/g)) { const n = Number(m[1]); if (reg.get(n)) cited.add(n); }
  const notes = [...cited].sort((a, b) => a - b).map((n) => ({ n, id: reg.get(n)!.id, title: reg.get(n)!.title }));
  return { answer, notes, steps, seen: reg.size, model: used, web: web.slice(0, 8) };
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
