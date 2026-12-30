// Tests for books read: facts from a note, matching a spoken title, the year view.
//   deno run --no-config supabase/functions/open-brain-mcp/tests/books_test.ts

import { type ReadingDay, readingRun, hitFromGoogle, hitFromOpenLibrary, hitMatches, parseSeenBook, addRead, checkRead, ordinal, readingNow, readsOf, readWords, sortReads, withReads, appendNotes, bookFrom, checkWanted, RECENT_SECTION, wantedAsText, wantedNotes, wantedSections, coverHostOk, coversFromGoogle, coversFromOpenLibrary, mergeCovers, fromGoogleBooks, fromOpenLibrary, isbn13, withCover, booksAsText, booksByYear, bookTopics, checkDay, checkRating, findBook, firstLineFacts, newBookContent, normTitle } from "../books.ts";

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
eq("wanted text", wantedAsText([w("a", "Zen", 1, "2026-09-20")]).split("\n").slice(0, 5), ["Reading nothing at the moment.", "", "1 book to read.", "", "Zen"]);
eq("empty list", wantedAsText([]), "Reading nothing at the moment.\n\nThe want-to-read list is empty.");
eq("notes keep the reason", wantedNotes("Pairs with X.", "Loved it."), "Loved it.\n\nWhy I wanted to read it: Pairs with X.");
eq("reason alone", wantedNotes("Pairs with X.", null), "Why I wanted to read it: Pairs with X.");

// reads: rereads, rough years, read before
eq("read: a day", checkRead("2026-12-11"), "2026-12-11");
eq("read: a year", checkRead("2019"), "2019");
eq("read: a year as a number", checkRead(2019), "2019");
eq("read: before", checkRead("Before"), "before");
eq("read: nonsense", checkRead("ages ago"), null);
eq("read: no year 1066", checkRead("1066"), null);
eq("reads sorted", sortReads(["2026-01-02", "before", "2019", "2019-05-01"]), ["before", "2019", "2019-05-01", "2026-01-02"]);
eq("reads from finished_date", readsOf({ finished_date: "2025-07-07" }), ["2025-07-07"]);
eq("reads list wins", readsOf({ finished_date: "2025-07-07", reads: ["2025-07-07", "2016", "junk"] }), ["2016", "2025-07-07"]);
eq("withReads keeps finished_date the latest day", withReads({ a: 1 }, ["2016", "2020-02-02", "2018-01-01"]), { a: 1, reads: ["2016", "2018-01-01", "2020-02-02"], finished_date: "2020-02-02" });
eq("withReads, year only: no finished_date", withReads({ finished_date: "2020-01-01" }, ["2016"]), { reads: ["2016"] });
eq("withReads, none", withReads({ finished_date: "2020-01-01", reads: ["2020-01-01"] }, []), {});
eq("a reread is added", addRead(["2016"], "2026-12-11"), ["2016", "2026-12-11"]);
eq("the same read once", addRead(["2016"], "2016"), ["2016"]);
eq("before only when nothing else", addRead(["2016"], "before"), ["2016"]);
eq("before on its own", addRead([], "before"), ["before"]);
eq("read words", [readWords("2026-11-20"), readWords("2019"), readWords("before")], ["20/11/2026", "about 2019", "read before, no date"]);
eq("ordinals", [1, 2, 3, 4, 11, 12, 22].map(ordinal), ["1st", "2nd", "3rd", "4th", "11th", "12th", "22nd"]);
const bk = (id: string, title: string, reads: string[]) => ({ id, title, author: null, finished_date: null, rating: null, want_to_read: false, links: 0, reads });
const rb = booksByYear([bk("t", "Children of Time", ["2016", "2026-12-01"]), bk("b", "Bee Speaker", ["2026-12-10"]), bk("o", "Old one", ["before"]), bk("n", "Note only", []), bk("r", "Ruin", ["2026"])]);
eq("a reread shows in each year", rb.years.map((y) => [y.year, y.rows.map((r) => r.book.id + r.nth)]), [["2026", ["b1", "t2", "r1"]], ["2016", ["t1"]]]);
eq("read before apart", rb.before.map((b) => b.id), ["o"]);
eq("no reads apart", rb.undated.map((b) => b.id), ["n"]);
const rt = booksAsText([bk("t", "Children of Time", ["2016", "2026-12-01"]), bk("o", "Old one", ["before"])]);
eq("text: reread line", rt.split("\n")[1], "- Children of Time — finished 01/12/2026, read again (2nd time), no rating (id: t)");
eq("text: about a year", rt.split("\n\n")[1].split("\n")[1], "- Children of Time — finished about 2016, no rating (id: t)");
eq("text: read before", rt.split("\n\n")[2].split("\n")[0], "Read before, no date: 1 book");
const rd = (id: string, title: string, started: string, note_id: string | null = null) => ({ ...(w(id, null, 0, "2026-09-20") as object), title, status: "reading" as const, started, note_id }) as never;
eq("reading now, latest first", readingNow([rd("a", "Ruin", "2026-11-01"), rd("b", "Bee Speaker", "2026-12-01"), w("c", "Zen", 1, "2026-09-20")]).map((r) => r.id), ["b", "a"]);
eq("text: reading now", wantedAsText([rd("b", "Bee Speaker", "2026-12-01", "n1")]).split("\n")[0], "Reading now: Bee Speaker (reading it again), since 01/12/2026.");


