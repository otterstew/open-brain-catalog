// Tests for moving tags and headings.
//   deno run --no-config supabase/functions/open-brain-mcp/tests/tagplaces_test.ts
import { planHeadingChange, planTagMove, type SideRow, type TagRow } from "../tagplaces.ts";
let pass = 0, fail = 0;
function eq(label: string, got: unknown, want: unknown) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++; else { fail++; console.log(`FAIL ${label}\n  got  ${g}\n  want ${w}`); }
}
const tags: TagRow[] = [
  { topic: "MTTC", heading: "Practice", source: "stewart", parent_topic: null },
  { topic: "Talks", heading: "Practice", source: "stewart", parent_topic: "MTTC" },
  { topic: "Body scan", heading: "Practice", source: "stewart", parent_topic: "Talks" },
  { topic: "Buddhism", heading: "Traditions", source: "suggested", parent_topic: null },
  { topic: "Finance", heading: "Home & money", source: "stewart", parent_topic: null },
];
const sides: SideRow[] = [
  { heading: "Traditions", side: "personal", parent: null },
  { heading: "Practice", side: "personal", parent: "Traditions" },
  { heading: "Work & career", side: "work", parent: null },
];
// tags
eq("needs a tag", planTagMove(tags, { topic: " " }), { error: "Name the tag to move." });
let p = planTagMove(tags, { topic: "mttc", heading: "Traditions" }) as { write: TagRow[] };
eq("move to heading, sub-tags follow", p.write.map((r) => [r.topic, r.heading, r.parent_topic]),
  [["MTTC", "Traditions", null], ["Talks", "Traditions", "MTTC"], ["Body scan", "Traditions", "Talks"]]);
p = planTagMove(tags, { topic: "Finance", parent_topic: "Buddhism" }) as { write: TagRow[] };
eq("under a tag takes its heading", p.write[0], { topic: "Finance", heading: "Traditions", source: "stewart", parent_topic: "Buddhism" });
p = planTagMove(tags, { topic: "Body scan", parent_topic: null }) as { write: TagRow[] };
eq("promote to top of heading", p.write[0], { topic: "Body scan", heading: "Practice", source: "stewart", parent_topic: null });
eq("no loops", planTagMove(tags, { topic: "MTTC", parent_topic: "Body scan" }), { error: "“Body scan” is under “MTTC” already, so “MTTC” can't go under it." });
eq("not under itself", planTagMove(tags, { topic: "MTTC", parent_topic: "mttc" }), { error: "A tag can't sit under itself." });
eq("parent must have a heading", planTagMove(tags, { topic: "MTTC", parent_topic: "Nope" }), { error: "“Nope” has no heading yet: give it one first." });
p = planTagMove(tags, { topic: "Poetry", heading: "Books & Writing" }) as { write: TagRow[] };
eq("unheaded tag gets a heading (new heading ok)", p.write, [{ topic: "Poetry", heading: "Books & Writing", source: "stewart", parent_topic: null }]);
eq("unheaded tag needs a heading", planTagMove(tags, { topic: "Poetry" }), { error: "Choose a heading for this tag." });
// headings
let h = planHeadingChange(tags, sides, { heading: "practice", rename_to: "Meditation practice" }) as { tags: TagRow[]; sides: SideRow[]; removeSide?: string };
eq("rename carries tags", h.tags.map((r) => [r.topic, r.heading]), [["MTTC", "Meditation practice"], ["Talks", "Meditation practice"], ["Body scan", "Meditation practice"]]);
eq("rename keeps parent and side", h.sides[0], { heading: "Meditation practice", side: "personal", parent: "Traditions" });
eq("rename removes old side row", h.removeSide, "Practice");
h = planHeadingChange(tags, sides, { heading: "Traditions", rename_to: "Paths" }) as { tags: TagRow[]; sides: SideRow[] };
eq("sub-headings follow a rename", h.sides.map((s) => [s.heading, s.parent]), [["Paths", null], ["Practice", "Paths"]]);
eq("no loops in headings", planHeadingChange(tags, sides, { heading: "Traditions", parent: "Practice" }), { error: "“Practice” is under “Traditions” already." });
h = planHeadingChange(tags, sides, { heading: "Practice", parent: null }) as { tags: TagRow[]; sides: SideRow[] };
eq("to top level", h.sides[0], { heading: "Practice", side: "personal", parent: null });
h = planHeadingChange(tags, sides, { heading: "Home & money", rename_to: "Home" }) as { tags: TagRow[]; sides: SideRow[]; removeSide?: string };
eq("heading with no side row stays on both sides", [h.sides, h.removeSide], [[], undefined]);
h = planHeadingChange(tags, sides, { heading: "Home & money", parent: "Work & career" }) as { tags: TagRow[]; sides: SideRow[] };
eq("under a heading takes its side", h.sides[0], { heading: "Home & money", side: "work", parent: "Work & career" });
eq("name clash", planHeadingChange(tags, sides, { heading: "Practice", rename_to: "traditions" }), { error: "“traditions” is already a heading. Move its tags instead, or pick another name." });
eq("unknown heading", planHeadingChange(tags, sides, { heading: "Nope" }), { error: "There is no heading “Nope”." });
eq("side clash under parent", planHeadingChange(tags, sides, { heading: "Practice", side: "work" }), { error: "“Practice” sits under “Traditions”, which is personal. Move it to the top first." });
console.log(`${pass} passed, ${fail} failed`);
if (fail) Deno.exit(1);
