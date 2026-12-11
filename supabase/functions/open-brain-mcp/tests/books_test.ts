// Tests for books read: facts from a note, matching a spoken title, the year view.
//   deno run --no-config supabase/functions/open-brain-mcp/tests/books_test.ts

import { appendNotes, bookFrom, checkWanted, RECENT_SECTION, wantedAsText, wantedNotes, wantedSections, coverHostOk, coversFromGoogle, coversFromOpenLibrary, mergeCovers, fromGoogleBooks, fromOpenLibrary, isbn13, withCover, booksAsText, booksByYear, bookTopics, checkDay, checkRating, findBook, firstLineFacts, newBookContent, normTitle } from "../books.ts";

let pass = 0, fail = 0;
function eq(label: string, got: unknown, want: unknown) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++;
  else { fail++; console.log(`FAIL ${label}\n  got  ${g}\n  want ${w}`); }
}

eq("day ok", checkDay("2026-12-11"), "2026-12-11");
eq("no 31 Nov", checkDay("2026-11-31"), null);
eq("day first refused", checkDay("11/12/2026"), null);
eq("rating 4", checkRating(4), { rating: 4 });
eq("rating '5'", checkRating("5"), { rating: 5 });
eq("half star refused", "problem" in checkRating(3.5), true);
eq("six refused", "problem" in checkRating(6), true);
eq("zero refused", "problem" in checkRating(0), true);

eq("title: article, subtitle, accents", normTitle("The Light Eaters: How the Unseen World of Plant Intelligence"), "light eaters");
eq("title: apostrophe", normTitle("Zen Mind, Beginner’s Mind"), "zen mind beginners mind");
eq("title: dash subtitle", normTitle("Dune — Part One"), "dune");

eq("first line, dash and year", firstLineFacts("The Master and His Emissary — Iain McGilchrist (2009)\n\nTHE BOOK"), { title: "The Master and His Emissary", author: "Iain McGilchrist" });
eq("first line, heading and bracket", firstLineFacts("# Vulture Capitalism — Grace Blakeley (2024) [Open Awareness]\n\nFull title"), { title: "Vulture Capitalism", author: "Grace Blakeley" });
eq("first line after a photo", firstLineFacts("![Photo](photo:x.jpg)\n\nOther Minds — Peter Godfrey-Smith (2016)"), { title: "Other Minds", author: "Peter Godfrey-Smith" });
eq("book note: by", firstLineFacts("Book note: In Ascension by Martin MacInnes (Atlantic Books, 2023)."), { title: "In Ascension", author: "Martin MacInnes" });
eq("plain line", firstLineFacts("Just some words"), {});

const own = bookFrom({ id: "v", content: "# Vulture Capitalism — Grace Blakeley (2024)", metadata: { title: "Vulture Capitalism", author: "Stewart Morpurgo", topics: ["Book"], finished_date: "2026-10-02", rating: 4, linked_thought_ids: ["a", "b"] } });
eq("his own note names the book's author", [own.title, own.author, own.finished_date, own.rating, own.links], ["Vulture Capitalism", "Grace Blakeley", "2026-10-02", 4, 2]);
const want = bookFrom({ id: "w", content: "x", metadata: { title: "Books I want to read", author: "Claude", topics: ["Book", "Want to Read"] } });
eq("want to read, no author", [want.want_to_read, want.author], [true, null]);
const bad = bookFrom({ id: "b", content: "x", metadata: { title: "T", author: "A", rating: 9, finished_date: "soon" } });
eq("bad facts read as none", [bad.rating, bad.finished_date], [null, null]);

const shelf = [{ title: "Dune" }, { title: "Dune Messiah" }, { title: "Other Minds: The Octopus" }, { title: "Determined" }];
eq("exact beats starts-with", findBook(shelf, "dune")?.title, "Dune");
eq("subtitle ignored", findBook(shelf, "Other Minds")?.title, "Other Minds: The Octopus");
eq("two that start the same: none", findBook([{ title: "Dune Messiah" }, { title: "Dune Messiah II" }].map((b) => b), "Dune"), null);
eq("one that starts with it", findBook([{ title: "Children of Dune" }, { title: "Dune Messiah" }], "Dune")?.title, "Dune Messiah");
eq("nothing said", findBook(shelf, "  "), null);