// A photo of the book (12 Dec 2026).
eq("seen: plain JSON", parseSeenBook('{"title":"Piranesi","author":"Susanna Clarke","isbn":null,"side":"front"}'), { title: "Piranesi", author: "Susanna Clarke", isbn: null, side: "front" });
eq("seen: fenced, ISBN-10 converted", parseSeenBook('```json\n{"title":null,"author":null,"isbn":"0-19-853453-1","side":"back"}\n```'), { title: null, author: null, isbn: "9780198534532", side: "back" });
eq("seen: bad check digit dropped", parseSeenBook('{"title":"Dune","author":"Frank Herbert","isbn":"9780441172710","side":"front"}')?.isbn, null);
eq("seen: 'unknown' is nothing", parseSeenBook('{"title":"unknown","author":"null","isbn":null,"side":"other"}'), null);
eq("seen: no JSON", parseSeenBook("I cannot see a book"), null);
eq("seen: odd side", parseSeenBook('{"title":"Dune","side":"inside"}')?.side, "other");
eq("hit: open library", hitFromOpenLibrary({ docs: [{ title: "Piranesi", author_name: ["Susanna Clarke"], first_publish_year: 2020, isbn: ["123", "9781526622426"] }] }),
  { title: "Piranesi", author: "Susanna Clarke", year: "2020", isbn: "9781526622426", source: "Open Library" });
eq("hit: open library empty", hitFromOpenLibrary({ docs: [] }), null);
eq("hit: google", hitFromGoogle({ items: [{ volumeInfo: { title: "Being You", authors: ["Anil Seth"], publishedDate: "2021-09-02", industryIdentifiers: [{ type: "ISBN_10", identifier: "0571337708" }] } }] }),
  { title: "Being You", author: "Anil Seth", year: "2021", isbn: "9780571337705", source: "Google Books" });
eq("match: shared word", hitMatches({ title: "Piranesi", author: null, year: null, isbn: null, source: "x" }, "PIRANESI"), true);
eq("match: subtitle ignored", hitMatches({ title: "Being You: A New Science of Consciousness", author: null, year: null, isbn: null, source: "x" }, "Being You"), true);
eq("match: unrelated", hitMatches({ title: "Cooking for One", author: null, year: null, isbn: null, source: "x" }, "The Light Eaters"), false);
eq("match: none", hitMatches(null, "Dune"), false);


// Reading days: weeks from Monday, first miss free, second starts again.
const R = (...days: string[]): ReadingDay[] => days.map((day) => ({ day, read: true, title: null, wanted_id: null }));
const run = (rows: ReadingDay[], today: string) => { const r = readingRun(rows, today); return [r.streak, r.best, r.passes]; };
// 4 Jan 2027 is a Monday.
eq("no days", run([], "2027-01-06"), [0, 0, []]);
eq("three in a row", run(R("2027-01-04", "2027-01-05", "2027-01-06"), "2027-01-06"), [3, 3, []]);
eq("today not answered is no miss", run(R("2027-01-04", "2027-01-05"), "2027-01-06"), [2, 2, []]);
eq("first miss is free, and adds nothing", run(R("2027-01-04", "2027-01-06"), "2027-01-06"), [2, 2, ["2027-01-05"]]);
eq("second miss in the week starts again", run(R("2027-01-04", "2027-01-07"), "2027-01-07"), [1, 1, ["2027-01-05"]]);
eq("a new week has its own pass", run(R("2027-01-04", "2027-01-05", "2027-01-06", "2027-01-08", "2027-01-09", "2027-01-10", "2027-01-12"), "2027-01-12"), [7, 7, ["2027-01-07", "2027-01-11"]]);
eq("best is kept after a break", run(R("2027-01-04", "2027-01-05", "2027-01-06", "2027-01-10"), "2027-01-10"), [1, 3, ["2027-01-07"]]);
eq("a day marked not read is a miss", run([...R("2027-01-04", "2027-01-06"), { day: "2027-01-05", read: false, title: null, wanted_id: null }], "2027-01-06"), [2, 2, ["2027-01-05"]]);
eq("today marked not read is still not over", run([...R("2027-01-04"), { day: "2027-01-05", read: false, title: null, wanted_id: null }], "2027-01-05"), [1, 1, []]);
eq("days to come are ignored", run(R("2027-01-04", "2027-01-09"), "2027-01-05"), [1, 1, []]);
eq("nothing counts before the first day read", run([{ day: "2027-01-04", read: false, title: null, wanted_id: null }, ...R("2027-01-06")], "2027-01-06"), [1, 1, []]);

console.log(`${pass} passed, ${fail} failed`);
if (fail) Deno.exit(1);
