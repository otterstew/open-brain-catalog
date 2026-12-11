// Books read (11 Dec 2026, Stewart: "I would like to log every book I read,
// review all the books on a year by year basis, write notes about each, and
// rate them, and link them to other books and ideas").
//
// A book is an ordinary note tagged "Book", so his words about it, its links
// and its search all work as they do for any note. Two facts sit in its
// metadata beside author and title:
//   finished_date  YYYY-MM-DD, the day he finished it (what the year view uses)
//   rating         1 to 5 whole stars
// The archive already held book notes before this (tagged "Book", author set
// to the book's author, first line "Title — Author (year)"); they become books
// read as soon as a finished date is set, and nothing about them is rewritten.
// A note also tagged "Want to Read" is a book he has not read yet.
//
// Pure: no network, no database. Tests: tests/books_test.ts.

export const BOOK_TAG = "Book";
export const WANT_TAG = "Want to Read";

export type BookNote = { id: string; content: string; created_at?: string; metadata: Record<string, unknown> };
export type Book = {
  id: string;
  title: string;
  author: string | null;
  finished_date: string | null;
  rating: number | null;
  want_to_read: boolean;
  links: number;
};

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A real calendar day written YYYY-MM-DD, or null. */
export function checkDay(s: unknown): string | null {
  if (typeof s !== "string") return null;
  const m = ISO.exec(s.trim());
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) return null;
  if (+m[1] < 1900) return null;
  return s.trim();
}

/** Whole stars 1–5; anything else is a problem worth saying, not a guess. */
export function checkRating(r: unknown): { rating: number } | { problem: string } {
  const n = typeof r === "string" ? Number(r.trim()) : r;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 5) {
    return { problem: "A rating is a whole number of stars from 1 to 5." };
  }
  return { rating: n };
}

/** For matching "I've finished Dune" to the note "Dune: Part One"-style
 *  titles: lower case, no accents, no leading article, no subtitle, letters
 *  and digits only. */
export function normTitle(s: string): string {
  return String(s || "")
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .split(/\s*[:—–]\s+|\s+-\s+/)[0]
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/^(the|a|an) /, "");
}

/** The first line of the older book notes: "Title — Author (2009)",
 *  "# Title — Author (2019)" or "Book note: Title by Author (…)". */
