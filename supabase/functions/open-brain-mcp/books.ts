// Books read (11 Dec 2026, Stewart: "I would like to log every book I read,
// review all the books on a year by year basis, write notes about each, and
// rate them, and link them to other books and ideas").
//
// A book is an ordinary note tagged "Book", so his words about it, its links
// and its search all work as they do for any note. Two facts sit in its
// metadata beside author and title:
//   finished_date  YYYY-MM-DD, the day he finished it (what the year view uses)
//   rating         1 to 5 whole stars
//   reads          (from 11 Dec 2026, evening) every time he read it, oldest
//                  first: "YYYY-MM-DD" (the day finished), "YYYY" (about that
//                  year: "I'll just have to take a guess") or "before" (read
//                  before, no date). A reread adds one. finished_date stays as
//                  the latest exact day, so older readers still work; a note
//                  with no reads reads its finished_date as its only read.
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
  reads?: string[];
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
    reads: readsOf(m),
  };
}

// ---------- reads: when, roughly when, or just "before" ----------

/** One read, as typed or said: a day, a year, or "before"; null if neither. */
export function checkRead(r: unknown): string | null {
  const s = typeof r === "number" ? String(r) : typeof r === "string" ? r.trim().toLowerCase() : "";
  if (s === "before") return "before";
  if (/^\d{4}$/.test(s)) { const y = +s; return y >= 1900 && y <= 2100 ? s : null; }
  return checkDay(s);
}
const readKey = (r: string) => (r === "before" ? "0000" : r.length === 4 ? r + "-00-00" : r);
/** Oldest first; "before" first of all, a rough year before that year's days. */
export function sortReads(reads: string[]): string[] {
  return [...reads].sort((a, b) => (readKey(a) < readKey(b) ? -1 : readKey(a) > readKey(b) ? 1 : 0));
}
/** A note's reads: its reads list, else its finished_date as the one read. */
export function readsOf(meta: Record<string, unknown>): string[] {
  if (Array.isArray(meta.reads)) {
    const ok = (meta.reads as unknown[]).map(checkRead).filter((r): r is string => !!r);
    return sortReads(ok.filter((r, i) => r !== "before" || ok.indexOf(r) === i));
  }
  const day = checkDay(meta.finished_date);
  return day ? [day] : [];
}
/** Metadata with these reads written, and finished_date kept as the latest
 *  exact day (or removed when there is none). */
export function withReads(meta: Record<string, unknown>, reads: string[]): Record<string, unknown> {
  const out = { ...meta };
  const list = sortReads(reads.map(checkRead).filter((r): r is string => !!r));
  const clean = list.filter((r, i) => r !== "before" || list.indexOf(r) === i);
  if (clean.length) out.reads = clean; else delete out.reads;
  const days = clean.filter((r) => r.length === 10);
  if (days.length) out.finished_date = days[days.length - 1]; else delete out.finished_date;
  return out;
}
/** A read added (a reread, or the first). "before" is only added to a book
 *  with no reads at all, and an identical read is not added twice. */
