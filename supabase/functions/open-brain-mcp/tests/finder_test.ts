// deno run --no-config supabase/functions/open-brain-mcp/tests/finder_test.ts
import { alike, authorAlike, coversFromEditions, didYouMean, fromApple, fromOpenLibrarySearch, mixCovers, parseSpelling, rankBooks, renameFirstLine, settled, similarAuthors } from "../finder.ts";
import { coverHostOk } from "../books.ts";
let passed = 0, failed = 0;
const check = (n: string, ok: boolean, got?: unknown) => { if (ok) passed++; else { failed++; console.log("FAIL", n, got === undefined ? "" : JSON.stringify(got)); } };
const art = (n: string) => `https://is1-ssl.mzstatic.com/image/thumb/Publication126/v4/${n}.jpg/100x100bb.jpg`;
const apple = fromApple({ results: [
  { trackName: "Service Model", artistName: "Adrian Tchaikovsky", releaseDate: "2024-06-04T07:00:00Z", artworkUrl100: art("a") },
  { trackName: "Green City Wars", artistName: "Adrian Tchaikovsky", releaseDate: "2026-01-01", artworkUrl100: art("b") },
  { trackName: "Starter Villain", artistName: "John Scalzi", artworkUrl100: art("c") },
  { trackName: "Study Guide: Service Model (SuperSummary)", artistName: "SuperSummary", artworkUrl100: art("d") },
] });
const ol = fromOpenLibrarySearch({ docs: [{ key: "/works/OL1W", title: "Service Model", author_name: ["Adrian Tchaikovsky"], cover_i: 9, first_publish_year: 2024, edition_count: 6 }, { key: "/works/OL2W", title: "Sneak Peek for Service Model" }] });
check("study guides and sneak peeks are left out", apple.length === 3 && ol.length === 1);
check("Apple pictures are asked for larger", apple[0].url!.endsWith("/800x1200bb.jpg") && coverHostOk(apple[0].url));
check("other hosts are refused", !coverHostOk("https://mzstatic.com.evil.test/a.jpg") && !coverHostOk("https://evil-ssl.mzstatic.com.test/a") && !coverHostOk("http://is1-ssl.mzstatic.com/a.jpg") && !coverHostOk("https://is1-ssl.mzstatic.com:8443/a.jpg"));
check("a swapped pair is one slip", alike("tchaikovsky", "tchaikvosky") > 0.9);
check("the surname alone is enough", authorAlike("tchaikovski", "Adrian Tchaikovsky") > 0.85);
check("accents don't count", authorAlike("Zoe Schlanger", "Zoë Schlanger") === 1);
const asked = { title: "Service model", author: "Adrian tchaicoskvy" };
const books = rankBooks(asked, [...apple, ...ol]);
check("his real slip finds the book first", books[0].title === "Service Model" && books[0].work === "/works/OL1W", books);
check("one line for the two lists", books.filter((b) => b.title === "Service Model").length === 1);
check("did you mean the author", didYouMean(asked, books)?.author === "Adrian Tchaikovsky", didYouMean(asked, books));
check("spelt right, it says nothing", didYouMean({ title: "Service Model", author: "Adrian Tchaikovsky" }, rankBooks({ title: "Service Model", author: "Adrian Tchaikovsky" }, apple)) === null);
check("another book is never offered as a spelling", didYouMean({ title: "Emma", author: "Jane Austen" }, rankBooks({ title: "Emma", author: "Jane Austen" }, apple)) === null);
check("similar authors", JSON.stringify(similarAuthors("Adrian tchaicoskvy", apple)) === '["Adrian Tchaikovsky"]', similarAuthors("Adrian tchaicoskvy", apple));
check("and the model's, nearest first, without his own spelling", JSON.stringify(similarAuthors("Sue Birke", [], ["Sue Burke", "Sue Birke", "Edmund Burke"])) === '["Sue Burke"]', similarAuthors("Sue Birke", [], ["Sue Burke", "Sue Birke", "Edmund Burke"]));
check("one box: misspelt author finds his books", rankBooks({ q: "tchaicoskvy" }, apple).map((b) => b.title).join() === "Service Model,Green City Wars", rankBooks({ q: "tchaicoskvy" }, apple));
check("one box: words half typed", rankBooks({ q: "serv mod" }, apple)[0].title === "Service Model");
check("settled when sure", settled({ title: "Service Model", author: "Adrian Tchaikovsky" }, rankBooks({ title: "Service Model", author: "Adrian Tchaikovsky" }, apple)) && !settled({ q: "zzz" }, []));
const ed = coversFromEditions({ entries: [{ title: "Service Model", covers: [3], languages: [{ key: "/languages/fre" }], publishers: ["X"], publish_date: "2025" }, { title: "Service Model", covers: [4], languages: [{ key: "/languages/eng" }], publishers: ["Tor"], publish_date: "June 2024" }, { title: "Service Model" }, { title: "Service Model", covers: [-1] }] });
check("editions: English first, only those with covers", ed.length === 2 && ed[0].label === "2024, Tor", ed);
const c = (u: string) => ({ url: u, thumb: u, label: "", source: "" });
const O = "https://covers.openlibrary.org/b/id/";
check("covers take turns, no repeats", mixCovers([[c(O + "1-L.jpg"), c(O + "2-L.jpg")], [c(O + "3-L.jpg"), c(O + "1-L.jpg")], [c("https://evil.test/x.jpg")]]).map((x) => x.url.slice(-7, -6)).join("") === "132");
check("the same Apple picture at another size is a repeat", mixCovers([[c(art("a")), c(art("a").replace("100x100", "800x1200"))]]).length === 1);
check("spelling answer read, junk refused", parseSpelling('```json\n{"books":[{"title":"Dune","author":"Frank Herbert"},{"author":"x"}],"authors":["Frank Herbert",4]}\n```').books.length === 1 && parseSpelling("sorry").books.length === 0);
const was = { title: "Service model", author: "Adrian tchaicoskvy" }, now = { title: "Service Model", author: "Adrian Tchaikovsky" };
check("the app's own first line is corrected", renameFirstLine("Service model — Adrian tchaicoskvy\n\nLoved it", was, now) === "Service Model — Adrian Tchaikovsky\n\nLoved it");
check("his own words never are", renameFirstLine("I read Service model by Adrian tchaicoskvy", was, now) === "I read Service model by Adrian tchaicoskvy");
console.log(`finder: ${passed} passed, ${failed} failed`);
if (failed) Deno.exit(1);