eq("tag added first", bookTopics(["Science"], true), ["Book", "Science"]);
eq("want to read dropped when finished", bookTopics(["Book", "Want to Read", "Zen"], true), ["Book", "Zen"]);
eq("want to read kept when not", bookTopics(["book", "Want to Read"], false), ["Book", "Want to Read"]);

eq("new content", newBookContent("Dune", "Frank Herbert", "Loved the desert."), "Dune — Frank Herbert\n\nLoved the desert.");
eq("new content no author or notes", newBookContent(" Dune ", null, ""), "Dune");
eq("notes appended, dated", appendNotes("Dune — Frank Herbert\n\nOld.\n", "New thought.", "2026-12-11"), "Dune — Frank Herbert\n\nOld.\n\n**11/12/2026:** New thought.");

const books = [
  { id: "1", title: "B", author: null, finished_date: "2026-03-01", rating: 4, want_to_read: false, links: 0 },
  { id: "2", title: "A", author: "X", finished_date: "2026-11-20", rating: 5, want_to_read: false, links: 1 },
  { id: "3", title: "C", author: null, finished_date: "2025-07-07", rating: null, want_to_read: false, links: 0 },
  { id: "4", title: "D", author: null, finished_date: null, rating: null, want_to_read: false, links: 0 },
  { id: "5", title: "E", author: null, finished_date: null, rating: null, want_to_read: true, links: 0 },
];
const g = booksByYear(books);
eq("years newest first", g.years.map((y) => y.year), ["2026", "2025"]);
eq("latest finished first", g.years[0].books.map((b) => b.id), ["2", "1"]);
eq("undated apart", g.undated.map((b) => b.id), ["4"]);
eq("want apart", g.want.map((b) => b.id), ["5"]);
eq("text: year line", booksAsText(books, "2026").split("\n")[0], "2026: 2 books · average 4.5 stars");
eq("text: book line", booksAsText(books, "2026").split("\n")[1], "- A by X — finished 20/11/2026, ★★★★★ (id: 2)");
eq("text: empty year", booksAsText(books, "2019"), "No books finished in 2019 yet.");

eq("isbn-13 real", isbn13("9780441013593"), "9780441013593");
eq("isbn-13 wrong digit", isbn13("9780441013594"), null);
eq("isbn-10 converted", isbn13("0441013597"), "9780441013593");
eq("isbn-10 with X", isbn13("080442957X"), "9780804429573");
eq("a grocery barcode is not a book", isbn13("5000159407236"), null);
const ol = { "ISBN:9780441013593": { title: "Dune", authors: [{ name: "Frank Herbert" }], publish_date: "August 2, 2005", cover: { medium: "https://covers.openlibrary.org/b/id/1-M.jpg", large: "https://covers.openlibrary.org/b/id/1-L.jpg" } } };
eq("open library read", fromOpenLibrary(ol, "9780441013593"), { isbn: "9780441013593", title: "Dune", author: "Frank Herbert", year: "2005", cover_url: "https://covers.openlibrary.org/b/id/1-L.jpg", source: "Open Library" });
eq("open library nothing", fromOpenLibrary({}, "9780441013593"), null);
const gb = { items: [{ volumeInfo: { title: "Dune", authors: ["Frank Herbert"], publishedDate: "1990-09-01", imageLinks: { thumbnail: "http://books.google.com/x?id=1&zoom=1&edge=curl" } } }] };
eq("google read", fromGoogleBooks(gb, "9780441013593")?.cover_url, "https://books.google.com/x?id=1&zoom=1");
eq("google nothing", fromGoogleBooks({ totalItems: 0 }, "9780441013593"), null);
eq("cover under the first line", withCover("Dune — Frank Herbert\n\nMy notes.", "2026/12/a.jpg"), "Dune — Frank Herbert\n\n![Cover](photo:2026/12/a.jpg)\n\nMy notes.");
eq("cover on a bare note", withCover("Dune", "2026/12/a.jpg"), "Dune\n\n![Cover](photo:2026/12/a.jpg)");