export function addRead(reads: string[], r: string): string[] {
  if (r === "before" && reads.length) return reads;
  if (reads.includes(r)) return reads;
  return sortReads([...reads, r]);
}
/** A read as words: "20/11/2026", "about 2019", "read before, no date". */
export function readWords(r: string): string {
  if (r === "before") return "read before, no date";
  if (r.length === 4) return `about ${r}`;
  const [y, m, d] = r.split("-");
  return `${d}/${m}/${y}`;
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

/** Books read, newest year first. A book shows in every year he read it (a
 *  reread is another row); within a year, the latest day first, then those
 *  dated only "about" the year. Books read before with no date at all come back
 *  apart, as do book notes with no reads yet, so the page can ask. */
export type ReadRow = { book: Book; read: string; nth: number; times: number };
export function booksByYear(books: Book[]): { years: { year: string; books: Book[]; rows: ReadRow[] }[]; before: Book[]; undated: Book[]; want: Book[] } {
  const readsFor = (b: Book) => b.reads ?? (b.finished_date ? [b.finished_date] : []);
  const byYear = new Map<string, ReadRow[]>();
  const before: Book[] = [];
  const undated: Book[] = [];
  for (const b of books) {
    if (b.want_to_read) continue;
    const reads = readsFor(b);
    const dated = reads.filter((r) => r !== "before");
    if (!reads.length) { undated.push(b); continue; }
    if (!dated.length) { before.push(b); continue; }
    reads.forEach((r, i) => {
      if (r === "before") return;
      const y = r.slice(0, 4);
      if (!byYear.has(y)) byYear.set(y, []);
      byYear.get(y)!.push({ book: b, read: r, nth: i + 1, times: reads.length });
    });
  }
  const years = [...byYear.keys()].sort().reverse().map((year) => {
    const rows = byYear.get(year)!.sort((a, b) => (readKey(b.read) < readKey(a.read) ? -1 : readKey(b.read) > readKey(a.read) ? 1 : a.book.title.localeCompare(b.book.title)));
    return { year, rows, books: rows.map((r) => r.book) };
  });
  const byTitle = (a: Book, b: Book) => a.title.localeCompare(b.title);
  return {
    years,
    before: before.sort(byTitle),
    undated: undated.sort(byTitle),
    want: books.filter((b) => b.want_to_read).sort(byTitle),
  };
}

function stars(n: number | null): string {
  return n ? "★".repeat(n) + "☆".repeat(5 - n) : "no rating";
}

/** Plain text for an AI client or Marvin: one line a read. */
export function booksAsText(books: Book[], year?: string): string {
  const g = booksByYear(books);
  const years = year ? g.years.filter((y) => y.year === year) : g.years;
  const beforeLine = !year && g.before.length
    ? `\n\nRead before, no date: ${g.before.length} book${g.before.length === 1 ? "" : "s"}\n` + g.before.map((b) => `- ${b.title}${b.author ? ` by ${b.author}` : ""}, ${stars(b.rating)} (id: ${b.id})`).join("\n")
    : "";
  if (!years.length) return (year ? `No books finished in ${year} yet.` : "No books logged as finished yet.") + beforeLine;
  return years.map((y) => {
    const rated = y.books.filter((b) => b.rating);
    const avg = rated.length ? ` · average ${(rated.reduce((s, b) => s + b.rating!, 0) / rated.length).toFixed(1)} stars` : "";
    const lines = y.rows.map((r) => {
      const b = r.book;
      const when = r.read.length === 4 ? `finished about ${r.read}` : `finished ${readWords(r.read)}`;
      const again = r.nth > 1 ? `, read again (${ordinal(r.nth)} time)` : "";
      return `- ${b.title}${b.author ? ` by ${b.author}` : ""} — ${when}${again}, ${stars(b.rating)} (id: ${b.id})`;
    });
    return `${y.year}: ${y.rows.length} book${y.rows.length === 1 ? "" : "s"}${avg}\n${lines.join("\n")}`;
  }).join("\n\n") + beforeLine;
}

export function ordinal(n: number): string {
  const s = n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th";
  return n + s;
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
// Apple Books serves its pictures from is1-ssl.mzstatic.com, is2-ssl and so on.
const APPLE_ART = /^is\d-ssl\.mzstatic\.com$/;
export type CoverChoice = { url: string; thumb: string; label: string; source: string };

export function coverHostOk(url: unknown): boolean {
  try {
    const u = new URL(String(url));
    return u.protocol === "https:" && !u.port && !u.username && (COVER_HOSTS.includes(u.hostname) || APPLE_ART.test(u.hostname));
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
  status: "want" | "reading" | "read" | "dropped"; done_at: string | null; note_id: string | null;
  started?: string | null; tags?: string[] | null;
};

/** Reading now (11 Dec 2026, evening, Stewart: "a reading now section, so I can
 *  just have something very similar where I've just taken a picture of whatever
 *  it is I'm reading now"). A books_wanted line with status "reading"; a reread
 *  carries the book note's id. Latest started first. */
export function readingNow(rows: Wanted[]): Wanted[] {
  return rows.filter((r) => r.status === "reading")
    .sort((a, b) => ((a.started || a.added) < (b.started || b.added) ? 1 : (a.started || a.added) > (b.started || b.added) ? -1 : a.title.localeCompare(b.title)));
}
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
  const now = readingNow(rows);
  const nowText = now.length
    ? "Reading now: " + now.map((b) => `${b.title}${b.author ? ` by ${b.author}` : ""}${b.note_id ? " (reading it again)" : ""}${b.started ? `, since ${readWords(b.started)}` : ""}`).join("; ") + ".\n\n"
    : "Reading nothing at the moment.\n\n";
  const secs = wantedSections(rows);
  if (!secs.length) return nowText + "The want-to-read list is empty.";
  const n = secs.reduce((t, s) => t + s.books.length, 0);
  return nowText + `${n} book${n === 1 ? "" : "s"} to read.\n\n` + secs.map((s) => `${s.name}\n` + s.books.map((b) =>
    `- ${b.title}${b.author ? ` by ${b.author}` : ""}${b.year ? ` (${b.year})` : ""}${b.why ? `. ${b.why}` : ""} (id: ${b.id})`).join("\n")).join("\n\n");
}

/** A new book note made from a wanted line keeps the reason it was wanted. */
export function wantedNotes(why: string | null, notes: string | null): string {
  const parts = [];
  if (notes && notes.trim()) parts.push(notes.trim());
  if (why && why.trim()) parts.push(`Why I wanted to read it: ${why.trim()}`);
  return parts.join("\n\n");
}

// ---------- a photo of the book (12 Dec 2026) ----------
// Stewart: "The photo of the book doesn't find the book ... it needs to be able
// to find the book." Photo of the cover used to be kept as the cover and
// nothing more. Now the catalog's /identify-book route shows it to a vision
// model, which reads the title and author off the front (or the ISBN off the
// back), and the book lists confirm it.

export const IDENTIFY_PROMPT = `This is a photo of a book: its front cover, spine, back cover or title page.
Read what is printed on it and reply with JSON only, no code fences:
{"title": string|null, "author": string|null, "isbn": string|null, "side": "front"|"back"|"spine"|"page"|"other"}
- title: the book's title as printed, without the subtitle, series name, tagline or quotes from reviewers.
- author: the author's name as printed (several joined with ", "). Not a translator, illustrator or the writer of a foreword or blurb.
- isbn: the 13 digits printed beside or above the barcode (978… or 979…), or an ISBN-10, digits only. null if none can be read with certainty.
- side: which part of the book the photo shows.
If something cannot be read, use null. Never guess a book that is not shown.`;

export type SeenBook = { title: string | null; author: string | null; isbn: string | null; side: string };

/** The model's answer, forgiving of code fences and stray words around the
 *  JSON. null when it named nothing at all. */
export function parseSeenBook(text: unknown): SeenBook | null {
  const s = String(text ?? "");
  const m = /\{[\s\S]*\}/.exec(s);
  if (!m) return null;
  let o: Record<string, unknown>;
  try { o = JSON.parse(m[0]); } catch { return null; }
  const str = (v: unknown) => typeof v === "string" && v.trim() && !/^(null|unknown|n\/a)$/i.test(v.trim()) ? v.trim().replace(/\s+/g, " ").slice(0, 300) : null;
  const title = str(o.title), author = str(o.author);
  const isbn = isbn13(str(o.isbn));
  const side = ["front", "back", "spine", "page"].includes(String(o.side)) ? String(o.side) : "other";
  if (!title && !isbn) return null;
  return { title, author, isbn, side };
}

export type SearchHit = { title: string; author: string | null; year: string | null; isbn: string | null; source: string };

/** The first Open Library search.json doc with a title. */
export function hitFromOpenLibrary(json: unknown): SearchHit | null {
  const docs = Array.isArray((json as any)?.docs) ? (json as any).docs : [];
  const d = docs.find((x: any) => typeof x?.title === "string" && x.title.trim());
  if (!d) return null;
  const isbns: string[] = Array.isArray(d.isbn) ? d.isbn : [];
  return {
    title: d.title.trim(),
    author: Array.isArray(d.author_name) && d.author_name.length ? d.author_name.slice(0, 3).join(", ") : null,
    year: Number.isInteger(d.first_publish_year) ? String(d.first_publish_year) : null,
    isbn: isbns.map(isbn13).find(Boolean) || null,
    source: "Open Library",
  };
}

/** The first Google Books volume with a title. */
export function hitFromGoogle(json: unknown): SearchHit | null {
  const items = Array.isArray((json as any)?.items) ? (json as any).items : [];
  const v = items.map((it: any) => it?.volumeInfo).find((x: any) => typeof x?.title === "string" && x.title.trim());
  if (!v) return null;
  const ids: any[] = Array.isArray(v.industryIdentifiers) ? v.industryIdentifiers : [];
  const isbn = isbn13(ids.find((i) => i?.type === "ISBN_13")?.identifier) || isbn13(ids.find((i) => i?.type === "ISBN_10")?.identifier);
  return {
    title: v.title.trim(),
    author: Array.isArray(v.authors) && v.authors.length ? v.authors.join(", ") : null,
    year: /(\d{4})/.exec(String(v.publishedDate || ""))?.[1] || null,
    isbn: isbn || null,
    source: "Google Books",
  };
}

/** A search hit is only trusted when its title shares a real word with what
 *  was read off the photo: a search for a misread title can return anything. */
export function hitMatches(hit: SearchHit | null, seenTitle: string): boolean {
  if (!hit) return false;
  const words = (s: string) => new Set(normTitle(s).split(" ").filter((w) => w.length > 2));
  const a = words(hit.title), b = words(seenTitle);
  if (!a.size || !b.size) return normTitle(hit.title) === normTitle(seenTitle);
  return [...b].some((w) => a.has(w));
}

// ---------- Reading days: the streak and the log (30 Dec 2026) ----------
// The same rules as Health's habits, so there is one set to know: weeks start
// on Monday; the first missed day in a week is a free pass, which neither adds
// to the run nor ends it; a second miss in that week starts the count again.
// Today counts once he says he read, and is never a miss before it is over.
// Counting starts on the first day logged as read.
export type ReadingDay = { day: string; read: boolean; title: string | null; wanted_id: string | null };
export type ReadingRun = { today: string; streak: number; best: number; passes: string[]; days: ReadingDay[] };

const nextDay = (iso: string): string => {
  const d = new Date(iso + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

export function readingRun(rows: ReadingDay[], today: string): ReadingRun {
  const days = [...rows].filter((r) => r.day <= today).sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  const read = new Set(days.filter((d) => d.read).map((d) => d.day));
  const passes: string[] = [];
  let run = 0, best = 0, misses = 0;
  const first = days.find((d) => d.read)?.day;
  for (let d = first; d && d <= today; d = nextDay(d)) {
    if (new Date(d + "T12:00:00Z").getUTCDay() === 1) misses = 0;
    if (read.has(d)) { run++; if (run > best) best = run; continue; }
    if (d === today) break;
    misses++;
    if (misses > 1) run = 0;
    else if (run > 0) passes.push(d);
  }
  return { today, streak: run, best, passes, days };
}
