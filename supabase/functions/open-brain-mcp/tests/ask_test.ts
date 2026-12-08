// Tests for Ask Claude: request checks, message building, and the tool loop
// (with a fake model and fake tools, no network or database).
//   deno run --no-config supabase/functions/open-brain-mcp/tests/ask_test.ts

import { ASK_LIMITS, askBody, askMessages, checkAsk, checkOnly, formatNote, formatNoteList, NoteRegistry, runAsk, webCitations } from "../ask.ts";

let pass = 0, fail = 0;
function eq(label: string, got: unknown, want: unknown) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++;
  else { fail++; console.log(`FAIL ${label}\n  got  ${g}\n  want ${w}`); }
}

// ---- checkAsk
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

// ---- the catalog's filter (8 Dec 2026)
const U = (i: number) => "00000000-0000-4000-8000-" + String(i).padStart(12, "0");
eq("no only, no filter", checkOnly(undefined), null);
eq("empty ids, no filter", checkOnly({ ids: [] }), null);
eq("junk ids dropped", checkOnly({ ids: [U(1), "x';drop", 5, U(1)], label: "  #Bees   hiding 2 tags " }), { ids: [U(1)], label: "#Bees hiding 2 tags" });
eq("ids capped", checkOnly({ ids: Array.from({ length: ASK_LIMITS.onlyMax + 5 }, (_, i) => U(i)) })!.ids.length, ASK_LIMITS.onlyMax);
const withOnly = checkAsk({ question: "Q", scope: "brain", only: { ids: [U(1), U(2)], label: "#Bees" } });
eq("checkAsk keeps only", typeof withOnly === "string" ? withOnly : withOnly.only, { ids: [U(1), U(2)], label: "#Bees" });
const plain = checkAsk({ question: "Q", scope: "brain" });
eq("checkAsk without only has none", typeof plain === "string" ? plain : "only" in plain, false);
if (typeof withOnly !== "string") {
  eq("filter told to Claude", askMessages(withOnly)[0].content.includes("filtered his notes to 2 notes (#Bees)"), true);
  eq("page scope ignores the filter", askMessages({ ...withOnly, scope: "page" })[0].content.includes("filtered his notes"), false);
}
eq("no filter, no filter text", askMessages({ question: "Q", scope: "brain" })[0].content.includes("filtered his notes"), false);

// ---- bodies
const req = { question: "Q", scope: "web" as const, page: { view: "note", title: "Body scan", text: "Notes" }, history: [] };
const msgs = askMessages(req);
eq("question is last", msgs[msgs.length - 1], { role: "user", content: "Q" });
eq("tool instructions in brain/web", msgs[0].content.includes("search_notes"), true);
eq("no tool instructions in page", askMessages({ ...req, scope: "page" })[0].content.includes("search_notes"), false);
const b1 = askBody(req, msgs, "m", true, true) as Record<string, unknown>;
eq("web plugin on first round", b1.plugins, [{ id: "web", max_results: 5 }]);
eq("no web plugin later", (askBody(req, msgs, "m", true, false) as Record<string, unknown>).plugins, undefined);
eq("tools offered", (b1.tools as unknown[]).length, 3);
eq("last round forbids tools", (askBody(req, msgs, "m", false, false) as Record<string, unknown>).tool_choice, "none");
eq("page scope has no tools", (askBody({ ...req, scope: "page" }, msgs, "m", true) as Record<string, unknown>).tools, undefined);