eq("cover host ok", [coverHostOk("https://covers.openlibrary.org/b/id/1-L.jpg"), coverHostOk("https://books.google.com/books/content?id=x"), coverHostOk("http://covers.openlibrary.org/x"), coverHostOk("https://evil.example/x.jpg"), coverHostOk("https://covers.openlibrary.org.evil.example/x"), coverHostOk("nonsense")], [true, true, false, false, false, false]);
const olc = coversFromOpenLibrary({ docs: [{ cover_i: 12, first_publish_year: 1965, publisher: ["Chilton"] }, { title: "no cover" }, { cover_i: 13 }] });
eq("open library covers", olc.map((c) => [c.url, c.label]), [["https://covers.openlibrary.org/b/id/12-L.jpg", "1965, Chilton"], ["https://covers.openlibrary.org/b/id/13-L.jpg", "Open Library"]]);
const gbc = coversFromGoogle({ items: [{ volumeInfo: { publishedDate: "2005-08-02", publisher: "Ace", imageLinks: { thumbnail: "http://books.google.com/books/content?id=a&zoom=1&edge=curl" } } }, { volumeInfo: {} }] });
eq("google covers", gbc.map((c) => [c.url, c.label]), [["https://books.google.com/books/content?id=a&zoom=1", "2005, Ace"]]);
eq("merged alternate, capped", mergeCovers(olc, gbc, 2).map((c) => c.source), ["Open Library", "Google Books"]);
eq("merge drops bad hosts and repeats", mergeCovers([olc[0], olc[0], { url: "https://evil.example/a.jpg", thumb: "https://evil.example/a.jpg", label: "", source: "x" }], []).length, 1);

eq("wanted ok", checkWanted({ title: "  The  Power of Now ", author: "Eckhart Tolle", year: "1997" }), { row: { title: "The Power of Now", author: "Eckhart Tolle", year: 1997, why: null } });
eq("wanted needs a title", "problem" in checkWanted({ title: " " }), true);
eq("wanted bad year", "problem" in checkWanted({ title: "x", year: "soon" }), true);
const w = (id: string, section: string | null, position: number, added: string, status = "want") => ({ id, title: id, author: null, year: null, why: null, section, cover: null, isbn: null, position, added, status, done_at: null, note_id: null }) as never;
const ws = wantedSections([w("a", "Zen", 2, "2026-09-20"), w("b", "Mind", 3, "2026-09-20"), w("c", "Zen", 1, "2026-09-20"), w("d", null, 0, "2026-12-01"), w("e", null, 0, "2026-12-11"), w("f", "Zen", 0, "2026-09-20", "read")]);
eq("recent first, newest first, then sections in order", ws.map((s) => [s.name, s.books.map((b) => b.id)]), [[RECENT_SECTION, ["e", "d"]], ["Zen", ["c", "a"]], ["Mind", ["b"]]]);
eq("wanted text", wantedAsText([w("a", "Zen", 1, "2026-09-20")]).split("\n").slice(0, 3), ["1 book to read.", "", "Zen"]);
eq("empty list", wantedAsText([]), "The want-to-read list is empty.");
eq("notes keep the reason", wantedNotes("Pairs with X.", "Loved it."), "Loved it.\n\nWhy I wanted to read it: Pairs with X.");
eq("reason alone", wantedNotes("Pairs with X.", null), "Why I wanted to read it: Pairs with X.");

console.log(`${pass} passed, ${fail} failed`);
if (fail) Deno.exit(1);