export function firstLineFacts(content: string): { title?: string; author?: string } {
  const line = String(content || "").split("\n").map((l) => l.trim()).find((l) => l && !l.startsWith("![")) || "";
  const clean = line.replace(/^#+\s*/, "").replace(/\s*\[[^\]]*\]\s*$/, "");
  let m = /^(.+?)\s+[—–]\s+(.+?)(?:\s*\((\d{4})\))?\s*$/.exec(clean);
  if (m) return { title: m[1].trim(), author: m[2].trim() };
  m = /^Book note:\s*(.+?)\s+by\s+([^(.]+?)(?:\s*\(.*)?$/i.exec(clean);
  if (m) return { title: m[1].trim(), author: m[2].trim() };
  return {};
}

/** What the archive says about one book note. The book's author is the note's
 *  author unless the note is Stewart's own writing about it, in which case the
 *  first line names the book's author. */
export function bookFrom(note: BookNote, owner = "Stewart Morpurgo"): Book {
  const m = note.metadata || {};
  const topics = Array.isArray(m.topics) ? (m.topics as string[]) : [];
  const line = firstLineFacts(note.content);
  let author = typeof m.author === "string" && m.author.trim() ? m.author.trim() : null;
  if ((!author || author === owner || author === "Claude") && line.author) author = line.author;
  if (author === owner || author === "Claude") author = null;
  const rating = checkRating(m.rating);
  return {
    id: note.id,
    title: (typeof m.title === "string" && m.title.trim()) || line.title || String(note.content || "").split("\n")[0].slice(0, 80),
    author,
    finished_date: checkDay(m.finished_date),
    rating: "rating" in rating ? rating.rating : null,
    want_to_read: topics.some((t) => String(t).toLowerCase() === WANT_TAG.toLowerCase()),
    links: Array.isArray(m.linked_thought_ids) ? (m.linked_thought_ids as unknown[]).length : 0,
  };
}

/** The book note a spoken or typed title means, if there is one. Exact (after
 *  normTitle) first; then one whose title starts with what was said, only if
 *  exactly one does, so "Dune" never quietly picks "Dune Messiah". */
export function findBook<T extends { title: string }>(books: T[], title: string): T | null {
  const want = normTitle(title);
  if (!want) return null;
  const exact = books.filter((b) => normTitle(b.title) === want);
  if (exact.length) return exact[0];
  const starts = books.filter((b) => normTitle(b.title).startsWith(want + " "));
  return starts.length === 1 ? starts[0] : null;
}

/** Tags for a book note: "Book" kept or added first; "Want to Read" dropped
 *  once it is finished. */
export function bookTopics(topics: unknown, finished: boolean): string[] {
  const list = (Array.isArray(topics) ? topics : []).map((t) => String(t)).filter(Boolean);
  const out = [BOOK_TAG, ...list.filter((t) => t.toLowerCase() !== BOOK_TAG.toLowerCase())];
  return finished ? out.filter((t) => t.toLowerCase() !== WANT_TAG.toLowerCase()) : out;
}

/** A new book note in the shape the older ones have: the first line says what
 *  the book is; his notes follow. */
export function newBookContent(title: string, author: string | null, notes: string | null): string {
  const head = author ? `${title.trim()} — ${author.trim()}` : title.trim();
  const body = (notes || "").trim();
  return body ? `${head}\n\n${body}` : head;
}

/** Notes added to a book that already has a note go at the end, dated, so
 *  nothing he wrote before is touched. */
export function appendNotes(content: string, notes: string, day: string): string {
  const [y, mo, d] = day.split("-");
  return `${String(content || "").replace(/\s+$/, "")}\n\n**${d}/${mo}/${y}:** ${notes.trim()}`;
}

/** Books read, newest year first; within a year the latest finished first.
 *  Books with no finished date (and not on the want-to-read list) come back
 *  apart, so the page can ask when they were finished. */
export function booksByYear(books: Book[]): { years: { year: string; books: Book[] }[]; undated: Book[]; want: Book[] } {
  const read = books.filter((b) => !b.want_to_read && b.finished_date);
  const byYear = new Map<string, Book[]>();
  for (const b of read) {
    const y = b.finished_date!.slice(0, 4);
    if (!byYear.has(y)) byYear.set(y, []);
    byYear.get(y)!.push(b);
  }
  const years = [...byYear.keys()].sort().reverse().map((year) => ({
    year,
    books: byYear.get(year)!.sort((a, b) => (b.finished_date! < a.finished_date! ? -1 : b.finished_date! > a.finished_date! ? 1 : a.title.localeCompare(b.title))),
  }));
  return {
    years,
    undated: books.filter((b) => !b.want_to_read && !b.finished_date).sort((a, b) => a.title.localeCompare(b.title)),
    want: books.filter((b) => b.want_to_read).sort((a, b) => a.title.localeCompare(b.title)),
  };
}

function stars(n: number | null): string {
  return n ? "★".repeat(n) + "☆".repeat(5 - n) : "no rating";
}

/** Plain text for an AI client or Marvin: one line a book. */
export function booksAsText(books: Book[], year?: string): string {
  const g = booksByYear(books);
  const years = year ? g.years.filter((y) => y.year === year) : g.years;
  if (!years.length) return year ? `No books finished in ${year} yet.` : "No books logged as finished yet.";
  return years.map((y) => {
    const rated = y.books.filter((b) => b.rating);
    const avg = rated.length ? ` · average ${(rated.reduce((s, b) => s + b.rating!, 0) / rated.length).toFixed(1)} stars` : "";
    const lines = y.books.map((b) => {
      const [yy, mm, dd] = b.finished_date!.split("-");
      return `- ${b.title}${b.author ? ` by ${b.author}` : ""} — finished ${dd}/${mm}/${yy}, ${stars(b.rating)} (id: ${b.id})`;
    });
    return `${y.year}: ${y.books.length} book${y.books.length === 1 ? "" : "s"}${avg}\n${lines.join("\n")}`;
  }).join("\n\n");
}

// ---------- the barcode on the back (11 Dec 2026) ----------
// Stewart: "I'd like to be able to photograph or scan the cover of the book as
// well." A book's barcode is its ISBN (978… or 979…). The server looks it up in
// Open Library, then Google Books, and keeps the cover in the note-photos
// bucket like any other photo, so the note never points at someone else's site.

/** An ISBN-13 from a scanned or typed code (ISBN-10s are converted), or null
 *  when the check digit is wrong. Hyphens and spaces are ignored. */
export function isbn13(raw: unknown): string | null {
  const s = String(raw ?? "").replace(/[\s-]/g, "").toUpperCase();
  if (/^97[89]\d{10}$/.test(s)) {
    const sum = [...s.slice(0, 12)].reduce((t, d, i) => t + Number(d) * (i % 2 ? 3 : 1), 0);
    return (10 - (sum % 10)) % 10 === Number(s[12]) ? s : null;
  }
  if (/^\d{9}[\dX]$/.test(s)) {
    const sum = [...s].reduce((t, d, i) => t + (d === "X" ? 10 : Number(d)) * (10 - i), 0);
    if (sum % 11) return null;
    const body = "978" + s.slice(0, 9);
    const c = (10 - ([...body].reduce((t, d, i) => t + Number(d) * (i % 2 ? 3 : 1), 0) % 10)) % 10;
    return body + c;
  }
  return null;
}

export type FoundBook = { isbn: string; title: string; author: string | null; year: string | null; cover_url: string | null; source: string };

/** Open Library's api/books?bibkeys=ISBN:…&jscmd=data answer. */
export function fromOpenLibrary(json: unknown, isbn: string): FoundBook | null {
  const rec = json && typeof json === "object" ? (json as Record<string, any>)[`ISBN:${isbn}`] : null;
  if (!rec || typeof rec.title !== "string" || !rec.title.trim()) return null;
  const authors = Array.isArray(rec.authors) ? rec.authors.map((a: any) => a?.name).filter(Boolean) : [];
  const year = /(\d{4})/.exec(String(rec.publish_date || ""))?.[1] || null;
  const cover = rec.cover?.large || rec.cover?.medium || null;
  return { isbn, title: rec.title.trim(), author: authors.length ? authors.join(", ") : null, year, cover_url: typeof cover === "string" ? cover : null, source: "Open Library" };
}

/** Google Books' volumes?q=isbn:… answer. Its thumbnail comes over http and
 *  with a curled page; https and zoom=1 is the plain cover. */
export function fromGoogleBooks(json: unknown, isbn: string): FoundBook | null {
  const v = (json as any)?.items?.[0]?.volumeInfo;
  if (!v || typeof v.title !== "string" || !v.title.trim()) return null;
  const thumb = v.imageLinks?.thumbnail || v.imageLinks?.smallThumbnail || null;
  return {
    isbn,
    title: v.title.trim(),
    author: Array.isArray(v.authors) && v.authors.length ? v.authors.join(", ") : null,
    year: /(\d{4})/.exec(String(v.publishedDate || ""))?.[1] || null,
    cover_url: typeof thumb === "string" ? thumb.replace(/^http:/, "https:").replace(/&edge=curl/, "") : null,
    source: "Google Books",
  };
}

/** The cover line a book note opens with, under its first line. */
export function withCover(content: string, path: string): string {
  const lines = String(content || "").split("\n");
  const first = lines.findIndex((l) => l.trim() && !l.trim().startsWith("!["));
  const at = first < 0 ? 0 : first + 1;
  const line = `![Cover](photo:${path})`;
  return [...lines.slice(0, at), "", line, ...lines.slice(at)].join("\n").replace(/\n{3,}/g, "\n\n").replace(/\s+$/, "");
}

// ---------- covers by title (11 Dec 2026) ----------
// Stewart: "Are you able to suggest book covers?" Search by title and author
// in Open Library and Google Books, show a few editions, keep the one he picks.
// Only these hosts are ever fetched for a cover, whatever a caller passes.
export const COVER_HOSTS = ["covers.openlibrary.org", "books.google.com", "books.googleusercontent.com"];
export type CoverChoice = { url: string; thumb: string; label: string; source: string };

export function coverHostOk(url: unknown): boolean {
  try {
    const u = new URL(String(url));
    return u.protocol === "https:" && COVER_HOSTS.includes(u.hostname);
  } catch { return false; }
}

/** Open Library search.json docs with a cover: one per work. */
export function coversFromOpenLibrary(json: unknown): CoverChoice[] {
  const docs = Array.isArray((json as any)?.docs) ? (json as any).docs : [];
  return docs.filter((d: any) => Number.isInteger(d?.cover_i) && d.cover_i > 0).map((d: any) => ({
    url: `https://covers.openlibrary.org/b/id/${d.cover_i}-L.jpg`,
    thumb: `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg`,
    label: [d.first_publish_year, Array.isArray(d.publisher) ? d.publisher[0] : null].filter(Boolean).join(", ") || "Open Library",
    source: "Open Library",
  }));
}

/** Google Books volumes with a picture: one per edition. */
export function coversFromGoogle(json: unknown): CoverChoice[] {
  const items = Array.isArray((json as any)?.items) ? (json as any).items : [];
  return items.map((it: any) => it?.volumeInfo).filter((v: any) => v?.imageLinks?.thumbnail || v?.imageLinks?.smallThumbnail).map((v: any) => {
    const raw = String(v.imageLinks.thumbnail || v.imageLinks.smallThumbnail).replace(/^http:/, "https:").replace(/&edge=curl/, "");
    return {
      url: raw,
      thumb: raw,
      label: [/(\d{4})/.exec(String(v.publishedDate || ""))?.[1], v.publisher].filter(Boolean).join(", ") || "Google Books",
      source: "Google Books",
    };
  });
}

/** Both lists, alternating so the first few show different sources, no
 *  repeats, only allowed hosts, at most `max`. */
export function mergeCovers(a: CoverChoice[], b: CoverChoice[], max = 8): CoverChoice[] {
  const out: CoverChoice[] = [];
  const seen = new Set<string>();
  for (let i = 0; out.length < max && (i < a.length || i < b.length); i++) {
    for (const c of [a[i], b[i]]) {
      if (!c || seen.has(c.url) || !coverHostOk(c.url) || !coverHostOk(c.thumb) || out.length >= max) continue;
      seen.add(c.url);
      out.push(c);
    }
  }
  return out;
}

// ---------- want to read (11 Dec 2026) ----------
// Stewart: "add a want to read list to books too instead of having it tagged
// under standard notes". A line in books_wanted, not a note; logging the book
// as read turns it into a book note and marks the line read.
export type Wanted = {
  id: string; title: string; author: string | null; year: number | null; why: string | null;
  section: string | null; cover: string | null; isbn: string | null; position: number; added: string;
  status: "want" | "read" | "dropped"; done_at: string | null; note_id: string | null;
};
export const RECENT_SECTION = "Added lately";

/** A new line from what was typed or said, or the problem with it. */
export function checkWanted(input: { title?: unknown; author?: unknown; year?: unknown; why?: unknown }):
  { row: { title: string; author: string | null; year: number | null; why: string | null } } | { problem: string } {
  const title = String(input.title ?? "").replace(/\s+/g, " ").trim();
  if (!title) return { problem: "Which book? The title is needed." };
  if (title.length > 300) return { problem: "That title is too long." };
  const author = String(input.author ?? "").replace(/\s+/g, " ").trim().slice(0, 300) || null;
  const y = input.year === undefined || input.year === null || input.year === "" ? null : Number(input.year);
  if (y !== null && (!Number.isInteger(y) || y < 1 || y > 2100)) return { problem: "The year is a whole year, like 2019." };
  const why = String(input.why ?? "").trim().slice(0, 4000) || null;
  return { row: { title, author, year: y, why } };
}

/** The list as it is read: lines added since the import first (newest first),
 *  then each original section in its own order. Only books still wanted. */
export function wantedSections(rows: Wanted[]): { name: string; books: Wanted[] }[] {
  const open = rows.filter((r) => r.status === "want");
  const recent = open.filter((r) => !r.section).sort((a, b) => (a.added < b.added ? 1 : a.added > b.added ? -1 : b.position - a.position));
  const names: string[] = [];
  for (const r of [...open].sort((a, b) => a.position - b.position)) if (r.section && !names.includes(r.section)) names.push(r.section);
  const out = recent.length ? [{ name: RECENT_SECTION, books: recent }] : [];
  for (const n of names) out.push({ name: n, books: open.filter((r) => r.section === n).sort((a, b) => a.position - b.position) });
  return out;
}

export function wantedAsText(rows: Wanted[]): string {
  const secs = wantedSections(rows);
  if (!secs.length) return "The want-to-read list is empty.";
  const n = secs.reduce((t, s) => t + s.books.length, 0);
  return `${n} book${n === 1 ? "" : "s"} to read.\n\n` + secs.map((s) => `${s.name}\n` + s.books.map((b) =>
    `- ${b.title}${b.author ? ` by ${b.author}` : ""}${b.year ? ` (${b.year})` : ""}${b.why ? `. ${b.why}` : ""} (id: ${b.id})`).join("\n")).join("\n\n");
}

/** A new book note made from a wanted line keeps the reason it was wanted. */
export function wantedNotes(why: string | null, notes: string | null): string {
  const parts = [];
  if (notes && notes.trim()) parts.push(notes.trim());
  if (why && why.trim()) parts.push(`Why I wanted to read it: ${why.trim()}`);
  return parts.join("\n\n");
}