// ---- registry and formatting
const reg = new NoteRegistry();
const rows = [
  { id: "aaaaaaaa-0000-4000-8000-000000000001", content: "Bare sensation, not ideas.", created_at: "2026-11-28T09:00:00Z", metadata: { title: "Teacher notes", type: "reference", topics: ["MTTC"] } },
  { id: "aaaaaaaa-0000-4000-8000-000000000002", content: "Firmness, lightness, warmth.", created_at: "2026-11-19T09:00:00Z", metadata: { title: "Five elements", type: "reference", topics: ["Buddhism"] } },
];
const listed = formatNoteList(rows, reg, "Search");
eq("list numbers notes", listed.includes("[1] Teacher notes · 2026-11-28 · reference · #MTTC") && listed.includes("[2] Five elements"), true);
eq("same note keeps its number", formatNoteList([rows[1]], reg, "Again").includes("[2] Five elements"), true);
eq("idFor number", reg.idFor("2"), rows[1].id);
eq("idFor [n]", reg.idFor("[1]"), rows[0].id);
eq("idFor unknown number", reg.idFor("9"), null);
eq("idFor raw id", reg.idFor("bbbbbbbb-0000-4000-8000-000000000003"), "bbbbbbbb-0000-4000-8000-000000000003");
const long = { ...rows[0], content: "y".repeat(ASK_LIMITS.openChars + 50) };
eq("open caps long notes", formatNote(long, reg).includes("[… 50 more characters not shown]"), true);
eq("empty list says so", formatNoteList([], reg, "H"), "H\nNo notes found.");

// ---- the loop
{
  const calls: Record<string, unknown>[] = [];
  const script = [
    { tool_calls: [{ id: "t1", function: { name: "search_notes", arguments: JSON.stringify({ query: "body scan" }) } }] },
    { tool_calls: [{ id: "t2", function: { name: "open_note", arguments: JSON.stringify({ note: "2" }) } }] },
    { content: "Bare sensation [1]; the five elements [2]. Not [7]." },
  ];
  const out = await runAsk({ ...req, scope: "brain" }, "m",
    async (body) => { calls.push(body); return { message: script[calls.length - 1] as never, model: "anthropic/claude-x" }; },
    async (name, args, rg) => name === "search_notes"
      ? { text: formatNoteList(rows, rg, "S"), detail: `Searched “${args.query}”` }
      : { text: formatNote(rows[1], rg), detail: "Opened “Five elements”" });
  eq("loop answers", out.answer, "Bare sensation [1]; the five elements [2]. Not [7].");
  eq("cited notes only, unknown [7] dropped", out.notes, [{ n: 1, id: rows[0].id, title: "Teacher notes" }, { n: 2, id: rows[1].id, title: "Five elements" }]);
  eq("steps recorded", out.steps.map((s) => s.detail), ["Searched “body scan”", "Opened “Five elements”"]);
  eq("three model calls", calls.length, 3);
  const third = calls[2].messages as { role: string; tool_call_id?: string }[];
  eq("tool results fed back", third.filter((m) => m.role === "tool").map((m) => m.tool_call_id), ["t1", "t2"]);
  eq("model reported", out.model, "anthropic/claude-x");
}
{
  // A model that never stops calling tools is cut off and made to answer.
  let n = 0;
  const out = await runAsk({ ...req, scope: "brain" }, "m",
    async (body) => { n++; return { message: (body.tool_choice === "none" ? { content: "Done." } : { tool_calls: [{ id: "x" + n, function: { name: "search_notes", arguments: "{}" } }] }) as never }; },
    async () => ({ text: "nothing", detail: "" }));
  eq("rounds capped", n, ASK_LIMITS.rounds);
  eq("forced answer", out.answer, "Done.");
}
{
  // A tool that throws becomes an error message, not a failed question.
  const script = [{ tool_calls: [{ id: "e", function: { name: "list_notes", arguments: "not json" } }] }, { content: "Sorry." }];
  let i = 0;
  const out = await runAsk({ ...req, scope: "brain" }, "m", async () => ({ message: script[i++] as never }),
    async () => { throw new Error("db down"); });
  eq("tool error survives", out.answer, "Sorry.");
}

eq("web citations", webCitations({ annotations: [
  { type: "url_citation", url_citation: { url: "https://a.example/x", title: "A" } },
  { type: "url_citation", url_citation: { url: "https://a.example/x", title: "A again" } },
  { type: "url_citation", url_citation: { url: "javascript:alert(1)", title: "bad" } },
] }), [{ title: "A", url: "https://a.example/x" }]);

console.log(`${pass} passed, ${fail} failed`);
if (fail) Deno.exit(1);
