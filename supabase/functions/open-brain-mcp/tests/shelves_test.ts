// Tests for shelves and book tags.
//   deno run --no-config supabase/functions/open-brain-mcp/tests/shelves_test.ts

import { bookRef, checkShelfName, cleanTags, shelvesOut, withTags } from "../shelves.ts";

let pass = 0, fail = 0;
function eq(label: string, got: unknown, want: unknown) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++;
  else { fail++; console.log(`FAIL ${label}\n  got  ${g}\n  want ${w}`); }
}

eq("shelf name tidied", checkShelfName("  Sea   and shore "), { name: "Sea and shore" });
eq("shelf needs a name", "problem" in checkShelfName(" "), true);
eq("built-in names refused", "problem" in checkShelfName("Want to Read"), true);
eq("tags: no repeats, no Book", cleanTags(["Nature", "#nature", "Book", "Want to Read", " to reread "]), ["Nature", "to reread"]);
eq("tags follow a finished book", withTags(["Book", "Nature"], ["nature", "favourites"]), ["Book", "Nature", "favourites"]);

const N = "00000000-0000-4000-8000-000000000001", W = "00000000-0000-4000-8000-000000000002";
eq("a book by its note", bookRef({ note_id: N }), { note_id: N });
eq("a book by its line", bookRef({ wanted_id: W }), { wanted_id: W });
eq("not both", bookRef({ note_id: N, wanted_id: W }), null);
eq("not neither, nor nonsense", [bookRef({}), bookRef(null), bookRef({ note_id: "x" })], [null, null, null]);

const shelves = [{ id: "b", name: "Sea", position: 2 }, { id: "a", name: "Mind", position: 1 }];
const place = (shelf_id: string, note_id: string | null, wanted_id: string | null, added_at = "1") => ({ shelf_id, note_id, wanted_id, added_at });
const lines = [{ id: "w1", status: "want", note_id: null }, { id: "w2", status: "read", note_id: "n2" }, { id: "w3", status: "dropped", note_id: null }];
const out = shelvesOut(shelves, [place("a", "n1", null, "1"), place("a", null, "w1", "3"), place("a", null, "w2", "2"), place("a", "n2", null, "1"), place("a", null, "w3", "4"), place("a", null, "gone", "5")], lines);
eq("shelves in order, empty ones kept", out.map((s) => [s.name, s.books.length]), [["Mind", 3], ["Sea", 0]]);
eq("newest first; a finished book follows its note, once; dropped left out", out[0].books, [{ wanted_id: "w1" }, { note_id: "n2" }, { note_id: "n1" }]);

console.log(`${pass} passed, ${fail} failed`);
if (fail) Deno.exit(1);
