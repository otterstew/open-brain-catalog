// Shelves and tags for Books (31 Dec 2026). The rules, with
// no database in them; index.ts does the reading and writing.
// Tests: tests/shelves_test.ts

import { BOOK_TAG, WANT_TAG } from "./books.ts";

const oneLine = (s: unknown) => String(s ?? "").replace(/\s+/g, " ").trim();

export function checkShelfName(name: unknown): { name: string } | { problem: string } {
  const n = oneLine(name);
  if (!n) return { problem: "The shelf needs a name." };
  if (n.length > 60) return { problem: "That name is too long for a shelf." };
  if (["reading now", "want to read", "finished"].includes(n.toLowerCase())) return { problem: `Books already has “${n}”.` };
  return { name: n };
}

/** A book's own tags: not the two that only say it is a book. No repeats. */
export function cleanTags(tags: unknown): string[] {
  const out: string[] = [];
  for (const t of Array.isArray(tags) ? tags : []) {
    const n = oneLine(t).replace(/^#/, "").slice(0, 60);
    if (!n || [BOOK_TAG, WANT_TAG].some((x) => x.toLowerCase() === n.toLowerCase())) continue;
    if (!out.some((x) => x.toLowerCase() === n.toLowerCase())) out.push(n);
  }
  return out.slice(0, 40);
}

/** The note's topics once a finished book brings its tags along. */
export function withTags(topics: unknown, tags: unknown): string[] {
  const out = (Array.isArray(topics) ? topics : []).map(String);
  for (const t of cleanTags(tags)) if (!out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
  return out;
}

/** One book, named by its note or its line on a list: exactly one of the two. */
export function bookRef(r: unknown): { note_id: string } | { wanted_id: string } | null {
  const o = (r || {}) as Record<string, unknown>;
  const id = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const note = typeof o.note_id === "string" && id.test(o.note_id), line = typeof o.wanted_id === "string" && id.test(o.wanted_id);
  if (note === line) return null;
  return note ? { note_id: o.note_id as string } : { wanted_id: o.wanted_id as string };
}

export type ShelfRow = { id: string; name: string; position: number };
export type PlaceRow = { shelf_id: string; note_id: string | null; wanted_id: string | null; added_at: string };
export type LineRow = { id: string; status: string; note_id: string | null };

/** The shelves as the page shows them. A line that became a note counts as the
 *  note, once; a line dropped from the list is left out until it is put back. */
export function shelvesOut(shelves: ShelfRow[], places: PlaceRow[], lines: LineRow[]): { id: string; name: string; books: ({ note_id: string } | { wanted_id: string })[] }[] {
  const line = new Map(lines.map((l) => [l.id, l]));
  return [...shelves].sort((a, b) => a.position - b.position || a.name.localeCompare(b.name)).map((s) => {
    const seen = new Set<string>(), books: ({ note_id: string } | { wanted_id: string })[] = [];
    for (const p of places.filter((x) => x.shelf_id === s.id).sort((a, b) => (a.added_at < b.added_at ? 1 : a.added_at > b.added_at ? -1 : 0))) {
      const l = p.wanted_id ? line.get(p.wanted_id) : null;
      const note = p.note_id || l?.note_id || null;
      if (!note && (!l || l.status === "dropped")) continue;
      const key = note || p.wanted_id!;
      if (seen.has(key)) continue;
      seen.add(key);
      books.push(note ? { note_id: note } : { wanted_id: p.wanted_id! });
    }
    return { id: s.id, name: s.name, books };
  });
}
