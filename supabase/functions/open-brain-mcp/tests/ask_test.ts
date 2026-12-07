// Tests for Ask Claude's request checks and message building.
//   deno run --no-config supabase/functions/open-brain-mcp/tests/ask_test.ts

import { askBody, checkAsk, toSources, webCitations } from "../ask.ts";

let pass = 0, fail = 0;
function eq(label: string, got: unknown, want: unknown) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++;
  else { fail++; console.log(`FAIL ${label}\n  got  ${g}\n  want ${w}`); }
}

eq("empty body", checkAsk(null), "Send a JSON body.");
eq("no question", checkAsk({ question: "  " }), "Ask a question.");
const r = checkAsk({ question: " What is this? ", scope: "nonsense", page: { title: "T", text: "x".repeat(30000) },
  history: [{ role: "system", content: "no" }, { role: "user", content: "hi" }] });
if (typeof r === "string") { fail++; console.log("FAIL valid request rejected"); } else {
  eq("trims question", r.question, "What is this?");
  eq("unknown scope falls back to page", r.scope, "page");
  eq("page text capped", r.page?.text?.length, 24000);
  eq("history keeps user and assistant only", r.history, [{ role: "user", content: "hi" }]);
}

const req = { question: "Q", scope: "web" as const, page: { view: "note", title: "Body scan", text: "Notes" }, history: [] };
const notes = toSources([{ id: "a", content: "First line\nmore", metadata: { title: "Teacher notes" } }, { id: "b", content: "Untitled body" }]);
eq("sources titled", notes.map((n) => n.title), ["Teacher notes", "Untitled body"]);
const body = askBody(req, notes, "m") as { model: string; plugins?: unknown; messages: { role: string; content: string }[] };
eq("web adds the plugin", body.plugins, [{ id: "web", max_results: 5 }]);
eq("question is last", body.messages[body.messages.length - 1], { role: "user", content: "Q" });
eq("archive numbered", body.messages[1].content.includes("[1] Teacher notes") && body.messages[1].content.includes("[2] Untitled body"), true);
eq("page scope has no plugin", (askBody({ ...req, scope: "page" }, [], "m") as { plugins?: unknown }).plugins, undefined);

eq("web citations", webCitations({ annotations: [
  { type: "url_citation", url_citation: { url: "https://a.example/x", title: "A" } },
  { type: "url_citation", url_citation: { url: "https://a.example/x", title: "A again" } },
  { type: "url_citation", url_citation: { url: "javascript:alert(1)", title: "bad" } },
] }), [{ title: "A", url: "https://a.example/x" }]);

console.log(`${pass} passed, ${fail} failed`);
if (fail) Deno.exit(1);
