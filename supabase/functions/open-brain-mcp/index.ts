import "jsr:@supabase/functions-js/edge-runtime.d.ts";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPTransport } from "@hono/mcp";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { createClient } from "@supabase/supabase-js";
import { chunkText } from "./chunks.ts";
import { readingRun, type ReadingDay, IDENTIFY_PROMPT, parseSeenBook, addRead, checkRead, readingNow, readsOf, readWords, ordinal, withReads, normTitle, appendNotes, BOOK_TAG, bookFrom, booksAsText, checkWanted, type Wanted, wantedAsText, wantedNotes, wantedSections, coverHostOk, booksByYear, bookTopics, checkDay, checkRating, findBook, type FoundBook, fromGoogleBooks, fromOpenLibrary, isbn13, newBookContent, withCover } from "./books.ts";
import { bookRef, checkShelfName, cleanTags, type LineRow, type PlaceRow, type ShelfRow, shelvesOut, withTags } from "./shelves.ts";
import { asCover, type Asked, authorAlike, coversFromEditions, didYouMean, type FoundTitle, fromApple, fromGoogleSearch, fromOpenLibrarySearch, mixCovers, parseSpelling, rankBooks, renameFirstLine, settled, similarAuthors, SPELLING_PROMPT, titleAlike } from "./finder.ts";
import { addCalendarEvent, addDays, calendarDay, calendarRange, londonToday, NEEDS_WRITE } from "./calendar.ts";
import { billDays, billLabel, type BillDay, type BillRow } from "./bills.ts";
import { tickStayTask, todayExtras } from "./briefing.ts";
import { checkPlan, isDay, type PlanBlockIn } from "./plan.ts";
import { checkItemText, checkList, isId, LIST_KINDS, type ListItemRow, type ListRow, listsAsText } from "./lists.ts";
import { fallbackSuggestion, FILED_AS, type InboxRow, normaliseSuggestion, SORTER_MODEL, sorterPrompt, type Suggestion } from "./inbox.ts";
import { checkTelegramText, sendTelegram, TELEGRAM_MAX } from "./telegram.ts";
import { planHeadingChange, planTagMove, type SideRow, type TagRow } from "./tagplaces.ts";
import { ASK_LIMITS, ASK_MODEL_DEFAULT, checkAsk, formatNote, formatNoteList, type ModelMessage, type NoteRegistry, type NoteRow, runAsk } from "./ask.ts";
import { AUDIO_BUCKET, isPhotoPath, audioFormat, cleanAudioPaths, cleanPaths, cleanTranscript, decodeAudio, decodeImage, isAudioPath, newAudioPath, newPhotoPath, PHOTO_BUCKET, PHOTO_SIGN_SECONDS, toBase64, TRANSCRIBE_MAX_BYTES, TRANSCRIBE_MODEL } from "./photos.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const OPENROUTER_API_KEY = Deno.env.get("OPENROUTER_API_KEY")!;
const MCP_ACCESS_KEY = Deno.env.get("MCP_ACCESS_KEY")!;

const OPENROUTER_BASE = "https://openrouter.ai/api/v1";
const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

type ThoughtMatch = {
  id: string;
  content: string;
  metadata: Record<string, unknown>;
  similarity: number;
  created_at: string;
};

type ThoughtRecord = {
  id: string;
  content: string;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at?: string | null;
};

const CITATION_BASE_URL =
  Deno.env.get("OPEN_BRAIN_CITATION_BASE_URL") || "https://openbrain.local/thoughts";

// The controlled vocabulary lives in public.topic_vocabulary and nowhere else.
//
// It used to live in two places — topics.txt at the archive project's root, and
// a hardcoded list right here — and the comment that stood in this spot was a
// warning about it: the copies drift, the drift is invisible, and the remedy
// was to remember to run a checker after every change and paste a block back.
// Nobody remembers that. Adding a topic is now one INSERT and takes effect on
// the next capture.
//
// topics.txt is gone, and with it tidy-archive.py, which read it to fold tags
// on the Mac. The nightly tidy_thought_tags job does that work in the database
// now — over every note rather than whatever was on that disk, whether the Mac
// is awake or not, and writing what it changed to topic_tidy_log so it can be
// undone. Two things folding tags to two different lists is the drift this
// whole arrangement exists to end, so there is exactly one now, and it is not
// on anybody's laptop. The topic_vocabulary tool below is for reading the list
// from outside the database; nothing out there writes tags any more.
// `usage` narrows a tag whose name reads wider than it is used here — Meditation
// means guided meditations only. The extractor sees nothing but the list, so
// without it a tag gets applied to everything its name could cover.
type Vocabulary = {
  preferred: string[];
  collection: string[];
  usage: Record<string, string>;
};

// Per isolate, briefly. Edge function isolates are short-lived, so this is at
// most one small query a minute per live isolate, and an edit shows up in the
// prompt within the minute rather than at the next deploy.
const VOCAB_TTL_MS = 60_000;
let vocabCache: Vocabulary | null = null;
let vocabFetchedAt = 0;

async function loadVocabulary(): Promise<Vocabulary> {
  if (vocabCache && Date.now() - vocabFetchedAt < VOCAB_TTL_MS) return vocabCache;

  const { data, error } = await supabase
    .from("topic_vocabulary")
    .select("topic, kind, usage")
    .order("position", { ascending: true })
    .order("topic", { ascending: true });

  if (error || !data) {
    // Stale beats empty. An empty vocabulary silently turns the extractor loose
    // to coin a fresh tag for everything, which is the exact drift this table
    // exists to stop, and nothing would look broken until the tags were a mess
    // again. Serving the last known good list keeps captures correct through a
    // blip; only a cold isolate that has never read the table gets nothing.
    console.warn("topic_vocabulary unavailable, using cached list:", error?.message);
    return vocabCache || { preferred: [], collection: [], usage: {} };
  }

  const rows = data as { topic: string; kind: string; usage: string | null }[];
  vocabCache = {
    preferred: rows.filter((r) => r.kind === "preferred").map((r) => r.topic),
    collection: rows.filter((r) => r.kind === "collection").map((r) => r.topic),
    usage: Object.fromEntries(
      rows.filter((r) => r.usage?.trim()).map((r) => [r.topic, r.usage!.trim()])
    ),
  };
  vocabFetchedAt = Date.now();
  return vocabCache;
}

// "Reading", "Work" or "Projects" — the prompt reads better than a bare list.
function quotedList(items: string[]): string {
  const quoted = items.map((t) => `"${t}"`);
  if (quoted.length < 2) return quoted.join("");
  return quoted.slice(0, -1).join(", ") + " or " + quoted[quoted.length - 1];
}


// Prefer the note's real title. The extractor writes metadata.title on capture,
// so a slice of the content is only ever a fallback for notes that predate it or
// where extraction failed. Returning "8/18/2026 - # --- title: \"OB1 Agent..." when
// a perfectly good title exists makes every search result unreadable and forces a
// full fetch just to find out what a note is.
function thoughtTitle(
  content: string,
  createdAt?: string,
  metadata?: Record<string, unknown> | null
): string {
  const declared = typeof metadata?.title === "string" ? metadata.title.trim() : "";
  if (declared) return declared;

  const firstLine = content.replace(/\s+/g, " ").trim().slice(0, 80);
  const datePrefix = createdAt ? new Date(createdAt).toLocaleDateString() : "Open Brain";
  return firstLine ? `${datePrefix} - ${firstLine}` : `${datePrefix} thought`;
}

// A one-line-per-note rendering: enough to decide whether a note is the one you
// want, without paying for its body. list_thoughts and search_thoughts return the
// full text of every match, which for 20 notes runs past half a million characters
// and cannot be read by any client. Use fetch (optionally with max_chars) once the
// right note has been identified.
const SNIPPET_CHARS = 200;

function compactThought(
  t: {
    id: string;
    content: string;
    metadata?: Record<string, unknown> | null;
    created_at: string;
    similarity?: number;
  },
  index: number
): string {
  const m = t.metadata || {};
  const head = [`${index + 1}. ${thoughtTitle(t.content, t.created_at, m)}`];
  if (typeof t.similarity === "number") head.push(`(${(t.similarity * 100).toFixed(1)}%)`);

  const facts: string[] = [`${m.type || "??"}`, new Date(t.created_at).toLocaleDateString()];
  if (m.author) facts.push(`by ${m.author}`);
  if (m.source_name) facts.push(`via ${m.source_name}`);
  if (Array.isArray(m.topics) && m.topics.length) facts.push((m.topics as string[]).join(", "));

  const snippet = t.content
    .replace(/^#+ /gm, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, SNIPPET_CHARS);

  return [
    head.join(" "),
    `   ${facts.join(" | ")}`,
    `   ${snippet}${t.content.length > SNIPPET_CHARS ? "…" : ""}`,
    `   [id: ${t.id}] (${t.content.length} chars)`,
  ].join("\n");
}

function thoughtUrl(id: string): string {
  return `${CITATION_BASE_URL.replace(/\/$/, "")}/${id}`;
}

// text-embedding-3-small accepts at most 8192 tokens. Full article captures and
// prompt kits run past that, and the API rejects the whole request when they do,
// which used to fail the entire save. Embed a leading slice instead: it is more
// than enough to characterize a note for search, and the note itself is stored
// in full either way. Sized in characters with room for dense markdown, where a
// token can be as little as ~3 characters.
const EMBED_CHAR_LIMIT = 24000;

async function getEmbedding(text: string): Promise<number[]> {
  const input = text.length > EMBED_CHAR_LIMIT ? text.slice(0, EMBED_CHAR_LIMIT) : text;
  const r = await fetch(`${OPENROUTER_BASE}/embeddings`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${OPENROUTER_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: "openai/text-embedding-3-small",
      input,
    }),
  });
  if (!r.ok) {
    const msg = await r.text().catch(() => "");
    throw new Error(`OpenRouter embeddings failed: ${r.status} ${msg}`);
  }
  const d = await r.json();
  return d.data[0].embedding;
}

// Several embeddings in one request; the API takes an array and answers in
// the same order. Each piece is already within the model's limit (chunks.ts).
async function getEmbeddings(texts: string[]): Promise<number[][]> {
  const r = await fetch(`${OPENROUTER_BASE}/embeddings`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${OPENROUTER_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ model: "openai/text-embedding-3-small", input: texts }),
  });
  if (!r.ok) {
    const msg = await r.text().catch(() => "");
    throw new Error(`OpenRouter embeddings failed: ${r.status} ${msg}`);
  }
  const d = await r.json();
  const rows = (d.data as { index?: number; embedding: number[] }[]);
  return rows.map((row, i) => ({ i: row.index ?? i, e: row.embedding }))
    .sort((a, b) => a.i - b.i).map((x) => x.e);
}

async function sha256Hex(text: string): Promise<string> {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Cut a note into pieces and embed each one, so search can reach the whole
// of a long note (thought_chunks; "The Unembedded Quarter", 485beb5f). A note
// short enough to be one piece reuses the note's own embedding: same text,
// same vector, no second call. Never throws: a capture or edit must not fail
// because of this, and the backfill (backfill_chunks) finds any note whose
// pieces are missing or were cut from older text.
async function refreshChunks(thoughtId: string, content: string, noteEmbedding?: number[]): Promise<string | null> {
  try {
    const hash = await sha256Hex(content);
    const pieces = chunkText(content);
    const vectors = pieces.length === 1 && noteEmbedding ? [noteEmbedding] : await getEmbeddings(pieces);
    const { error: delErr } = await supabase.from("thought_chunks").delete().eq("thought_id", thoughtId);
    if (delErr) return delErr.message;
    const { error } = await supabase.from("thought_chunks").insert(
      vectors.map((embedding, chunk_index) => ({ thought_id: thoughtId, chunk_index, content_hash: hash, embedding })),
    );
    return error ? error.message : null;
  } catch (e) {
    return (e as Error).message;
  }
}

// Clear the backlog a little at a time, after the answer has gone: a couple of
// notes whose search pieces are missing or stale, cut and embedded in the
// background of a search. Added because a connector's tool list is cached, so
// a newly added backfill_chunks tool can stay invisible to the sessions meant
// to call it. EdgeRuntime.waitUntil keeps the work alive after the response;
// outside the edge runtime it simply runs.
function backfillSomeChunks(n = 2): void {
  const work = (async () => {
    const { data } = await supabase.rpc("thoughts_needing_chunks", { max_rows: n });
    for (const r of (data || []) as { id: string; content: string }[]) await refreshChunks(r.id, r.content);
  })().catch(() => {});
  // deno-lint-ignore no-explicit-any
  const rt = (globalThis as any).EdgeRuntime;
  if (rt?.waitUntil) rt.waitUntil(work);
}

// Which search to run. "chunks" ranks each note by its best-matching piece and
// so reaches past a long note's first 24,000 characters; "note" is the original
// whole-note embedding. If the chunk search fails for any reason, the note
// search answers instead: search must never come back empty because of this.
// Switched to "chunks" on 16 Oct 2026 after comparing both on 14 real queries:
// chunks was as good or better on every one (two deep-text queries moved from
// rank 4-5 to rank 1) and worse on none.
const DEFAULT_RETRIEVAL: "note" | "chunks" = "chunks";

async function matchThoughts(
  args: { query_embedding: number[]; match_threshold: number; match_count: number; filter: Record<string, unknown> },
  retrieval: "note" | "chunks" = DEFAULT_RETRIEVAL,
) {
  backfillSomeChunks();
  if (retrieval === "chunks") {
    const r = await supabase.rpc("match_thought_chunks", args);
    if (!r.error) return r;
  }
  return await supabase.rpc("match_thoughts", args);
}

// Canonical full names for people the AI extractor tends to return with
// just a first name, keyed by lowercased short form. Extend this map when
// another short name needs a standing correction.
const NAME_ALIASES: Record<string, string> = {
  nate: "Nate B. Jones",
  "nate jones": "Nate B. Jones",
  "nate b jones": "Nate B. Jones",
  "nate b. jones": "Nate B. Jones",
};

// For fields that ARE a person's name outright (author, each entry in
// people) — exact (trimmed, case-insensitive) match against the alias table.
function canonicalizePersonName(name: unknown): unknown {
  if (typeof name !== "string") return name;
  const trimmed = name.trim();
  if (!trimmed) return name;
  const alias = NAME_ALIASES[trimmed.toLowerCase()];
  return alias || name;
}

// For fields that might CONTAIN a short name inside a longer string (e.g.
// source_name "Nate's Substack") — whole-word replace, skipping spots that
// already look canonicalized so re-running this is a no-op.
function canonicalizeEmbeddedNames(text: unknown): unknown {
  if (typeof text !== "string") return text;
  let result = text;
  for (const [short, full] of Object.entries(NAME_ALIASES)) {
    const escaped = short.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Skip anything already followed by the rest of the name, with or without
    // the period — otherwise "Nate B Jones Substack" becomes "Nate B. Jones B
    // Jones Substack", and every pass mangles it further.
    const re = new RegExp(`\\b${escaped}\\b(?!\\s+B\\.?\\s+Jones)`, "gi");
    result = result.replace(re, full);
  }
  return result;
}

function canonicalizeMetadata(metadata: Record<string, unknown>): Record<string, unknown> {
  const out = { ...metadata };
  out.author = canonicalizePersonName(out.author);
  if (Array.isArray(out.people)) {
    out.people = out.people.map((p) => canonicalizePersonName(p));
  }
  out.source_name = canonicalizeEmbeddedNames(out.source_name);
  out.title = canonicalizeEmbeddedNames(out.title);
  return out;
}

// Deterministic (non-AI) link extraction from raw captured text — markdown
// links [text](url) plus bare http(s) URLs that aren't already inside a
// markdown link. Used to power the GUI's "links found in this note" /
// "create a linked thought from this link" feature. Kept out of the AI
// extraction prompt since regex is more reliable and free for something
// this mechanical.
type ExtractedLink = { text: string; url: string };

function extractLinksFromContent(content: string): ExtractedLink[] {
  const links: ExtractedLink[] = [];
  const seen = new Set<string>();
  const mdLinkRe = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;
  let m: RegExpExecArray | null;
  const mdSpans: Array<[number, number]> = [];
  while ((m = mdLinkRe.exec(content)) !== null) {
    const url = m[2];
    mdSpans.push([m.index, m.index + m[0].length]);
    if (!seen.has(url)) {
      seen.add(url);
      links.push({ text: m[1].trim(), url });
    }
  }
  const bareUrlRe = /(https?:\/\/[^\s)]+)/g;
  while ((m = bareUrlRe.exec(content)) !== null) {
    const insideMd = mdSpans.some(([start, end]) => m!.index >= start && m!.index < end);
    if (insideMd) continue;
    const url = m[1].replace(/[.,;:!?]+$/, "");
    if (!seen.has(url)) {
      seen.add(url);
      links.push({ text: url, url });
    }
  }
  return links;
}

// Some notes are written by the machine to keep track of itself — changelog
// entries and work orders, 39 of the archive's 176 when the shelf was added.
// They are real notes and they stay searchable, but they are not what anyone
// opens the archive to read, and at a fifth of everything they crowd out what
// is. `thoughts.shelved` is maintained by a trigger from the tags in
// shelved_topics (see the tidy_tags_and_shelf migration), so the rule lives in
// the database and no client re-implements it. Every tool that returns a LIST
// hides them unless asked; fetch by id never does, because asking for a note by
// its id is asking for that note.
const SHELF_HINT =
  "Machine bookkeeping (changelog entries, work orders) is hidden; pass include_shelved to see it.";

// Which of these ids are shelved. Used where the rows come back from an RPC
// that cannot filter on the column — the alternative, re-deriving the rule from
// metadata in TypeScript, is a second copy of it that would drift.
async function shelvedIds(ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const { data } = await supabase
    .from("thoughts")
    .select("id")
    .in("id", ids)
    .eq("shelved", true);
  return new Set(((data || []) as { id: string }[]).map((r) => r.id));
}

// Vector search answers "what is this about"; it does not answer "which notes
// contain this word". A generic term like "building" is about nothing in
// particular, so it scores below any sensible threshold even when it appears in
// eleven titles. This fills that gap by matching the literal text as well.
async function keywordMatches(
  query: string,
  limit: number,
  includeShelved = false
): Promise<ThoughtMatch[]> {
  const cleaned = query.trim().replace(/[%_,()]/g, " ").trim();
  if (cleaned.length < 2) return [];

  // Every word must appear somewhere, in any order: "burn tokens" should find
  // "token burn". Postgres filters on the first word, then the rest are checked
  // against everything searchable — tags, author and source included.
  const words = cleaned.toLowerCase().split(/\s+/).filter((w) => w.length > 1);
  if (!words.length) return [];
  const lead = words[0];

  const seen = new Map<string, ThoughtMatch>();
  // metadata is JSONB: ->> renders a field as text, so tag and people arrays
  // are searchable as their JSON text.
  const columns = ["metadata->>title", "content", "metadata->>topics",
                   "metadata->>people", "metadata->>author", "metadata->>source_name"];
  for (const column of columns) {
    let kq = supabase
      .from("thoughts")
      .select("id, content, metadata, created_at")
      .ilike(column, `%${lead}%`)
      .limit(50);
    if (!includeShelved) kq = kq.eq("shelved", false);
    const { data } = await kq;
    for (const row of (data || []) as ThoughtRecord[]) {
      if (seen.has(row.id)) continue;
      const meta = (row.metadata || {}) as Record<string, unknown>;
      const hay = [
        row.content, meta.title, meta.author, meta.source_name,
        JSON.stringify(meta.topics || []), JSON.stringify(meta.people || []),
      ].join(" ").toLowerCase();
      // "tokens" should find "token burn", so tolerate the plural.
      const has = (w: string) =>
        hay.includes(w) || (w.length > 3 && w.endsWith("s") && hay.includes(w.slice(0, -1)));
      if (!words.every(has)) continue;
      const inTitle = String(meta.title || "").toLowerCase().includes(lead);
      seen.set(row.id, { ...row, similarity: inTitle ? 0.3 : 0.2 } as ThoughtMatch);
    }
  }
  return [...seen.values()]
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, limit);
}

async function extractMetadata(text: string): Promise<Record<string, unknown>> {
  const vocab = await loadVocabulary();

  // Wording unchanged from when the list was hardcoded — only its source moved.
  // With no list at all (a cold isolate that could not reach the table) the
  // reuse paragraph would be nonsense, so it is dropped rather than shown empty.
  const topicsGuidance = [
    vocab.preferred.length
      ? `These tags are already used here, so reuse one whenever it genuinely describes the note, copied exactly as spelled:\n${vocab.preferred.join(", ")}\nThe list is a convenience, not a constraint. It reflects what this archive usually collects, and notes on entirely different subjects are normal and expected. Tag the note for what it is actually about: if that needs a word not on the list, use that word. Never stretch a listed tag to cover something it does not really describe — a wrong tag from the list is the worst outcome of all, worse than any new tag.`
      : `Tag the note for what it is actually about.`,
    Object.keys(vocab.usage).length
      ? `Some tags here are narrower than their names. Use these only as described:\n${
          Object.entries(vocab.usage).map(([t, u]) => `- "${t}": ${u}`).join("\n")
        }`
      : "",
    vocab.collection.length
      ? `Never use ${quotedList(vocab.collection)}: those are collection tags, applied later from the source.`
      : "",
  ].filter(Boolean).join(" ");

  const r = await fetch(`${OPENROUTER_BASE}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${OPENROUTER_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: "openai/gpt-4o-mini",
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content: `Extract metadata from the user's captured thought. Return JSON with:
- "title": a short (under 12 words) descriptive title for this note — the headline of the article being referenced, or a title you'd give the user's own observation if there's no external source (null only if the content is too short/fragmentary to title, e.g. a one-word note).
- "people": array of people mentioned in the user's own commentary or discussion (empty if none). Do NOT include the author of an external article/post/video being referenced here — that goes in "author" instead.
- "author": the named author, writer, or speaker of an external piece (article, post, video, quote) that this thought references or summarizes (null if none, or if this is the user's own original observation with no external source). If that person is also discussed further in the thought itself, list them in both "author" and "people".
- "source_name": the name of the publication, newsletter, site, or channel the referenced piece came from, if any (null if none).
- "source_url": a URL explicitly given for the source, if any (null if none).
- "published_date": the ORIGINAL publish date of the external piece being referenced, as YYYY-MM-DD (null if none is stated or this isn't referencing external content). This is different from when the user captured the note — only fill this in if a publish/posted date is explicitly stated or strongly implied in the text.
- "action_items": array of implied to-dos (empty if none)
- "dates_mentioned": array of dates YYYY-MM-DD (empty if none)
- "topics": array of 1-3 short topic tags (always at least one). ${topicsGuidance}
- "type": one of "observation", "task", "idea", "reference", "person_note"
Only extract what's explicitly there.`,
        },
        { role: "user", content: text },
      ],
    }),
  });
  const d = await r.json();
  try {
    return canonicalizeMetadata(JSON.parse(d.choices[0].message.content));
  } catch {
    return { topics: ["uncategorized"], type: "observation" };
  }
}

// --- Reading text from a photo (the catalog's camera button) ---
//
// A plain route, not an MCP tool: only the catalog sends photos, and a tool
// taking a base64 image would sit in every AI client's tool list for nothing.
// The photo is passed straight to the model and never stored; only the text
// comes back, and it becomes a note only when Stewart saves it.

const PHOTO_MODEL = "google/gemini-3.5-flash-lite";
const PHOTO_MAX_CHARS = 12_000_000; // ~9 MB of image; the catalog sends well under 1 MB

const PHOTO_PROMPT = `Transcribe the text in this photo so it can be saved as a note.
- Copy the words exactly as printed or written. Do not summarise, translate, correct or add anything.
- Prose (a book page, an article, a sign): give it as paragraphs. Join lines that were only broken by the width of the page, and rejoin words hyphenated across a line break.
- Leave out page furniture such as running headers, page numbers and footers, unless they are the only text.
- If the page shows text the reader has marked (underlined, highlighted, bracketed), give only that text.
- A list, table or receipt: keep one item per line, in the order shown, with its amounts.
- If a word cannot be read, write [?] in its place.
- If there is no readable text, reply with nothing at all.
Reply with the text only: no introduction, no comments, no Markdown code fences.`;

// Photos inside notes: see photos.ts. Upload one (JSON { image: <data URL> })
// and get back its path for ![caption](photo:<path>); or ask for links to show
// some (JSON { paths: [...] }), which expire after an hour.
const photoJson = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...corsHeaders } });

async function uploadPhoto(c: Context): Promise<Response> {
  let image: unknown;
  try { image = (await c.req.json()).image; } catch { return photoJson({ error: "Send JSON: { image: <data URL> }." }, 400); }
  const decoded = decodeImage(image);
  if ("error" in decoded) return photoJson({ error: decoded.error }, 400);
  const path = newPhotoPath(decoded.mime);
  const { error } = await supabase.storage.from(PHOTO_BUCKET)
    .upload(path, decoded.bytes, { contentType: decoded.mime, upsert: false });
  if (error) return photoJson({ error: "Could not store the photo: " + error.message }, 502);
  return photoJson({ path });
}

async function signPhotos(c: Context): Promise<Response> {
  let paths: string[] = [];
  try { paths = cleanPaths((await c.req.json()).paths); } catch { return photoJson({ error: "Send JSON: { paths: [...] }." }, 400); }
  if (!paths.length) return photoJson({ urls: {} });
  const { data, error } = await supabase.storage.from(PHOTO_BUCKET).createSignedUrls(paths, PHOTO_SIGN_SECONDS);
  if (error) return photoJson({ error: "Could not open the photos: " + error.message }, 502);
  const urls: Record<string, string> = {};
  for (const d of data || []) if (d.path && d.signedUrl) urls[d.path] = d.signedUrl;
  return photoJson({ urls, expires_in: PHOTO_SIGN_SECONDS });
}

// Sound recordings: the same two routes for audio (see photos.ts).
async function uploadAudio(c: Context): Promise<Response> {
  let sound: unknown;
  try { sound = (await c.req.json()).audio; } catch { return photoJson({ error: "Send JSON: { audio: <data URL> }." }, 400); }
  const decoded = decodeAudio(sound);
  if ("error" in decoded) return photoJson({ error: decoded.error }, 400);
  const path = newAudioPath(decoded.mime);
  const { error } = await supabase.storage.from(AUDIO_BUCKET)
    .upload(path, decoded.bytes, { contentType: decoded.mime, upsert: false });
  if (error) return photoJson({ error: "Could not store the recording: " + error.message }, 502);
  return photoJson({ path });
}

async function signAudio(c: Context): Promise<Response> {
  let paths: string[] = [];
  try { paths = cleanAudioPaths((await c.req.json()).paths); } catch { return photoJson({ error: "Send JSON: { paths: [...] }." }, 400); }
  if (!paths.length) return photoJson({ urls: {} });
  const { data, error } = await supabase.storage.from(AUDIO_BUCKET).createSignedUrls(paths, PHOTO_SIGN_SECONDS);
  if (error) return photoJson({ error: "Could not open the recordings: " + error.message }, 502);
  const urls: Record<string, string> = {};
  for (const d of data || []) if (d.path && d.signedUrl) urls[d.path] = d.signedUrl;
  return photoJson({ urls, expires_in: PHOTO_SIGN_SECONDS });
}

// Writing speech out (see photos.ts): JSON { audio: <data URL> } for speech
// just recorded, or { path } for a recording already in note-audio. Returns
// { text }. Nothing is stored here.
async function transcribeAudio(c: Context): Promise<Response> {
  let body: Record<string, unknown>;
  try { body = await c.req.json(); } catch { return photoJson({ error: "Send JSON: { audio: <data URL> } or { path }." }, 400); }
  let bytes: Uint8Array, format: string;
  if (typeof body.path === "string") {
    if (!isAudioPath(body.path)) return photoJson({ error: "That is not a recording in the archive." }, 400);
    const { data, error } = await supabase.storage.from(AUDIO_BUCKET).download(body.path);
    if (error || !data) return photoJson({ error: "Could not open the recording." }, 404);
    bytes = new Uint8Array(await data.arrayBuffer());
    format = audioFormat(body.path);
  } else {
    const decoded = decodeAudio(body.audio);
    if ("error" in decoded) return photoJson({ error: decoded.error }, 400);
    bytes = decoded.bytes;
    format = audioFormat(decoded.mime);
  }
  if (bytes.length > TRANSCRIBE_MAX_BYTES) return photoJson({ error: "That is too long to write out in one go (about 15 minutes at most)." }, 400);
  const r = await fetch(`${OPENROUTER_BASE}/audio/transcriptions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${OPENROUTER_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: TRANSCRIBE_MODEL, input_audio: { data: toBase64(bytes), format } }),
  });
  const raw = await r.text();
  let out: Record<string, unknown> = {};
  try { out = JSON.parse(raw); } catch { /* reported below */ }
  if (!r.ok || typeof out.text !== "string") {
    const why = (out.error as { message?: string } | undefined)?.message || raw.slice(0, 200) || `HTTP ${r.status}`;
    return photoJson({ error: "The speech could not be written out: " + why }, 502);
  }
  return photoJson({ text: cleanTranscript(out.text) });
}

async function readPhoto(c: Context): Promise<Response> {
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json", ...corsHeaders },
    });

  let image = "";
  try {
    image = String((await c.req.json()).image || "");
  } catch {
    return json({ error: "Send JSON: { image: <data URL> }." }, 400);
  }
  if (!/^data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(image)) {
    return json({ error: "That is not a JPEG, PNG or WebP image." }, 400);
  }
  if (image.length > PHOTO_MAX_CHARS) {
    return json({ error: "That photo is too large." }, 413);
  }

  const r = await fetch(`${OPENROUTER_BASE}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${OPENROUTER_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: PHOTO_MODEL,
      temperature: 0,
      messages: [{
        role: "user",
        content: [
          { type: "text", text: PHOTO_PROMPT },
          { type: "image_url", image_url: { url: image } },
        ],
      }],
    }),
  });
  if (!r.ok) {
    const detail = (await r.text()).slice(0, 200);
    return json({ error: `The reading service failed (HTTP ${r.status}): ${detail}` }, 502);
  }
  const d = await r.json();
  const text = String(d?.choices?.[0]?.message?.content ?? "")
    .replace(/^```[a-z]*\n?|\n?```$/g, "")
    .trim();
  return json({ text });
}

// --- Books: the barcode and a photo of the book ---

const bookGet = async (url: string) => {
  const r = await fetch(url, { headers: { "User-Agent": "OpenBrainCatalog/1.0", Accept: "application/json" }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error("HTTP " + r.status);
  return await r.json();
};

// Finding a book by what was typed, however it was spelt (31 Dec 2026; the
// rules are in finder.ts). Apple Books (UK and US shops) and Open Library, and
// Google Books when it has a key. When none of them is sure, the small model
// says what was probably meant, and the lists are asked again for that: a book
// is only ever shown because a list has it.
const GOOGLE_BOOKS_KEY = Deno.env.get("GOOGLE_BOOKS_KEY") || "";
type Found = FoundTitle & { fit: number };
async function askBookLists(asked: Asked): Promise<{ found: FoundTitle[]; answered: number }> {
  const term = (asked.q || [asked.title, asked.author].filter(Boolean).join(" ")).slice(0, 200);
  const apple = (country: string) => bookGet(`https://itunes.apple.com/search?${new URLSearchParams({ term, media: "ebook", entity: "ebook", country, limit: "15" })}`).then(fromApple);
  const fields = "key,title,author_name,cover_i,first_publish_year,edition_count";
  const ol = new URLSearchParams({ fields, limit: "12" });
  if (asked.title) { ol.set("title", asked.title); if (asked.author) ol.set("author", asked.author); } else ol.set("q", term);
  const jobs = [apple("gb"), apple("us"), bookGet(`https://openlibrary.org/search.json?${ol}`).then(fromOpenLibrarySearch)];
  if (GOOGLE_BOOKS_KEY) jobs.push(bookGet(`https://www.googleapis.com/books/v1/volumes?${new URLSearchParams({ q: term, maxResults: "12", printType: "books", key: GOOGLE_BOOKS_KEY })}`).then(fromGoogleSearch));
  const got = await Promise.allSettled(jobs);
  return { found: got.flatMap((g) => g.status === "fulfilled" ? g.value : []), answered: got.filter((g) => g.status === "fulfilled").length };
}
async function guessSpelling(asked: Asked): Promise<ReturnType<typeof parseSpelling>> {
  try {
    const r = await fetch(`${OPENROUTER_BASE}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${OPENROUTER_API_KEY}`, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(9000),
      body: JSON.stringify({ model: PHOTO_MODEL, temperature: 0, response_format: { type: "json_object" },
        messages: [{ role: "system", content: SPELLING_PROMPT }, { role: "user", content: JSON.stringify(asked) }] }),
    });
    if (!r.ok) return { books: [], authors: [] };
    return parseSpelling((await r.json())?.choices?.[0]?.message?.content);
  } catch { return { books: [], authors: [] }; }
}
async function findBooks(asked: Asked): Promise<{ books: Found[]; found: FoundTitle[]; meant: { title: string; author: string | null } | null; authors: string[]; answered: number }> {
  const first = await askBookLists(asked);
  let found = first.found, answered = first.answered;
  let books = rankBooks(asked, found);
  let meant = didYouMean(asked, books), more: string[] = [];
  if (!settled(asked, books)) {
    const guess = await guessSpelling(asked);
    more = guess.authors.concat(guess.books.map((b) => b.author || "").filter(Boolean));
    const picks = guess.books.slice(0, 2);
    const again = await Promise.all(picks.map((b) => askBookLists({ title: b.title, author: b.author || undefined })));
    const sure = picks.flatMap((b, i) => rankBooks({ title: b.title, author: b.author || undefined }, again[i].found, 3).filter((x) => x.fit >= 0.8));
    answered = Math.max(answered, ...again.map((a) => a.answered));
    found = found.concat(again.flatMap((a) => a.found));
    if (sure.length && (!books.length || books[0].fit < 0.8)) {
      const have = new Set(sure.map((b) => b.title + b.author));
      books = [...sure, ...books.filter((b) => !have.has(b.title + b.author))].slice(0, 12);
      if (asked.title && !meant) meant = { title: sure[0].title, author: sure[0].author };
    }
  }
  // An author spelt as the lists spell it needs no other names offered.
  const right = !!asked.author && books.some((b) => (b.author || "").toLowerCase().includes(asked.author!.toLowerCase()));
  return { books, found, meant, authors: right ? [] : similarAuthors(asked.author || (books.length ? "" : asked.q), found, more), answered };
}

async function matchingBookNote(title: string): Promise<{ id: string; title: string } | null> {
  try {
    const { data } = await supabase.from("thoughts").select("id, content, created_at, metadata")
      .contains("metadata", { topics: [BOOK_TAG] }).limit(5000);
    const hit = findBook(((data || []) as { id: string; content: string; created_at: string; metadata: Record<string, unknown> }[]).map((r) => bookFrom(r)), title);
    return hit ? { id: hit.id, title: hit.title } : null;
  } catch { return null; } // matching is a nicety
}

// Open Library, then Google Books; the cover is kept in the archive's photos.
async function lookUpIsbn(code: string, keepCover = true): Promise<Record<string, unknown>> {
  let book: FoundBook | null = null;
  let unreachable = 0;
  try { book = fromOpenLibrary(await bookGet(`https://openlibrary.org/api/books?bibkeys=ISBN:${code}&format=json&jscmd=data`), code); } catch { unreachable++; }
  // Apple Books knows ISBNs too, and often has a cover Open Library lacks.
  if (!book || !book.cover_url) {
    try {
      const hit = fromApple(await bookGet(`https://itunes.apple.com/lookup?isbn=${code}&country=gb`))[0];
      if (hit && !book) book = { isbn: code, title: hit.title, author: hit.author, year: hit.year, cover_url: hit.url, source: hit.source };
      else if (hit && book) book.cover_url = hit.url;
    } catch { unreachable++; }
  }
  if (!book && GOOGLE_BOOKS_KEY) {
    try { book = fromGoogleBooks(await bookGet(`https://www.googleapis.com/books/v1/volumes?q=isbn:${code}&key=${GOOGLE_BOOKS_KEY}`), code); } catch { /* the other two have answered */ }
  }
  if (!book) return { found: unreachable === 2 ? "unreachable" : false, isbn: code };
  let cover: string | null = null;
  if (keepCover && book.cover_url && /^https:\/\//.test(book.cover_url)) {
    try {
      const r = await fetch(book.cover_url, { headers: { "User-Agent": "OpenBrainCatalog/1.0" }, signal: AbortSignal.timeout(8000) });
      const mime = (r.headers.get("content-type") || "").split(";")[0].trim();
      const bytes = new Uint8Array(await r.arrayBuffer());
      // Open Library answers a missing cover with a 1x1 gif; anything that small is not a cover.
      if (r.ok && /^image\/(jpeg|png|webp)$/.test(mime) && bytes.length > 2000 && bytes.length < 5_000_000) {
        const path = newPhotoPath(mime);
        const { error } = await supabase.storage.from(PHOTO_BUCKET).upload(path, bytes, { contentType: mime, upsert: false });
        if (!error) cover = path;
      }
    } catch { /* no cover; he can photograph it */ }
  }
  const note = await matchingBookNote(book.title);
  return { found: true, isbn: code, title: book.title, author: book.author, year: book.year, cover, source: book.source, note };
}

// POST /identify-book { image: <data URL> }: what book is this? The model
// reads the photo (title and author off the front, or the ISBN off the back);
// an ISBN is looked up like a scanned barcode, a title is checked against the
// book lists. The photo is not stored here: the catalog keeps a front cover
// itself. Answers {found: true|"guess"|false, title, author, isbn, cover,
// side, source, note}.
async function identifyBook(c: Context): Promise<Response> {
  let image = "";
  try { image = String((await c.req.json()).image || ""); } catch { return photoJson({ error: "Send JSON: { image: <data URL> }." }, 400); }
  if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(image)) return photoJson({ error: "That is not a JPEG, PNG or WebP image." }, 400);
  if (image.length > PHOTO_MAX_CHARS) return photoJson({ error: "That photo is too large." }, 413);
  const r = await fetch(`${OPENROUTER_BASE}/chat/completions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${OPENROUTER_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: PHOTO_MODEL,
      temperature: 0,
      messages: [{ role: "user", content: [{ type: "text", text: IDENTIFY_PROMPT }, { type: "image_url", image_url: { url: image } }] }],
    }),
  });
  if (!r.ok) return photoJson({ error: `The reading service failed (HTTP ${r.status}): ${(await r.text()).slice(0, 200)}` }, 502);
  const d = await r.json();
  const seen = parseSeenBook(d?.choices?.[0]?.message?.content);
  if (!seen) return photoJson({ found: false, problem: "No title or ISBN could be read in that photo. Try the front cover, square on and in good light, or the barcode on the back." });
  if (seen.isbn) {
    const hit = await lookUpIsbn(seen.isbn, true);
    if (hit.found === true) return photoJson({ ...hit, side: seen.side });
  }
  if (!seen.title) return photoJson({ found: false, isbn: seen.isbn, problem: "The ISBN " + seen.isbn + " is not in the book lists. Type the title in." });
  const named = await findBooks({ title: seen.title, author: seen.author || undefined });
  const top = named.books[0];
  const hit = top && titleAlike(seen.title, top.title) >= 0.8 ? { ...top, isbn: null } : null;
  const title = hit ? hit.title : seen.title;
  const author = (hit && hit.author) || seen.author;
  return photoJson({
    found: hit ? true : "guess",
    title, author,
    year: hit ? hit.year : null,
    isbn: seen.isbn || (hit && hit.isbn) || null,
    cover: null,
    side: seen.side,
    source: hit ? hit.source : null,
    note: await matchingBookNote(title),
  });
}

// --- MCP Server Setup ---

import {
  TASK_COLUMNS,
  TASK_OWNERS,
  TASK_STATUSES,
  OPEN_STATUSES,
  RECUR_HELP,
  type TaskRecord,
  parseISODate,
  formatISODate,
  todayISO,
  parseRecur,
  nextRecurrence,
  formatTask,
} from "./tasks.ts";

// --- The Inbox's Sorter (see inbox.ts) ---
// Works out one item's suggestion and stores it. Never throws: when the model
// cannot be reached the plain fallback is stored instead, marked as such.
async function sortInboxItem(id: string, content: string): Promise<Suggestion> {
  let suggestion: Suggestion;
  try {
    const [vocab, projectRows] = await Promise.all([
      loadVocabulary(),
      supabase.from("tasks").select("project").not("project", "is", null).in("status", ["inbox", "next", "waiting"]).limit(500),
    ]);
    const projects = [...new Set(((projectRows.data || []) as { project: string }[]).map((r) => r.project))];
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" });
    const r = await fetch(`${OPENROUTER_BASE}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${OPENROUTER_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: SORTER_MODEL,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: sorterPrompt(today, vocab.preferred, projects) },
          { role: "user", content: content.slice(0, 6000) },
        ],
      }),
    });
    const d = await r.json();
    suggestion = normaliseSuggestion(JSON.parse(d.choices[0].message.content), content, projects);
  } catch (err) {
    console.warn("sorter failed, using fallback:", (err as Error).message);
    suggestion = fallbackSuggestion(content);
  }
  await supabase.from("inbox").update({ suggestion, suggested_at: new Date().toISOString() }).eq("id", id);
  return suggestion;
}

function inBackground(work: Promise<unknown>): void {
  // deno-lint-ignore no-explicit-any
  const rt = (globalThis as any).EdgeRuntime;
  if (rt?.waitUntil) rt.waitUntil(work.catch(() => {}));
  else work.catch(() => {});
}

function buildServer(): McpServer {
  const server = new McpServer({
    name: "open-brain",
    version: "1.0.0",
  });

  // ChatGPT compatibility: restricted connector surfaces, company knowledge, and deep
  // research look for exact read-only `search` and `fetch` tool shapes.
  server.registerTool(
    "search",
    {
      title: "Search Open Brain",
      description:
        "Search Open Brain memories by meaning. Use this read-only compatibility tool when ChatGPT needs search/fetch-style access to stored thoughts.",
      annotations: {
        readOnlyHint: true,
      },
      inputSchema: {
        query: z.string().describe("The search query to run against Open Brain thoughts"),
      },
    },
    async ({ query }) => {
      try {
        const qEmb = await getEmbedding(query);
        const { data: vector, error } = await matchThoughts({
          query_embedding: qEmb,
          // Over-fetch: the shelved ones are dropped below, and asking for
          // exactly ten would return six.
          match_threshold: 0.35,
          match_count: 20,
          filter: {},
        });

        const hidden = await shelvedIds(((vector || []) as ThoughtMatch[]).map((t) => t.id));
        const found = ((vector || []) as ThoughtMatch[]).filter((t) => !hidden.has(t.id));
        if (found.length < 10) {
          const have = new Set(found.map((t) => t.id));
          for (const hit of await keywordMatches(query, 10 - found.length)) {
            if (!have.has(hit.id)) found.push(hit);
          }
        }
        const data = found.slice(0, 10);

        if (error) {
          return {
            content: [{ type: "text" as const, text: `Search error: ${error.message}` }],
            isError: true,
          };
        }

        const results = ((data || []) as ThoughtMatch[]).map((t) => ({
          id: t.id,
          title: thoughtTitle(t.content, t.created_at, t.metadata),
          url: thoughtUrl(t.id),
        }));

        return {
          content: [{ type: "text" as const, text: JSON.stringify({ results }) }],
        };
      } catch (err: unknown) {
        return {
          content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
          isError: true,
        };
      }
    }
  );

  server.registerTool(
    "fetch",
    {
      title: "Fetch Open Brain Thought",
      description:
        "Fetch one Open Brain thought by ID after using search. Use this read-only compatibility tool to retrieve the full text and metadata for citation.",
      annotations: {
        readOnlyHint: true,
      },
      inputSchema: {
        id: z.string().describe("The Open Brain thought ID returned by the search tool"),
        max_chars: z
          .number()
          .optional()
          .describe(
            "Return only the first N characters of the text, with full metadata. Use this to confirm which note an id refers to without pulling a whole article into context. Omit for the complete text."
          ),
      },
    },
    async ({ id, max_chars }) => {
      try {
        const { data, error } = await supabase
          .from("thoughts")
          .select("id, content, metadata, created_at, updated_at")
          .eq("id", id)
          .single();

        if (error) {
          return {
            content: [{ type: "text" as const, text: `Fetch error: ${error.message}` }],
            isError: true,
          };
        }

        const thought = data as ThoughtRecord;
        const full = thought.content || "";
        const truncated = typeof max_chars === "number" && max_chars > 0 && full.length > max_chars;

        const document = {
          id: thought.id,
          title: thoughtTitle(thought.content, thought.created_at, thought.metadata),
          text: truncated ? full.slice(0, max_chars) : full,
          ...(truncated ? { truncated: true, total_chars: full.length } : {}),
          url: thoughtUrl(thought.id),
          metadata: {
            ...thought.metadata,
            created_at: thought.created_at,
            updated_at: thought.updated_at,
          },
        };

        return {
          content: [{ type: "text" as const, text: JSON.stringify(document) }],
        };
      } catch (err: unknown) {
        return {
          content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
          isError: true,
        };
      }
    }
  );

  // Maintenance: cut and embed the notes whose search pieces are missing or
  // stale (thought_chunks). Shortest first; a few per call, because each long
  // note is one embeddings request of up to ~15 pieces.
  server.registerTool(
    "backfill_chunks",
    {
      title: "Backfill search pieces",
      description:
        "Maintenance. Cut and embed up to `limit` notes whose search pieces (thought_chunks) are missing or were cut from older text, and say how many are left. Safe to call repeatedly; run it until nothing is left.",
      inputSchema: {
        limit: z.number().int().min(1).max(25).optional().default(5),
      },
    },
    async ({ limit }) => {
      const { data, error } = await supabase.rpc("thoughts_needing_chunks", { max_rows: limit });
      if (error) return { content: [{ type: "text" as const, text: `Could not list notes: ${error.message}` }], isError: true };
      const rows = (data || []) as { id: string; content: string }[];
      let done = 0;
      const failed: string[] = [];
      for (const r of rows) {
        const e = await refreshChunks(r.id, r.content);
        if (e) failed.push(`${r.id}: ${e}`);
        else done++;
      }
      const { data: left } = await supabase.rpc("thoughts_needing_chunks", { max_rows: 1000 });
      const remaining = ((left || []) as unknown[]).length;
      return {
        content: [{ type: "text" as const, text:
          `Cut and embedded ${done} note(s). ${remaining} still need it.` +
          (failed.length ? `\nFailed:\n${failed.join("\n")}` : "") }],
        ...(failed.length && !done ? { isError: true } : {}),
      };
    }
  );

  // Tool 1: Semantic Search
  server.registerTool(
    "search_thoughts",
    {
      title: "Search Thoughts",
      description:
        "Search captured thoughts by meaning. Use this when the user asks about a topic, person, or idea they've previously captured.",
      annotations: {
        readOnlyHint: true,
      },
      inputSchema: {
        query: z.string().describe("What to search for"),
        limit: z.number().optional().default(10),
        threshold: z.number().optional().default(0.35),
        include_shelved: z
          .boolean()
          .optional()
          .default(false)
          .describe(
            "Include the machine's own bookkeeping — changelog entries and work orders. Left out by default: they are a fifth of the archive and are not what anyone searches it to find. Pass true when the question is about the system's own history."
          ),
        format: z
          .enum(["text", "full", "json"])
          .optional()
          .default("text")
          .describe("\"text\" (default) for a compact one-entry-per-match summary — title, type, topics, snippet and id. \"full\" for the complete text of every match (large; prefer fetch on a single id instead). \"json\" for a machine-parseable array of full thought objects (used by the Open Brain Catalog GUI)."),
        retrieval: z
          .enum(["note", "chunks"])
          .optional()
          .describe("Leave unset. \"chunks\" matches each note by its best ~6,000-character piece, so the whole of a long note is searchable; \"note\" uses one embedding of the note's first 24,000 characters. For comparing the two."),
      },
    },
    async ({ query, limit, threshold, format, include_shelved, retrieval }) => {
      try {
        const qEmb = await getEmbedding(query);
        const { data: vector, error } = await matchThoughts({
          query_embedding: qEmb,
          match_threshold: threshold,
          // The RPC cannot filter on the shelved column, so ask for headroom
          // and drop them here. Without it a search for a well-covered subject
          // returns a short list padded with changelog entries.
          match_count: include_shelved ? limit : limit * 2,
          filter: {},
        }, retrieval ?? DEFAULT_RETRIEVAL);

        // Computed even when nothing is being hidden: format "json" labels each
        // result, so the catalog can offer its own toggle without a second copy
        // of the rule.
        const hidden = await shelvedIds(((vector || []) as ThoughtMatch[]).map((t) => t.id));
        const found = include_shelved
          ? [...((vector || []) as ThoughtMatch[])]
          : ((vector || []) as ThoughtMatch[]).filter((t) => !hidden.has(t.id));

        // Top up with literal matches so a plain keyword still finds its notes.
        if (found.length < limit) {
          const have = new Set(found.map((t) => t.id));
          for (const hit of await keywordMatches(query, limit - found.length, include_shelved)) {
            if (!have.has(hit.id)) found.push(hit);
          }
        }
        const data = found.slice(0, limit);

        if (error) {
          return {
            content: [{ type: "text" as const, text: `Search error: ${error.message}` }],
            isError: true,
          };
        }

        if (!data || data.length === 0) {
          if (format === "json") {
            return { content: [{ type: "text" as const, text: "[]" }] };
          }
          return {
            content: [{ type: "text" as const, text: `No thoughts found matching "${query}".` }],
          };
        }

        if (format === "json") {
          const items = (data as ThoughtMatch[]).map((t) => ({
            id: t.id,
            content: t.content,
            created_at: t.created_at,
            similarity: t.similarity,
            shelved: hidden.has(t.id),
            metadata: t.metadata || {},
          }));
          return { content: [{ type: "text" as const, text: JSON.stringify(items) }] };
        }

        if (format === "text") {
          const lines = (data as ThoughtMatch[]).map((t, i) => compactThought(t, i));
          return {
            content: [
              {
                type: "text" as const,
                text:
                  `Found ${data.length} thought(s):\n\n${lines.join("\n\n")}\n\n` +
                  `Use fetch(id) for the full text of one, or fetch(id, max_chars) for its opening.` +
                  (!include_shelved && hidden.size ? `\n${SHELF_HINT}` : ""),
              },
            ],
          };
        }

        const results = data.map(
          (
            t: ThoughtMatch,
            i: number
          ) => {
            const m = t.metadata || {};
            const parts = [
              `--- Result ${i + 1} (${(t.similarity * 100).toFixed(1)}% match) ---`,
              `Captured: ${new Date(t.created_at).toLocaleDateString()}`,
              `Type: ${m.type || "unknown"}`,
            ];
            if (Array.isArray(m.topics) && m.topics.length)
              parts.push(`Topics: ${(m.topics as string[]).join(", ")}`);
            if (Array.isArray(m.people) && m.people.length)
              parts.push(`People: ${(m.people as string[]).join(", ")}`);
            if (m.author) parts.push(`Author: ${m.author}`);
            if (m.source_name) parts.push(`Source: ${m.source_name}`);
            if (Array.isArray(m.action_items) && m.action_items.length)
              parts.push(`Actions: ${(m.action_items as string[]).join("; ")}`);
            parts.push(`\n${t.content}`);
            parts.push(`   [id: ${t.id}]`);
            return parts.join("\n");
          }
        );

        return {
          content: [
            {
              type: "text" as const,
              text: `Found ${data.length} thought(s):\n\n${results.join("\n\n")}`,
            },
          ],
        };
      } catch (err: unknown) {
        return {
          content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
          isError: true,
        };
      }
    }
  );

  // Tool 2: List Recent
  server.registerTool(
    "list_thoughts",
    {
      title: "List Recent Thoughts",
      description:
        "List recently captured thoughts with optional filters by type, topic, person, or time range.",
      annotations: {
        readOnlyHint: true,
      },
      inputSchema: {
        limit: z.number().optional().default(10),
        type: z.string().optional().describe("Filter by type: observation, task, idea, reference, person_note"),
        topic: z.string().optional().describe("Filter by topic tag"),
        person: z.string().optional().describe("Filter by person mentioned"),
        days: z.number().optional().describe("Only thoughts from the last N days"),
        include_shelved: z
          .boolean()
          .optional()
          .default(false)
          .describe(
            "Include the machine's own bookkeeping — changelog entries and work orders. Left out by default: they are a fifth of the archive and would fill a list of recent notes with the assistant talking about itself. Pass true to review what the system has been doing."
          ),
        format: z
          .enum(["text", "full", "json"])
          .optional()
          .default("text")
          .describe("\"text\" (default) for a compact one-entry-per-note summary — title, type, topics, snippet and id. \"full\" for the complete text of every note (large; prefer fetch on a single id instead). \"json\" for a machine-parseable array of full thought objects (used by the Open Brain Catalog GUI)."),
      },
    },
    async ({ limit, type, topic, person, days, format, include_shelved }) => {
      try {
        let q = supabase
          .from("thoughts")
          .select("id, content, metadata, created_at, shelved")
          .order("created_at", { ascending: false })
          .limit(limit);

        // In the query, not after it: filtering the page afterwards would let
        // shelved rows eat the limit and return three notes where ten were
        // asked for. thoughts_unshelved_recent_idx exists for exactly this.
        let hideShelved = !include_shelved;

        // Naming a shelved topic is asking for those notes, the same way
        // fetching by id is asking for that note. Without this,
        // list_thoughts(topic: "Changelog") answers "No thoughts found." about
        // thirty-five notes that plainly exist — the shelf is there to stop
        // bookkeeping crowding a general list, not to deny it exists when
        // somebody asks for it by name.
        //
        // The whole table is read and compared here rather than matched in the
        // query: it holds two rows, and an ilike on caller-supplied text would
        // need % and _ escaped to avoid a topic quietly matching the wrong row.
        if (hideShelved && topic) {
          const { data: shelf } = await supabase.from("shelved_topics").select("topic");
          const asked = topic.trim().toLowerCase();
          if (((shelf || []) as { topic: string }[]).some((r) => r.topic.toLowerCase() === asked)) {
            hideShelved = false;
          }
        }

        if (hideShelved) q = q.eq("shelved", false);

        if (type) q = q.contains("metadata", { type });
        if (topic) q = q.contains("metadata", { topics: [topic] });
        if (person) q = q.contains("metadata", { people: [person] });
        if (days) {
          const since = new Date();
          since.setDate(since.getDate() - days);
          q = q.gte("created_at", since.toISOString());
        }

        const { data, error } = await q;

        if (error) {
          return {
            content: [{ type: "text" as const, text: `Error: ${error.message}` }],
            isError: true,
          };
        }

        if (!data || !data.length) {
          if (format === "json") {
            return { content: [{ type: "text" as const, text: "[]" }] };
          }
          return { content: [{ type: "text" as const, text: "No thoughts found." }] };
        }

        if (format === "json") {
          const items = data.map(
            (t: {
              id: string;
              content: string;
              metadata: Record<string, unknown>;
              created_at: string;
              shelved?: boolean;
            }) => ({
              id: t.id,
              content: t.content,
              created_at: t.created_at,
              shelved: !!t.shelved,
              metadata: t.metadata || {},
            })
          );
          return { content: [{ type: "text" as const, text: JSON.stringify(items) }] };
        }

        if (format === "text") {
          const lines = (
            data as {
              id: string;
              content: string;
              metadata: Record<string, unknown>;
              created_at: string;
            }[]
          ).map((t, i) => compactThought(t, i));
          return {
            content: [
              {
                type: "text" as const,
                text:
                  `${data.length} recent thought(s):\n\n${lines.join("\n\n")}\n\n` +
                  `Use fetch(id) for the full text of one, or fetch(id, max_chars) for its opening.` +
                  (hideShelved ? `\n${SHELF_HINT}` : ""),
              },
            ],
          };
        }

        const results = data.map(
          (
            t: { id: string; content: string; metadata: Record<string, unknown>; created_at: string },
            i: number
          ) => {
            const m = t.metadata || {};
            const tags = Array.isArray(m.topics) ? (m.topics as string[]).join(", ") : "";
            const bylineLines: string[] = [];
            if (m.author) bylineLines.push(`   Author: ${m.author}`);
            if (m.source_name) bylineLines.push(`   Source: ${m.source_name}`);
            const byline = bylineLines.length ? bylineLines.join("\n") + "\n" : "";
            return `${i + 1}. [${new Date(t.created_at).toLocaleDateString()}] (${m.type || "??"}${tags ? " - " + tags : ""})\n${byline}   ${t.content}\n   [id: ${t.id}]`;
          }
        );

        return {
          content: [
            {
              type: "text" as const,
              text: `${data.length} recent thought(s):\n\n${results.join("\n\n")}`,
            },
          ],
        };
      } catch (err: unknown) {
        return {
          content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
          isError: true,
        };
      }
    }
  );

  // Tool 3: Stats
  server.registerTool(
    "thought_stats",
    {
      title: "Thought Statistics",
      description: "Get a summary of all captured thoughts: totals, types, top topics, and people.",
      annotations: {
        readOnlyHint: true,
      },
      inputSchema: {},
    },
    async () => {
      try {
        const { count } = await supabase
          .from("thoughts")
          .select("*", { count: "exact", head: true });

        const { data } = await supabase
          .from("thoughts")
          .select("metadata, created_at, shelved")
          .order("created_at", { ascending: false });

        let shelved = 0;
        const types: Record<string, number> = {};
        const topics: Record<string, number> = {};
        const people: Record<string, number> = {};

        for (const r of data || []) {
          const m = (r.metadata || {}) as Record<string, unknown>;
          if ((r as { shelved?: boolean }).shelved) shelved++;
          if (m.type) types[m.type as string] = (types[m.type as string] || 0) + 1;
          if (Array.isArray(m.topics))
            for (const t of m.topics) topics[t as string] = (topics[t as string] || 0) + 1;
          if (Array.isArray(m.people))
            for (const p of m.people) people[p as string] = (people[p as string] || 0) + 1;
        }

        const sort = (o: Record<string, number>): [string, number][] =>
          Object.entries(o)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 10);

        // The head request comes back with a null count against the live
        // database, which printed "Total thoughts: null" and, once the split
        // was added, a reading list of minus thirty-nine. The rows are already
        // in hand and every other figure below is tallied from them, so they
        // are the better source; the exact count stays as the preferred one
        // for the day the archive outgrows a single PostgREST page.
        const total = count ?? (data?.length ?? 0);

        const lines: string[] = [
          `Total thoughts: ${total}` +
            (shelved
              ? ` (${total - shelved} in the reading list, ${shelved} machine bookkeeping)`
              : ""),
          `Date range: ${
            data?.length
              ? new Date(data[data.length - 1].created_at).toLocaleDateString() +
                " → " +
                new Date(data[0].created_at).toLocaleDateString()
              : "N/A"
          }`,
          "",
          "Types:",
          ...sort(types).map(([k, v]) => `  ${k}: ${v}`),
        ];

        if (Object.keys(topics).length) {
          lines.push("", "Top topics:");
          for (const [k, v] of sort(topics)) lines.push(`  ${k}: ${v}`);
        }

        if (Object.keys(people).length) {
          lines.push("", "People mentioned:");
          for (const [k, v] of sort(people)) lines.push(`  ${k}: ${v}`);
        }

        return { content: [{ type: "text" as const, text: lines.join("\n") }] };
      } catch (err: unknown) {
        return {
          content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
          isError: true,
        };
      }
    }
  );

  // Tool 4: Capture Thought
  server.registerTool(
    "capture_thought",
    {
      title: "Capture Thought",
      description:
        "Save a new thought to the Open Brain. Generates an embedding and extracts metadata automatically. Use this when the user wants to save something to their brain directly from any AI client — notes, insights, decisions, or migrated content from other systems.",
      annotations: {
        readOnlyHint: false,
        openWorldHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
      inputSchema: {
        content: z.string().describe("The thought to capture — a clear, standalone statement that will make sense when retrieved later by any AI"),
        author: z.string().optional().describe("Who wrote it. Overrides the extractor — used when the writer is known for certain, e.g. a note typed into the catalog by its owner."),
        published_date: z.string().optional().describe("YYYY-MM-DD. Overrides the extractor. For a note written here rather than captured from elsewhere, this is the day it was filed."),
        source_name: z.string().optional().describe("Where it came from. Overrides the extractor."),
        parent_thought_id: z
          .string()
          .optional()
          .describe("If set, bidirectionally links the new thought to this existing thought's id (both thoughts get each other's id added to metadata.linked_thought_ids). Used when spinning a note off from a link found inside another note."),
      },
    },
    async ({ content, author, published_date, source_name, parent_thought_id }) => {
      try {
        const [embedding, metadata] = await Promise.all([
          getEmbedding(content),
          extractMetadata(content),
        ]);

        const extractedLinks = extractLinksFromContent(content);
        const linkedIds = parent_thought_id ? [parent_thought_id] : [];

        // Known facts beat guesses: the extractor infers an author and a date
        // from the text, which is right for captured reading and wrong for a
        // note whose writer and filing date the caller already knows.
        if (author !== undefined) metadata.author = author;
        if (published_date !== undefined) metadata.published_date = published_date;
        if (source_name !== undefined) metadata.source_name = source_name;

        // upsert_thought stores p_payload directly into the `metadata` column
        // (no unwrapping) — pass the metadata fields flat, not nested under a
        // "metadata" key, or every lookup of metadata.type/topics/etc. downstream
        // ends up looking one level too deep and finds nothing.
        const { data: upsertResult, error: upsertError } = await supabase.rpc("upsert_thought", {
          p_content: content,
          p_payload: {
            ...metadata,
            source: "mcp",
            extracted_links: extractedLinks,
            linked_thought_ids: linkedIds,
          },
        });

        if (upsertError) {
          return {
            content: [{ type: "text" as const, text: `Failed to capture: ${upsertError.message}` }],
            isError: true,
          };
        }

        const thoughtId = upsertResult?.id;
        const { error: embError } = await supabase
          .from("thoughts")
          .update({ embedding })
          .eq("id", thoughtId);

        if (embError) {
          return {
            content: [{ type: "text" as const, text: `Failed to save embedding: ${embError.message}` }],
            isError: true,
          };
        }
        if (thoughtId) await refreshChunks(thoughtId, content, embedding);

        let linkWarning = "";
        if (parent_thought_id && thoughtId) {
          const { data: parent, error: parentFetchErr } = await supabase
            .from("thoughts")
            .select("id, metadata")
            .eq("id", parent_thought_id)
            .maybeSingle();
          if (parentFetchErr || !parent) {
            linkWarning = ` (warning: could not link back to parent thought — ${parentFetchErr?.message || "not found"})`;
          } else {
            const parentMeta = (parent.metadata || {}) as Record<string, unknown>;
            const existing = Array.isArray(parentMeta.linked_thought_ids)
              ? (parentMeta.linked_thought_ids as string[])
              : [];
            if (!existing.includes(thoughtId)) {
              const { error: parentUpdErr } = await supabase
                .from("thoughts")
                .update({ metadata: { ...parentMeta, linked_thought_ids: [...existing, thoughtId] } })
                .eq("id", parent_thought_id);
              if (parentUpdErr) linkWarning = ` (warning: could not link back to parent thought — ${parentUpdErr.message})`;
            }
          }
        }

        const meta = metadata as Record<string, unknown>;
        let confirmation = `Captured as ${meta.type || "thought"}`;
        if (meta.title) confirmation += `: "${meta.title}"`;
        if (Array.isArray(meta.topics) && meta.topics.length)
          confirmation += ` — ${(meta.topics as string[]).join(", ")}`;
        if (Array.isArray(meta.people) && meta.people.length)
          confirmation += ` | People: ${(meta.people as string[]).join(", ")}`;
        if (meta.author) confirmation += ` | Author: ${meta.author}`;
        if (meta.source_name) confirmation += ` | Source: ${meta.source_name}`;
        if (meta.published_date) confirmation += ` | Published: ${meta.published_date}`;
        if (Array.isArray(meta.action_items) && meta.action_items.length)
          confirmation += ` | Actions: ${(meta.action_items as string[]).join("; ")}`;
        if (extractedLinks.length) confirmation += ` | Found ${extractedLinks.length} link(s) in the text`;
        if (parent_thought_id) confirmation += ` | Linked to ${parent_thought_id}${linkWarning}`;
        confirmation += ` | id: ${thoughtId}`;

        return {
          content: [{ type: "text" as const, text: confirmation }],
        };
      } catch (err: unknown) {
        return {
          content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
          isError: true,
        };
      }
    }
  );

  // Tool 5: Delete Thought
  server.registerTool(
    "delete_thought",
    {
      title: "Delete Thought",
      description:
        "Permanently delete a captured thought by ID. IDs are shown in the output of list_thoughts and search_thoughts as \"[id: ...]\". Use this to remove test entries, duplicates, or mistakes. This cannot be undone.",
      annotations: {
        readOnlyHint: false,
        openWorldHint: false,
        destructiveHint: true,
        idempotentHint: true,
      },
      inputSchema: {
        id: z.string().describe("The ID of the thought to delete, as returned by list_thoughts, search_thoughts, search, or fetch"),
      },
    },
    async ({ id }) => {
      try {
        const { data: existing, error: fetchError } = await supabase
          .from("thoughts")
          .select("id, content")
          .eq("id", id)
          .maybeSingle();

        if (fetchError) {
          return {
            content: [{ type: "text" as const, text: `Error checking thought: ${fetchError.message}` }],
            isError: true,
          };
        }

        if (!existing) {
          return {
            content: [{ type: "text" as const, text: `No thought found with id "${id}". It may already be deleted.` }],
            isError: true,
          };
        }

        const { error: deleteError } = await supabase
          .from("thoughts")
          .delete()
          .eq("id", id);

        if (deleteError) {
          return {
            content: [{ type: "text" as const, text: `Failed to delete: ${deleteError.message}` }],
            isError: true,
          };
        }

        const preview = existing.content.replace(/\s+/g, " ").trim().slice(0, 80);
        const suffix = existing.content.length > 80 ? "…" : "";
        return {
          content: [
            {
              type: "text" as const,
              text: `Deleted thought ${id}: "${preview}${suffix}"`,
            },
          ],
        };
      } catch (err: unknown) {
        return {
          content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
          isError: true,
        };
      }
    }
  );

  // Tool 6: Backfill Author/Source
  server.registerTool(
    "backfill_author_source",
    {
      title: "Backfill Author/Source Metadata",
      description:
        "Maintenance tool: re-extracts \"author\" and \"source_name\"/\"source_url\" metadata for existing thoughts that are missing them, without touching their existing type/topics/people/action_items. \"Missing\" means the field is absent OR explicitly null, so imports that write {\"author\": null} are picked up. It fills only the empty fields and never overwrites a value that is already set. Safe to re-run: each processed thought is stamped with \"author_backfilled_at\", and stamped thoughts are skipped, so a row the extractor genuinely found nothing in is not retried on every run.",
      annotations: {
        readOnlyHint: false,
        openWorldHint: false,
        destructiveHint: false,
        idempotentHint: true,
      },
      inputSchema: {},
    },
    async () => {
      try {
        const { data, error } = await supabase.from("thoughts").select("id, content, metadata");
        if (error) {
          return {
            content: [{ type: "text" as const, text: `Error: ${error.message}` }],
            isError: true,
          };
        }

        const candidates = (data || []).filter((t) => {
          const m = (t.metadata || {}) as Record<string, unknown>;
          // A thought is a candidate when it has NEITHER author nor
          // source_name — same rule as before. What changed is the test for
          // "hasn't got one": missing means absent OR explicitly null. An
          // import that writes {"author": null} leaves the key present, and
          // the old check (=== undefined) skipped those rows permanently.
          // Deliberately not "either field missing": a note with an author
          // and no source is usually a note that never had one (a thought of
          // your own, a policy document), and widening this would re-extract
          // scores of them on every run for nothing.
          const needsAuthor = m.author == null;
          const needsSource = m.source_name == null;
          if (!needsAuthor || !needsSource) return false;
          // Idempotence: once a run has tried a row, don't try it again just
          // because the extractor legitimately found nothing in it.
          return m.author_backfilled_at === undefined;
        });

        if (!candidates.length) {
          return {
            content: [
              {
                type: "text" as const,
                text: "Nothing to backfill — every thought either has author/source metadata or has already been through a backfill run.",
              },
            ],
          };
        }

        let updated = 0;
        let foundSomething = 0;
        const errors: string[] = [];

        // Small concurrent batches so a large backlog doesn't risk hitting the
        // edge function's request timeout with a long sequential chain of
        // OpenRouter calls.
        const BATCH = 5;
        for (let i = 0; i < candidates.length; i += BATCH) {
          const batch = candidates.slice(i, i + BATCH);
          await Promise.all(
            batch.map(async (t) => {
              try {
                const extracted = (await extractMetadata(t.content)) as Record<string, unknown>;
                const m = (t.metadata || {}) as Record<string, unknown>;
                // Fill only what is missing. Candidates have neither field
                // today, so this is belt-and-braces — but it means widening
                // the filter later cannot silently clobber a real value.
                const author = m.author ?? extracted.author ?? null;
                const source_name = m.source_name ?? extracted.source_name ?? null;
                const source_url = m.source_url ?? extracted.source_url ?? null;
                const newMetadata = {
                  ...m,
                  author,
                  source_name,
                  source_url,
                  author_backfilled_at: new Date().toISOString(),
                };
                const { error: updErr } = await supabase
                  .from("thoughts")
                  .update({ metadata: newMetadata })
                  .eq("id", t.id);
                if (updErr) {
                  errors.push(`${t.id}: ${updErr.message}`);
                } else {
                  updated++;
                  if (author || source_name) foundSomething++;
                }
              } catch (err: unknown) {
                errors.push(`${t.id}: ${(err as Error).message}`);
              }
            })
          );
        }

        let summary = `Backfilled ${updated}/${candidates.length} thought(s); ${foundSomething} had an author or source to extract.`;
        if (errors.length) summary += `\n${errors.length} error(s):\n` + errors.join("\n");
        return { content: [{ type: "text" as const, text: summary }] };
      } catch (err: unknown) {
        return {
          content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
          isError: true,
        };
      }
    }
  );

  // The vocabulary, for anything that needs to read it without reaching the
  // database directly. Nothing does today — tidy-archive.py, which used to,
  // was retired once the nightly job took over folding — but a list this
  // central should be readable by a script that has the access key and no
  // database credentials, rather than only by copying it out again.
  server.registerTool(
    "topic_vocabulary",
    {
      title: "Topic Vocabulary",
      description:
        "The controlled vocabulary: the topic tags the capture extractor is told to reuse, the collection tags it is told never to guess, the scope rule (`usage`) for any tag narrower than its name, and (json only) the heading each tag is grouped under in the catalog. This table is the single source of truth — the capture prompt reads it at runtime, so a change here takes effect on the next capture with no redeploy. Read-only; add or retire a term with one INSERT or DELETE on public.topic_vocabulary.",
      annotations: {
        readOnlyHint: true,
      },
      inputSchema: {
        format: z
          .enum(["text", "json"])
          .optional()
          .default("text")
          .describe("\"text\" (default) for a readable summary. \"json\" for {preferred: [...], collection: [...], usage: {tag: rule}, headings: {tag: {heading, suggested, parent?}}, sides: {heading: personal|work}, parents: {heading: parent heading}, personal: {exact: [...], contains: [...]}} — use this when a script is going to write the list to a file."),
      },
    },
    async ({ format }) => {
      try {
        const vocab = await loadVocabulary();
        if (format === "json") {
          // Headings are read fresh, not cached with the vocabulary: only the
          // catalog asks for them, once per load, and a heading Stewart has just
          // set should show on the next reload rather than a minute later.
          const { data: rows } = await supabase
            .from("topic_headings")
            .select("topic, heading, source, parent_topic");
          // parent: the tag this one sits under, where it has one (2 Nov 2026):
          // CDD under the COU project, GUI under Open Brain.
          const headings = Object.fromEntries(
            ((rows || []) as { topic: string; heading: string; source: string; parent_topic: string | null }[])
              .map((r) => [r.topic, {
                heading: r.heading,
                suggested: r.source === "suggested",
                ...(r.parent_topic ? { parent: r.parent_topic } : {}),
              }])
          );
          const { data: sideRows } = await supabase
            .from("heading_sides")
            .select("heading, side, parent");
          const sideList = (sideRows || []) as { heading: string; side: string; parent: string | null }[];
          const sides = Object.fromEntries(sideList.map((r) => [r.heading, r.side]));
          // A heading can hang under another on the same side (2 Nov 2026):
          // Traditions → Practice → Mindfulness teacher training, AI → AI products.
          const parents = Object.fromEntries(
            sideList.filter((r) => r.parent).map((r) => [r.heading, r.parent as string])
          );
          // Tags that put a note on Personal only, whatever else it carries
          // (public.personal_rules). Matched exactly or as a substring.
          const { data: ruleRows } = await supabase
            .from("personal_rules")
            .select("pattern, match");
          const rules = (ruleRows || []) as { pattern: string; match: string }[];
          const personal = {
            exact: rules.filter((r) => r.match === "exact").map((r) => r.pattern),
            contains: rules.filter((r) => r.match === "contains").map((r) => r.pattern),
          };
          // Hidden tags (9 Dec 2026): one list for every device. Absent when
          // the table cannot be read, so the catalog keeps its own copy.
          const { data: hidRows, error: hidErr } = await supabase
            .from("hidden_tags")
            .select("topic");
          const hidden = hidErr ? undefined : ((hidRows || []) as { topic: string }[]).map((r) => r.topic);
          return { content: [{ type: "text" as const, text: JSON.stringify({ ...vocab, headings, sides, parents, personal, ...(hidden ? { hidden } : {}) }) }] };
        }
        const lines = [
          `Preferred topics (${vocab.preferred.length}), in the order the extractor is shown them:`,
          ...vocab.preferred.map((t) => `  ${t}`),
        ];
        if (vocab.collection.length) {
          lines.push(
            "",
            `Collection tags (${vocab.collection.length}) — applied later from the source, never guessed at capture:`,
            ...vocab.collection.map((t) => `  ${t}`)
          );
        }
        return { content: [{ type: "text" as const, text: lines.join("\n") }] };
      } catch (err: unknown) {
        return {
          content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
          isError: true,
        };
      }
    }
  );

  // Tool 7: Normalize known name aliases
  server.registerTool(
    "normalize_names",
    {
      title: "Normalize Person Names",
      description:
        "Maintenance tool: applies the server's known name aliases (see NAME_ALIASES in source, e.g. \"Nate\" -> \"Nate B. Jones\") to every thought's author, people, and source_name metadata. Idempotent — only updates rows whose metadata actually changes, so it's safe to re-run after adding a new alias.",
      annotations: {
        readOnlyHint: false,
        openWorldHint: false,
        destructiveHint: false,
        idempotentHint: true,
      },
      inputSchema: {},
    },
    async () => {
      try {
        const { data, error } = await supabase.from("thoughts").select("id, metadata");
        if (error) {
          return {
            content: [{ type: "text" as const, text: `Error: ${error.message}` }],
            isError: true,
          };
        }

        let changed = 0;
        const errors: string[] = [];
        for (const t of data || []) {
          const original = (t.metadata || {}) as Record<string, unknown>;
          const canon = canonicalizeMetadata(original);
          if (JSON.stringify(canon) === JSON.stringify(original)) continue;
          const { error: updErr } = await supabase
            .from("thoughts")
            .update({ metadata: canon })
            .eq("id", t.id);
          if (updErr) errors.push(`${t.id}: ${updErr.message}`);
          else changed++;
        }

        let summary = `Normalized names on ${changed} thought(s).`;
        if (errors.length) summary += `\n${errors.length} error(s):\n` + errors.join("\n");
        return { content: [{ type: "text" as const, text: summary }] };
      } catch (err: unknown) {
        return {
          content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
          isError: true,
        };
      }
    }
  );

  // Tool 8: Update Thought
  server.registerTool(
    "update_thought",
    {
      title: "Update Thought",
      description:
        "Edit an existing thought's content and/or metadata fields (type, title, author, published_date, updated_date, source_name, source_url, topics, people, color, and for a book note finished_date, reads and rating). Only the fields you provide are changed — everything else is left as-is. If content is provided, its extracted_links are recomputed (deterministically, via regex — this does NOT re-run AI extraction, so it won't silently rewrite your topics/type/author).",
      annotations: {
        readOnlyHint: false,
        openWorldHint: false,
        destructiveHint: false,
        idempotentHint: true,
      },
      inputSchema: {
        id: z.string().describe("The id of the thought to update"),
        content: z.string().optional().describe("New content for the thought"),
        type: z.enum(["observation", "task", "idea", "reference", "person_note"])
          .nullable().optional()
          .describe("New type (pass null to clear). The AI extractor's guess is often wrong for notes it has not seen the shape of before, so this allows a correction."),
        title: z.string().nullable().optional().describe("New title (pass null to clear)"),
        author: z.string().nullable().optional().describe("New author (pass null to clear)"),
        published_date: z.string().nullable().optional().describe("New published date, YYYY-MM-DD (pass null to clear)"),
        updated_date: z.string().nullable().optional().describe("When this note was last changed, YYYY-MM-DD (pass null to clear). The catalog stamps this itself when an edit changes something; housekeeping scripts leave it alone so tidying tags does not read as revising the note."),
        source_name: z.string().nullable().optional().describe("New source name (pass null to clear)"),
        source_url: z.string().nullable().optional().describe("New source URL (pass null to clear)"),
        topics: z.array(z.string()).optional().describe("Replacement topics array"),
        people: z.array(z.string()).optional().describe("Replacement people array"),
        color: z.enum(["heather", "sea", "teal", "moss", "ochre", "blossom"])
          .nullable().optional()
          .describe("The note's card colour in the catalog's card view (pass null to clear). Display only; it means nothing else."),
        finished_date: z.string().nullable().optional().describe("For a book note (tagged Book): the day Stewart finished reading it, YYYY-MM-DD (pass null to clear). The Books page groups books read by this year."),
        rating: z.number().int().min(1).max(5).nullable().optional().describe("For a book note: Stewart's rating, 1 to 5 whole stars (pass null to clear)."),
        reads: z.array(z.string()).optional().describe("For a book note: every time he read it, replacing the list: each \"YYYY-MM-DD\" (the day finished), \"YYYY\" (about that year) or \"before\" (read before, no date). [] clears. finished_date follows (the latest exact day)."),
      },
    },
    async ({ id, content, type, title, author, published_date, updated_date, source_name, source_url, topics, people, color, finished_date, rating, reads }) => {
      try {
        const { data: existing, error: fetchError } = await supabase
          .from("thoughts")
          .select("id, content, metadata")
          .eq("id", id)
          .maybeSingle();

        if (fetchError || !existing) {
          return {
            content: [{ type: "text" as const, text: `Could not find thought "${id}" — ${fetchError?.message || "no such thought"}.` }],
            isError: true,
          };
        }

        const meta = { ...((existing.metadata || {}) as Record<string, unknown>) };
        if (type !== undefined) meta.type = type;
        if (title !== undefined) meta.title = title;
        if (author !== undefined) meta.author = author;
        if (published_date !== undefined) meta.published_date = published_date;
        if (updated_date !== undefined) meta.updated_date = updated_date;
        if (source_name !== undefined) meta.source_name = source_name;
        if (source_url !== undefined) meta.source_url = source_url;
        if (topics !== undefined) meta.topics = topics;
        if (people !== undefined) meta.people = people;
        if (color !== undefined) { if (color === null) delete meta.color; else meta.color = color; }
        // finished_date is the latest read: setting it changes that read (or
        // makes the first); null takes it away. reads replaces the whole list.
        if (finished_date !== undefined) {
          const now = readsOf(meta);
          let list = now.slice(0, -1);
          if (finished_date !== null) {
            const day = checkDay(finished_date);
            if (!day) return { content: [{ type: "text" as const, text: `"${finished_date}" is not a day: write it YYYY-MM-DD.` }], isError: true };
            list = [...list, day];
          }
          const next = withReads(meta, list);
          delete meta.reads; delete meta.finished_date;
          Object.assign(meta, next);
        }
        if (reads !== undefined) {
          const bad = reads.filter((r) => !checkRead(r));
          if (bad.length) return { content: [{ type: "text" as const, text: `"${bad[0]}" is not a read: write YYYY-MM-DD, a year like 2019, or before.` }], isError: true };
          const next = withReads(meta, reads);
          delete meta.reads; delete meta.finished_date;
          Object.assign(meta, next);
        }
        if (rating !== undefined) { if (rating === null) delete meta.rating; else meta.rating = rating; }

        const update: Record<string, unknown> = { metadata: canonicalizeMetadata(meta) };
        const newContent = content !== undefined ? content : existing.content;
        if (content !== undefined) {
          update.content = content;
          meta.extracted_links = extractLinksFromContent(content);
          update.metadata = canonicalizeMetadata(meta);
          update.embedding = await getEmbedding(content);
        }

        const { error: updErr } = await supabase.from("thoughts").update(update).eq("id", id);
        if (updErr) {
          return {
            content: [{ type: "text" as const, text: `Failed to update: ${updErr.message}` }],
            isError: true,
          };
        }
        if (content !== undefined) await refreshChunks(id, content, update.embedding as number[]);

        const preview = newContent.replace(/\s+/g, " ").trim().slice(0, 80);
        return {
          content: [{ type: "text" as const, text: `Updated thought ${id}: "${preview}${newContent.length > 80 ? "…" : ""}"` }],
        };
      } catch (err: unknown) {
        return {
          content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
          isError: true,
        };
      }
    }
  );

  // Books read (11 Dec 2026). A book is a note tagged "Book" with
  // finished_date and rating in its metadata; see books.ts.
  async function bookRows() {
    const { data, error } = await supabase
      .from("thoughts")
      .select("id, content, created_at, metadata")
      .contains("metadata", { topics: [BOOK_TAG] })
      .limit(5000);
    if (error) throw new Error(error.message);
    return (data || []) as { id: string; content: string; created_at: string; metadata: Record<string, unknown> }[];
  }

  async function linkTwo(a: string, b: string): Promise<string | null> {
    if (a === b) return null;
    const { data: rows, error } = await supabase.from("thoughts").select("id, metadata").in("id", [a, b]);
    if (error || !rows || rows.length !== 2) return `could not link ${b} — ${error?.message || "no such note"}`;
    for (const row of rows) {
      const other = row.id === a ? b : a;
      const meta = (row.metadata || {}) as Record<string, unknown>;
      const ids = Array.isArray(meta.linked_thought_ids) ? (meta.linked_thought_ids as string[]) : [];
      if (ids.includes(other)) continue;
      const { error: e } = await supabase.from("thoughts").update({ metadata: { ...meta, linked_thought_ids: [...ids, other] } }).eq("id", row.id);
      if (e) return `could not link ${b} — ${e.message}`;
    }
    return null;
  }

  server.registerTool(
    "log_book",
    {
      title: "Log a Book Read",
      description:
        "Log a book Stewart has finished (\"I've finished Dune\", \"log Determined, four stars\"), or one he read long ago (\"I read Children of Time about 2016\", \"I read Dune years ago\"). If a note tagged Book already has that title it is updated: a read is added (so finishing a book he has read before counts as a reread and shows in both years), rating set, \"Want to Read\" dropped, any notes added at the end with the day's date, and nothing else he wrote is touched. Otherwise a new book note is made: first line \"Title — Author\", then his notes. Shows on the catalog's Books page under the year it was finished. Say back what was logged, and ask for a rating if he gave none.",
      annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false, idempotentHint: true },
      inputSchema: {
        title: z.string().describe("The book's title, as said. Matched to an existing book note, ignoring case, a leading The/A and any subtitle."),
        author: z.string().optional().describe("The book's author, if known. Only used for a new note, or one with no author yet."),
        finished_date: z.string().optional().describe("YYYY-MM-DD, the day he finished it. Defaults to today (Jersey), unless finished_year or read_before is given."),
        finished_year: z.union([z.number().int(), z.string()]).optional().describe("A guessed year, when he doesn't know the day (\"about 2016\")."),
        read_before: z.boolean().optional().describe("He read it some time ago and has no idea when."),
        rating: z.number().int().min(1).max(5).optional().describe("1 to 5 whole stars."),
        notes: z.string().optional().describe("What he thought of it, in his words. Added to the note, never replacing it."),
        link_to: z.array(z.string()).optional().describe("Ids of other notes (books, ideas) to link this book to, both ways."),
        cover: z.string().optional().describe("A photo path (YYYY/MM/<uuid>.jpg) from find_book_by_isbn or the photo upload: the cover, put under the note's first line. Replaces a cover the note already has."),
        isbn: z.string().optional().describe("The book's ISBN, kept in the note's metadata."),
      },
    },
    async ({ title, author, finished_date, finished_year, read_before, rating, notes, link_to, cover: coverIn, isbn }) => {
      let cover = coverIn;
      try {
        const name = (title || "").trim();
        if (!name) return { content: [{ type: "text" as const, text: "Which book? The title is needed." }], isError: true };
        const today = londonToday();
        const read = finished_date !== undefined ? checkDay(finished_date)
          : finished_year !== undefined ? (/^\d{4}$/.test(String(finished_year).trim()) ? checkRead(String(finished_year).trim()) : null)
          : read_before ? "before" : today;
        if (!read) return { content: [{ type: "text" as const, text: finished_date !== undefined ? `"${finished_date}" is not a day: write it YYYY-MM-DD.` : `"${finished_year}" is not a year.` }], isError: true };
        const day = read.length === 10 ? read : null;
        if (rating !== undefined) {
          const r = checkRating(rating);
          if ("problem" in r) return { content: [{ type: "text" as const, text: r.problem }], isError: true };
        }
        const words = (notes || "").trim();
        if (cover !== undefined && !isPhotoPath(cover)) return { content: [{ type: "text" as const, text: "That cover is not a photo path from this archive." }], isError: true };
        const code = isbn ? isbn13(isbn) : null;
        const putCover = (text: string) => {
          if (!cover) return text;
          const had = /!\[Cover\]\(photo:[^)]+\)/;
          return had.test(text) ? text.replace(had, `![Cover](photo:${cover})`) : withCover(text, cover);
        };
        const rows = await bookRows();
        const hit = findBook(rows.map((r) => ({ ...bookFrom(r), row: r })), name);
        // On the want-to-read list? Its reason and cover come with it.
        // Reading it now (or rereading that note) comes first.
        const { data: wantRows } = await supabase.from("books_wanted").select("*").in("status", ["want", "reading"]);
        const open = (wantRows || []) as Wanted[];
        const wanted = (hit && open.find((w) => w.status === "reading" && w.note_id === hit.id))
          || findBook(open.filter((w) => w.status === "reading"), name) || findBook(open.filter((w) => w.status === "want"), name);
        if (!cover && wanted?.cover && !hit) cover = wanted.cover;

        let id: string;
        let said: string;
        let times = 1, again = false;
        if (hit) {
          const meta = { ...hit.row.metadata };
          meta.topics = withTags(bookTopics(meta.topics, true), wanted?.tags);
          const before = readsOf(meta);
          const after = addRead(before, read);
          delete meta.finished_date; delete meta.reads;
          Object.assign(meta, withReads(meta, after));
          times = after.length;
          again = before.length > 0 && after.length > before.length;
          if (rating !== undefined) meta.rating = rating;
          if (author && author.trim() && !meta.author) meta.author = author.trim();
          meta.updated_date = today;
          if (code) meta.isbn = code;
          const update: Record<string, unknown> = {};
          if (words || cover) {
            const content = putCover(words ? appendNotes(hit.row.content, words, today) : hit.row.content);
            meta.extracted_links = extractLinksFromContent(content);
            update.content = content;
            update.embedding = await getEmbedding(content);
          }
          update.metadata = canonicalizeMetadata(meta);
          const { error } = await supabase.from("thoughts").update(update).eq("id", hit.id);
          if (error) return { content: [{ type: "text" as const, text: `Failed to log: ${error.message}` }], isError: true };
          if (update.content) await refreshChunks(hit.id, update.content as string, update.embedding as number[]);
          id = hit.id;
          said = `Logged "${hit.title}" (your note already there)`;
        } else {
          const content = putCover(newBookContent(name, author || wanted?.author || null, wanted ? wantedNotes(wanted.why, words) : words));
          const [embedding, extracted] = await Promise.all([getEmbedding(content), extractMetadata(content)]);
          const payload: Record<string, unknown> = {
            ...extracted,
            type: "reference",
            title: name,
            author: author && author.trim() ? author.trim() : (wanted?.author || null),
            published_date: today,
            topics: withTags(bookTopics(extracted.topics, true), wanted?.tags),
            ...withReads({}, [read]),
            source: "mcp",
            extracted_links: extractLinksFromContent(content),
            linked_thought_ids: [],
          };
          if (rating !== undefined) payload.rating = rating;
          if (code) payload.isbn = code;
          delete payload.action_items;
          const { data: up, error } = await supabase.rpc("upsert_thought", { p_content: content, p_payload: canonicalizeMetadata(payload) });
          if (error || !up?.id) return { content: [{ type: "text" as const, text: `Failed to log: ${error?.message || "no id came back"}` }], isError: true };
          id = up.id;
          await supabase.from("thoughts").update({ embedding }).eq("id", id);
          await refreshChunks(id, content, embedding);
          said = `Logged "${name}" as a new book note`;
        }

        if (wanted) {
          await supabase.from("books_wanted").update({ status: "read", done_at: day || today, note_id: id }).eq("id", wanted.id);
          said += wanted.status === "reading" ? " (off Reading now)" : " (off the want-to-read list)";
        }
        const problems: string[] = [];
        for (const other of link_to || []) {
          const p = await linkTwo(id, other);
          if (p) problems.push(p);
        }
        said += read === "before" ? ", read before (no date)" : read.length === 4 ? `, finished about ${read}` : `, finished ${readWords(read)}`;
        if (again) said += `, read ${times} times now (this is the ${ordinal(times)})`;
        if (rating !== undefined) said += `, ${rating} star${rating === 1 ? "" : "s"}`;
        else said += ", no rating yet";
        if (words) said += ", notes added";
        if (cover) said += ", cover kept";
        if (link_to && link_to.length) said += `, linked to ${link_to.length - problems.length} note${link_to.length - problems.length === 1 ? "" : "s"}`;
        if (problems.length) said += ` (${problems.join("; ")})`;
        return { content: [{ type: "text" as const, text: `${said}. id: ${id}` }] };
      } catch (err: unknown) {
        return { content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }], isError: true };
      }
    }
  );

  server.registerTool(
    "find_book_by_isbn",
    {
      title: "Find a Book by its Barcode",
      description:
        "Look up a book by the ISBN on its barcode (Open Library and Apple Books) and keep its cover as a photo in the archive. Returns JSON: {found, isbn, title, author, year, cover (photo path or null), source, note: {id, title} if a book note with that title already exists}. Pass cover and isbn on to log_book. Used by the catalog's Scan the barcode.",
      annotations: { readOnlyHint: false, openWorldHint: true, destructiveHint: false, idempotentHint: false },
      inputSchema: {
        isbn: z.string().describe("The ISBN-13 under the barcode (978… or 979…), or an ISBN-10."),
        keep_cover: z.boolean().optional().describe("Save the cover into the archive's photos (default true)."),
      },
    },
    async ({ isbn, keep_cover }) => {
      const code = isbn13(isbn);
      const out = (o: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(o) }] });
      if (!code) return out({ found: false, problem: "That is not a book's barcode: an ISBN starts 978 or 979 and its last digit checks the rest." });
      return out(await lookUpIsbn(code, keep_cover !== false));
    }
  );

  server.registerTool(
    "find_books",
    {
      title: "Find Books",
      description:
        "Find a book by whatever is typed or said, forgiving spelling: q is anything (\"service model tchaicoskvy\"), or give title and author. Looks in Apple Books and Open Library. Returns JSON {books: [{title, author, year, url, thumb, source}], meant: {title, author} when the spelling was put right, authors: [similar names]}. Use it to check a title and author before log_book, start_reading or add_want_to_read. Saves nothing.",
      annotations: { readOnlyHint: true, openWorldHint: true, destructiveHint: false, idempotentHint: true },
      inputSchema: {
        q: z.string().max(200).optional().describe("Anything: part of a title, an author, or both"),
        title: z.string().max(300).optional().describe("Or the title on its own"),
        author: z.string().max(300).optional().describe("and the author, as he spelt it"),
      },
    },
    async ({ q, title, author }) => {
      const asked: Asked = title && title.trim() ? { title: title.trim(), author: author?.trim() || undefined } : { q: (q || author || "").trim() };
      const out = (o: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(o) }] });
      if (!asked.title && !asked.q) return out({ books: [], meant: null, authors: [], problem: "What should it look for?" });
      const r = await findBooks(asked);
      return out({ books: r.books.map(({ title, author, year, url, thumb, source }) => ({ title, author, year, url, thumb, source })), meant: r.meant, authors: r.authors,
        ...(!r.answered ? { problem: "The book lists did not answer just now." } : {}) });
    }
  );

  server.registerTool(
    "suggest_book_covers",
    {
      title: "Suggest Book Covers",
      description:
        "Covers for a book, found by title and author in Apple Books and in every edition Open Library has: up to 24, each {url, thumb, label (year, publisher), source}. Misspelt names are forgiven: meant is the title and author it looked for instead, authors are similar names. Nothing is saved; pass the one Stewart picks to keep_book_cover. Used by the catalog's Choose a cover.",
      annotations: { readOnlyHint: true, openWorldHint: true, destructiveHint: false, idempotentHint: true },
      inputSchema: {
        title: z.string().describe("The book's title"),
        author: z.string().optional().describe("The author, if known: it narrows the search a lot"),
      },
    },
    async ({ title, author }) => {
      const name = (title || "").trim().slice(0, 300);
      const by = (author || "").trim().slice(0, 300);
      if (!name) return { content: [{ type: "text" as const, text: JSON.stringify({ covers: [], problem: "Which book? The title is needed." }) }] };
      const r = await findBooks({ title: name, author: by || undefined });
      const want = r.meant || { title: name, author: by || null };
      // Asked again under the right name: Open Library finds nothing for a misspelt one.
      if (r.meant) r.found.push(...(await askBookLists({ title: r.meant.title, author: r.meant.author || undefined })).found);
      const same = (b: FoundTitle) => titleAlike(want.title, b.title) >= 0.8 && (!want.author || !b.author || authorAlike(want.author, b.author) >= 0.6);
      const mine = r.found.filter(same);
      const from = (source: string) => mine.filter((b) => b.source === source).map(asCover).filter((c) => c !== null);
      // Every edition of the one or two likeliest works, not just the first cover of each.
      const works = [...new Map(mine.filter((b) => b.work).sort((a, b) => (b.editions || 0) - (a.editions || 0)).map((b) => [b.work!, b])).keys()].slice(0, 2);
      const eds = await Promise.allSettled(works.map((w) => bookGet(`https://openlibrary.org${w}/editions.json?limit=100`).then(coversFromEditions)));
      const covers = mixCovers([from("Apple Books"), from("Open Library"), from("Google Books"), eds.flatMap((e) => e.status === "fulfilled" ? e.value : [])]);
      return { content: [{ type: "text" as const, text: JSON.stringify({ covers, meant: r.meant, authors: r.authors, ...(!r.answered ? { problem: "The book lists did not answer just now." } : {}) }) }] };
    }
  );

  server.registerTool(
    "fix_book_name",
    {
      title: "Correct a Book's Title or Author",
      description:
        "Put right how a book's title and author are spelt, on its note (id) or its line on the reading or want-to-read list (wanted_id). Only the title, the author and the first line the app itself wrote change; nothing Stewart wrote is touched. Only when he has said so.",
      annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false, idempotentHint: true },
      inputSchema: {
        id: z.string().optional().describe("The book note"),
        wanted_id: z.string().optional().describe("Or the list line"),
        title: z.string().min(1).max(300),
        author: z.string().max(300).nullable().optional(),
      },
    },
    async ({ id, wanted_id, title, author }) => {
      const fail = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });
      const c = checkWanted({ title, author });
      if ("problem" in c) return fail(c.problem);
      const now = { title: c.row.title, author: c.row.author };
      if (!id === !wanted_id) return fail("Say which book: its note, or its line on the list.");
      if (wanted_id) {
        const { data, error } = await supabase.from("books_wanted").update(now).eq("id", wanted_id).select("id");
        if (error || !data?.length) return fail(`Could not change it: ${error?.message || "that book is not on the list"}`);
        return { content: [{ type: "text" as const, text: JSON.stringify({ wanted_id, ...now }) }] };
      }
      const { data: row, error } = await supabase.from("thoughts").select("id, content, created_at, metadata").eq("id", id!).maybeSingle();
      if (error || !row) return fail("No book note has that id.");
      const meta = (row.metadata || {}) as Record<string, unknown>;
      if (!(Array.isArray(meta.topics) && meta.topics.some((t) => String(t).toLowerCase() === BOOK_TAG.toLowerCase()))) return fail("That note is not a book.");
      const was = bookFrom(row as Parameters<typeof bookFrom>[0]);
      const content = renameFirstLine(row.content, was, now);
      const update: Record<string, unknown> = { metadata: canonicalizeMetadata({ ...meta, title: now.title, author: now.author, updated_date: londonToday() }) };
      if (content !== row.content) { update.content = content; update.embedding = await getEmbedding(content); }
      const { error: e2 } = await supabase.from("thoughts").update(update).eq("id", id!);
      if (e2) return fail(`Could not change it: ${e2.message}`);
      if (update.content) await refreshChunks(id!, content, update.embedding as number[]);
      return { content: [{ type: "text" as const, text: JSON.stringify({ id, ...now, content }) }] };
    }
  );

  server.registerTool(
    "keep_book_cover",
    {
      title: "Keep a Book Cover",
      description:
        "Keep a cover Stewart picked from suggest_book_covers (url), or a picture of his own already uploaded to the archive's photos (path): a url is copied into the archive's photos and, when id is given, put at the top of that book's note (replacing a cover it had; any other photo stays). Returns JSON {path, id}. Without id, pass the path on to log_book's cover.",
      annotations: { readOnlyHint: false, openWorldHint: true, destructiveHint: false, idempotentHint: false },
      inputSchema: {
        url: z.string().optional().describe("The cover's url, from suggest_book_covers"),
        path: z.string().optional().describe("Or a photo path already in the archive: one he took, pasted or chose himself"),
        id: z.string().optional().describe("The book note to put it on"),
        wanted_id: z.string().optional().describe("Or a line on the want-to-read list to put it on"),
      },
    },
    async ({ url, path: own, id, wanted_id }) => {
      const fail = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });
      if (own !== undefined ? !isPhotoPath(own) : !coverHostOk(url)) return fail("Covers are only taken from the book lists, or from your own photos.");
      try {
        let path = own || "";
        if (!path) {
          const r = await fetch(url!, { headers: { "User-Agent": "OpenBrainCatalog/1.0" }, signal: AbortSignal.timeout(10000) });
          const mime = (r.headers.get("content-type") || "").split(";")[0].trim();
          const bytes = new Uint8Array(await r.arrayBuffer());
          if (!r.ok || !/^image\/(jpeg|png|webp)$/.test(mime) || bytes.length < 2000 || bytes.length > 5_000_000) return fail("That cover could not be fetched.");
          path = newPhotoPath(mime);
          const { error: upErr } = await supabase.storage.from(PHOTO_BUCKET).upload(path, bytes, { contentType: mime, upsert: false });
          if (upErr) return fail("Could not keep the cover: " + upErr.message);
        }
        if (id) {
          const { data: row, error } = await supabase.from("thoughts").select("id, content, metadata").eq("id", id).maybeSingle();
          if (error || !row) return fail(`Kept the cover (${path}) but could not find the note ${id}.`);
          const had = /!\[Cover\]\(photo:[^)]+\)/;
          const content = had.test(row.content) ? row.content.replace(had, `![Cover](photo:${path})`) : withCover(row.content, path);
          const embedding = await getEmbedding(content);
          const meta = { ...((row.metadata || {}) as Record<string, unknown>), extracted_links: extractLinksFromContent(content), updated_date: londonToday() };
          const { error: updErr } = await supabase.from("thoughts").update({ content, embedding, metadata: canonicalizeMetadata(meta) }).eq("id", id);
          if (updErr) return fail(`Kept the cover (${path}) but could not add it to the note: ${updErr.message}`);
          await refreshChunks(id, content, embedding);
        }
        if (wanted_id) {
          const { error: wErr } = await supabase.from("books_wanted").update({ cover: path }).eq("id", wanted_id);
          if (wErr) return fail(`Kept the cover (${path}) but could not add it to the list: ${wErr.message}`);
        }
        return { content: [{ type: "text" as const, text: JSON.stringify({ path, id: id || null }) }] };
      } catch (err: unknown) {
        return fail(`Error: ${(err as Error).message}`);
      }
    }
  );

  server.registerTool(
    "want_to_read",
    {
      title: "Want to Read",
      description:
        "What Stewart is reading now, then his want-to-read list (the Books page's Want to read tab): books he means to read, each with why, author, year, and a heading. Not notes: a book becomes a note when log_book logs it as read, which also takes it off this list. Use for \"what am I reading\", \"what's on my reading list\", \"what should I read next\".",
      annotations: { readOnlyHint: true, openWorldHint: false, destructiveHint: false, idempotentHint: true },
      inputSchema: {
        format: z.enum(["text", "json"]).optional().describe("\"text\" (default), or \"json\": {reading: [books], sections: [{name, books}]}"),
      },
    },
    async ({ format }) => {
      const { data, error } = await supabase.from("books_wanted").select("*").in("status", ["want", "reading"]);
      if (error) return { content: [{ type: "text" as const, text: `Could not read the list: ${error.message}` }], isError: true };
      const rows = (data || []) as Wanted[];
      return { content: [{ type: "text" as const, text: format === "json" ? JSON.stringify({ reading: readingNow(rows), sections: wantedSections(rows) }) : wantedAsText(rows) }] };
    }
  );

  server.registerTool(
    "add_want_to_read",
    {
      title: "Add to Want to Read",
      description:
        "Put a book on Stewart's want-to-read list (\"add Piranesi to my reading list\"). A book already on it is not added twice. Returns JSON {id, added, title}. Makes no note.",
      annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false, idempotentHint: true },
      inputSchema: {
        title: z.string().describe("The book's title"),
        author: z.string().optional().describe("The author, if known"),
        year: z.number().int().optional().describe("Year first published, if known"),
        why: z.string().optional().describe("Why he wants to read it, or who recommended it, in his words"),
        cover: z.string().optional().describe("A photo path from keep_book_cover or find_book_by_isbn"),
        isbn: z.string().optional().describe("The ISBN, if scanned"),
      },
    },
    async (args) => {
      const fail = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });
      const c = checkWanted(args);
      if ("problem" in c) return fail(c.problem);
      if (args.cover !== undefined && !isPhotoPath(args.cover)) return fail("That cover is not a photo path from this archive.");
      const { data: open, error: rErr } = await supabase.from("books_wanted").select("*").eq("status", "want");
      if (rErr) return fail(`Could not read the list: ${rErr.message}`);
      const same = ((open || []) as Wanted[]).find((w) => normTitle(w.title) === normTitle(c.row.title));
      if (same) return { content: [{ type: "text" as const, text: JSON.stringify({ id: same.id, added: false, title: same.title }) }] };
      const code = args.isbn ? isbn13(args.isbn) : null;
      const { data, error } = await supabase.from("books_wanted")
        .insert({ ...c.row, cover: args.cover || null, isbn: code, added: londonToday() })
        .select("id, title").single();
      if (error) return fail(`Could not add it: ${error.message}`);
      return { content: [{ type: "text" as const, text: JSON.stringify({ id: data.id, added: true, title: data.title }) }] };
    }
  );

  server.registerTool(
    "drop_want_to_read",
    {
      title: "Take Off Want to Read",
      description: "Take a book off the want-to-read list, or off Reading now, without finishing it (only when Stewart says so). The line is kept, marked dropped, so it can be put back.",
      annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false, idempotentHint: true },
      inputSchema: {
        id: z.string().describe("The line's id, from want_to_read"),
        undo: z.boolean().optional().describe("Put a dropped book back on the list"),
        to_list: z.boolean().optional().describe("For a book he is reading now: stop, and put it back on the want-to-read list"),
      },
    },
    async ({ id, undo, to_list }) => {
      const { data, error } = await supabase.from("books_wanted")
        .update(undo || to_list ? { status: "want", done_at: null } : { status: "dropped", done_at: londonToday() })
        .eq("id", id).in("status", undo ? ["dropped"] : to_list ? ["reading"] : ["want", "reading"]).select("title");
      if (error) return { content: [{ type: "text" as const, text: `Could not change the list: ${error.message}` }], isError: true };
      if (!data || !data.length) return { content: [{ type: "text" as const, text: "That book is not on the list." }], isError: true };
      return { content: [{ type: "text" as const, text: `${undo ? "Put back" : "Took off"} "${data[0].title}".` }] };
    }
  );

  server.registerTool(
    "start_reading",
    {
      title: "Start Reading a Book",
      description:
        "Put a book under Reading now (\"I've started Bee Speaker\", \"I'm reading Dune again\"). A book on the want-to-read list moves across; a book he has already read (a book note) is a reread, and finishing it adds another read to that note. Returns JSON {id, title, again, moved}. Makes no note: log_book does that when he finishes.",
      annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false, idempotentHint: true },
      inputSchema: {
        title: z.string().optional().describe("The book's title (not needed with id or note_id)"),
        author: z.string().optional().describe("The author, if known"),
        id: z.string().optional().describe("A want-to-read line's id, to start that one"),
        note_id: z.string().optional().describe("A book note's id, to read it again"),
        cover: z.string().optional().describe("A photo path: the cover he photographed, or one from keep_book_cover / find_book_by_isbn"),
        isbn: z.string().optional().describe("The ISBN, if scanned"),
      },
    },
    async ({ title, author, id, note_id, cover, isbn }) => {
      const fail = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });
      const ok = (o: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(o) }] });
      if (cover !== undefined && !isPhotoPath(cover)) return fail("That cover is not a photo path from this archive.");
      const today = londonToday();
      const code = isbn ? isbn13(isbn) : null;
      const { data: openRows, error: oErr } = await supabase.from("books_wanted").select("*").in("status", ["want", "reading"]);
      if (oErr) return fail(`Could not read the list: ${oErr.message}`);
      const open = (openRows || []) as Wanted[];
      // A want-to-read line, by id or by title.
      const line = id ? open.find((w) => w.id === id) : (!note_id && title ? findBook(open, title) : null);
      if (id && !line) return fail("That book is not on the list.");
      if (line && line.status === "reading") return ok({ id: line.id, title: line.title, again: !!line.note_id, moved: false, already: true });
      if (line) {
        const patch: Record<string, unknown> = { status: "reading", started: today };
        if (cover && !line.cover) patch.cover = cover;
        if (code && !line.isbn) patch.isbn = code;
        const { error } = await supabase.from("books_wanted").update(patch).eq("id", line.id);
        if (error) return fail(`Could not start it: ${error.message}`);
        return ok({ id: line.id, title: line.title, again: false, moved: true });
      }
      // A book already read: a reread of that note.
      let note: { id: string; title: string; author: string | null; cover: string | null } | null = null;
      const rows = await bookRows();
      const books = rows.map((r) => ({ ...bookFrom(r), row: r }));
      const hit = note_id ? books.find((b) => b.id === note_id) : title ? findBook(books.filter((b) => !b.want_to_read), title) : null;
      if (note_id && !hit) return fail("No book note has that id.");
      if (hit) {
        const m = /!\[Cover\]\(photo:([^)]+)\)/.exec(hit.row.content) || /!\[[^\]\n]*\]\(photo:(\d{4}\/\d{2}\/[0-9a-f-]{36}\.(?:jpg|webp|png))\)/.exec(hit.row.content);
        note = { id: hit.id, title: hit.title, author: hit.author, cover: m ? m[1] : null };
        const same = open.find((w) => w.status === "reading" && w.note_id === hit.id);
        if (same) return ok({ id: same.id, title: same.title, again: true, moved: false, already: true });
      }
      const c = checkWanted({ title: note ? note.title : title, author: note ? note.author : author });
      if ("problem" in c) return fail(c.problem);
      const { data, error } = await supabase.from("books_wanted")
        .insert({ ...c.row, cover: cover || note?.cover || null, isbn: code, added: today, started: today, status: "reading", note_id: note?.id || null })
        .select("id, title").single();
      if (error) return fail(`Could not start it: ${error.message}`);
      return ok({ id: data.id, title: data.title, again: !!note, moved: false });
    }
  );

  // Which days he read (30 Dec 2026): one line a day, for the streak and the
  // reading log on the Books page. Both tools answer with the same JSON.
  const readingDaysJson = async () => {
    // PostgREST answers at most 1,000 rows a time, so read it in pages.
    const rows: ReadingDay[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase.from("reading_days").select("day, read, title, wanted_id").order("day").range(from, from + 999);
      if (error) throw new Error(error.message);
      rows.push(...((data || []) as ReadingDay[]));
      if (!data || data.length < 1000) break;
    }
    return JSON.stringify(readingRun(rows, londonToday()));
  };

  server.registerTool(
    "reading_days",
    {
      title: "Reading Days",
      description:
        "The days Stewart read a book, his reading streak and his best run. Returns JSON {today, streak, best, passes: [days], days: [{day, read, title, wanted_id}]}. The first missed day in a week (Monday first) is a free pass; a second starts the count again. Use for \"what's my reading streak\", \"did I read yesterday\".",
      annotations: { readOnlyHint: true, openWorldHint: false, destructiveHint: false, idempotentHint: true },
      inputSchema: {},
    },
    async () => {
      try { return { content: [{ type: "text" as const, text: await readingDaysJson() }] }; }
      catch (err: unknown) { return { content: [{ type: "text" as const, text: `Could not read the reading days: ${(err as Error).message}` }], isError: true }; }
    }
  );

  server.registerTool(
    "log_reading_day",
    {
      title: "Log a Reading Day",
      description:
        "Say whether Stewart read on a day (\"I read today\", \"I read Emma yesterday\", \"I didn't read on Sunday\"). One line a day: logging a day again changes it. Not for finishing a book: that is log_book. Returns the same JSON as reading_days.",
      annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false, idempotentHint: true },
      inputSchema: {
        day: z.string().optional().describe("YYYY-MM-DD; today if left out. Never a day to come"),
        read: z.boolean().optional().describe("true (default) he read; false he did not"),
        title: z.string().optional().describe("The book, if he said which. Leave out if he didn't"),
        wanted_id: z.string().uuid().optional().describe("Its Reading now id, from want_to_read, if known"),
      },
    },
    async ({ day, read, title, wanted_id }) => {
      const fail = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });
      const today = londonToday();
      const d = day === undefined ? today : checkDay(day);
      if (!d || d < "2000-01-01") return fail("The day must be written YYYY-MM-DD.");
      if (d > today) return fail("That day hasn't come yet.");
      const did = read !== false;
      const name = (title || "").trim();
      if (name.length > 300) return fail("That title is too long.");
      const { error } = await supabase.from("reading_days").upsert({
        day: d, read: did, title: did && name ? name : null, wanted_id: did && wanted_id ? wanted_id : null, updated_at: new Date().toISOString(),
      }, { onConflict: "day" });
      if (error) return fail(`Could not log the day: ${error.message}`);
      try { return { content: [{ type: "text" as const, text: await readingDaysJson() }] }; }
      catch (err: unknown) { return fail(`Logged it, but could not read the days back: ${(err as Error).message}`); }
    }
  );

  // Shelves and book tags (31 Dec 2026), after Goodreads. Every tool that
  // changes a shelf answers with all the shelves, so the page never guesses.
  const shelvesJson = async () => {
    const all = async <T,>(table: string, cols: string, order: string): Promise<T[]> => {
      const rows: T[] = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await supabase.from(table).select(cols).order(order).range(from, from + 999);
        if (error) throw new Error(error.message);
        rows.push(...((data || []) as unknown as T[]));
        if (!data || data.length < 1000) return rows;
      }
    };
    const [shelves, places, lines] = await Promise.all([
      all<ShelfRow & { removed_at: string | null }>("book_shelves", "id, name, position, removed_at", "id"),
      all<PlaceRow>("book_shelf_books", "id, shelf_id, note_id, wanted_id, added_at", "id"),
      all<LineRow>("books_wanted", "id, status, note_id", "id"),
    ]);
    return JSON.stringify({ shelves: shelvesOut(shelves.filter((s) => !s.removed_at), places, lines) });
  };
  const shelfFail = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });
  const shelfAnswer = async () => {
    try { return { content: [{ type: "text" as const, text: await shelvesJson() }] }; }
    catch (err: unknown) { return shelfFail(`Could not read the shelves: ${(err as Error).message}`); }
  };
  const bookRefShape = z.object({ note_id: z.string().uuid().optional(), wanted_id: z.string().uuid().optional() });

  server.registerTool(
    "book_shelves",
    {
      title: "Book Shelves",
      description:
        "Stewart's own book shelves (\"Science fiction\", \"Sea and shore\") and what is on each. Returns JSON {shelves: [{id, name, books: [{note_id} or {wanted_id}]}]}: note_id is a finished book's note, wanted_id a line from want_to_read. Reading now, Want to read and Finished are not here: they look after themselves.",
      annotations: { readOnlyHint: true, openWorldHint: false, destructiveHint: false, idempotentHint: true },
      inputSchema: {},
    },
    shelfAnswer,
  );

  server.registerTool(
    "save_book_shelf",
    {
      title: "Make, Rename or Remove a Book Shelf",
      description:
        "Make a shelf (name only), rename one (id and name), or take one away (id and remove; only when Stewart says so). Taking a shelf away leaves its books alone, and undo puts it back with them. Returns the same JSON as book_shelves, and for a new shelf its id as made.",
      annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false, idempotentHint: false },
      inputSchema: {
        id: z.string().uuid().optional().describe("The shelf, from book_shelves. Leave out to make one"),
        name: z.string().optional().describe("Its name, up to 60 letters"),
        remove: z.boolean().optional().describe("Take the shelf away"),
        undo: z.boolean().optional().describe("Put back a shelf taken away"),
        books: z.array(bookRefShape).max(200).optional().describe("For a new shelf: the books to start it with"),
      },
    },
    async ({ id, name, remove, undo, books }) => {
      let made: string | null = null;
      if (id && (remove || undo)) {
        const { data, error } = await supabase.from("book_shelves").update({ removed_at: undo ? null : new Date().toISOString() }).eq("id", id).select("id");
        if (error) return shelfFail(error.code === "23505" ? "Another shelf has that name now." : `Could not change the shelf: ${error.message}`);
        if (!data?.length) return shelfFail("No shelf has that id.");
      } else {
        const c = checkShelfName(name);
        if ("problem" in c) return shelfFail(c.problem);
        const refs = (books || []).map(bookRef);
        if (refs.some((x) => !x)) return shelfFail("Each book needs a note_id or a wanted_id, not both.");
        if (id) {
          const { data, error } = await supabase.from("book_shelves").update({ name: c.name }).eq("id", id).is("removed_at", null).select("id");
          if (error) return shelfFail(error.code === "23505" ? `There is already a shelf called “${c.name}”.` : `Could not rename it: ${error.message}`);
          if (!data?.length) return shelfFail("No shelf has that id.");
        } else {
          const { data: last } = await supabase.from("book_shelves").select("position").order("position", { ascending: false }).limit(1);
          const { data, error } = await supabase.from("book_shelves").insert({ name: c.name, position: (last?.[0]?.position ?? 0) + 1 }).select("id").single();
          if (error) return shelfFail(error.code === "23505" ? `There is already a shelf called “${c.name}”.` : `Could not make the shelf: ${error.message}`);
          made = data.id;
          for (const ref of refs) {
            const { error: e } = await supabase.from("book_shelf_books").insert({ shelf_id: made, ...ref });
            if (e && e.code !== "23505") return shelfFail(`Made the shelf, but could not put a book on it: ${e.message}`);
          }
        }
      }
      try { return { content: [{ type: "text" as const, text: JSON.stringify({ ...JSON.parse(await shelvesJson()), made }) }] }; }
      catch (err: unknown) { return shelfFail(`Saved, but could not read the shelves back: ${(err as Error).message}`); }
    }
  );

  server.registerTool(
    "put_on_shelf",
    {
      title: "Put Books on a Shelf",
      description:
        "Put books on one of Stewart's shelves, or take them off (on: false). A book can be on as many shelves as he likes, and being on one already is fine. Returns the same JSON as book_shelves.",
      annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false, idempotentHint: true },
      inputSchema: {
        shelf_id: z.string().uuid().describe("The shelf, from book_shelves"),
        books: z.array(bookRefShape).min(1).max(200).describe("Each {note_id} for a finished book, or {wanted_id} for a line from want_to_read"),
        on: z.boolean().optional().describe("true (default) puts them on; false takes them off"),
      },
    },
    async ({ shelf_id, books, on }) => {
      const refs = books.map(bookRef);
      if (refs.some((x) => !x)) return shelfFail("Each book needs a note_id or a wanted_id, not both.");
      const { data: shelf } = await supabase.from("book_shelves").select("id").eq("id", shelf_id).is("removed_at", null).maybeSingle();
      if (!shelf) return shelfFail("No shelf has that id.");
      for (const ref of refs as Record<string, string>[]) {
        if (on === false) {
          // A finished book may have been put there while it was still a line.
          const ids = ref.note_id ? ((await supabase.from("books_wanted").select("id").eq("note_id", ref.note_id)).data || []).map((x: { id: string }) => x.id) : [];
          const { error } = await supabase.from("book_shelf_books").delete().eq("shelf_id", shelf_id).match(ref);
          const { error: e2 } = ids.length ? await supabase.from("book_shelf_books").delete().eq("shelf_id", shelf_id).in("wanted_id", ids) : { error: null };
          if (error || e2) return shelfFail(`Could not take it off: ${(error || e2)!.message}`);
        } else {
          const { error } = await supabase.from("book_shelf_books").insert({ shelf_id, ...ref });
          if (error && error.code !== "23505") return shelfFail(error.code === "23503" ? "That book is not there any more." : `Could not put it on: ${error.message}`);
        }
      }
      return shelfAnswer();
    }
  );

  server.registerTool(
    "tag_book",
    {
      title: "Tag a Book",
      description:
        "Set the tags on a book, replacing the ones it has. Finished books use the same tags as every other note; a book he hasn't finished keeps them on its line, and they move to its note when he finishes it. Returns JSON {tags}.",
      annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false, idempotentHint: true },
      inputSchema: {
        note_id: z.string().uuid().optional().describe("A finished book's note"),
        wanted_id: z.string().uuid().optional().describe("Or a line from want_to_read"),
        tags: z.array(z.string()).max(40).describe("All of its tags; [] for none"),
      },
    },
    async ({ note_id, wanted_id, tags }) => {
      const ref = bookRef({ note_id, wanted_id });
      if (!ref) return shelfFail("Say which book: a note_id or a wanted_id, not both.");
      const list = cleanTags(tags);
      if ("wanted_id" in ref) {
        const { data, error } = await supabase.from("books_wanted").update({ tags: list }).eq("id", ref.wanted_id).select("id");
        if (error) return shelfFail(`Could not tag it: ${error.message}`);
        if (!data?.length) return shelfFail("That book is not on the list.");
      } else {
        const { data: row, error } = await supabase.from("thoughts").select("id, metadata").eq("id", ref.note_id).maybeSingle();
        if (error || !row) return shelfFail("No note has that id.");
        const meta = { ...((row.metadata || {}) as Record<string, unknown>) };
        const had = Array.isArray(meta.topics) ? (meta.topics as string[]) : [];
        const own = had.filter((t) => ["book", "want to read"].includes(String(t).toLowerCase()));
        if (!own.length) return shelfFail("That note is not a book.");
        meta.topics = [...own, ...list];
        const { error: e } = await supabase.from("thoughts").update({ metadata: canonicalizeMetadata(meta) }).eq("id", ref.note_id);
        if (e) return shelfFail(`Could not tag it: ${e.message}`);
      }
      return { content: [{ type: "text" as const, text: JSON.stringify({ tags: list }) }] };
    }
  );

  server.registerTool(
    "list_books",
    {
      title: "List Books Read",
      description:
        "The books Stewart has finished, year by year: title, author, the day finished (or about which year) and his star rating, newest first; a book read twice shows in both years, and books read before with no date come at the end. Use for \"what did I read this year\", \"how many books in 2026\" or \"what did I give Determined\". Book notes with no finished date and the want-to-read list are left out of the text (they are in the json).",
      annotations: { readOnlyHint: true, openWorldHint: false, destructiveHint: false, idempotentHint: true },
      inputSchema: {
        year: z.string().regex(/^\d{4}$/).optional().describe("Only this year, e.g. \"2026\"."),
        format: z.enum(["text", "json"]).optional().describe("\"text\" (default), or \"json\": {years: [{year, books, rows: [{book, read, nth, times}]}], before, undated, want}."),
      },
    },
    async ({ year, format }) => {
      try {
        const books = (await bookRows()).map((r) => bookFrom(r));
        if (format === "json") {
          const g = booksByYear(books);
          if (year) g.years = g.years.filter((x) => x.year === year);
          return { content: [{ type: "text" as const, text: JSON.stringify(g) }] };
        }
        return { content: [{ type: "text" as const, text: booksAsText(books, year) }] };
      } catch (err: unknown) {
        return { content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }], isError: true };
      }
    }
  );

  // Tool 9: Link Thoughts
  server.registerTool(
    "link_thoughts",
    {
      title: "Link Thoughts",
      description:
        "Bidirectionally link two thoughts by id — each gets the other's id added to metadata.linked_thought_ids. Safe to call repeatedly (deduped).",
      annotations: {
        readOnlyHint: false,
        openWorldHint: false,
        destructiveHint: false,
        idempotentHint: true,
      },
      inputSchema: {
        id_a: z.string().describe("First thought id"),
        id_b: z.string().describe("Second thought id"),
      },
    },
    async ({ id_a, id_b }) => {
      try {
        if (id_a === id_b) {
          return {
            content: [{ type: "text" as const, text: "Cannot link a thought to itself." }],
            isError: true,
          };
        }

        const { data: rows, error } = await supabase
          .from("thoughts")
          .select("id, metadata")
          .in("id", [id_a, id_b]);

        if (error || !rows || rows.length !== 2) {
          return {
            content: [{ type: "text" as const, text: `Could not find both thoughts — ${error?.message || "one or both ids don't exist"}.` }],
            isError: true,
          };
        }

        for (const row of rows) {
          const otherId = row.id === id_a ? id_b : id_a;
          const meta = (row.metadata || {}) as Record<string, unknown>;
          const existing = Array.isArray(meta.linked_thought_ids) ? (meta.linked_thought_ids as string[]) : [];
          if (existing.includes(otherId)) continue;
          const { error: updErr } = await supabase
            .from("thoughts")
            .update({ metadata: { ...meta, linked_thought_ids: [...existing, otherId] } })
            .eq("id", row.id);
          if (updErr) {
            return {
              content: [{ type: "text" as const, text: `Failed to link: ${updErr.message}` }],
              isError: true,
            };
          }
        }

        return { content: [{ type: "text" as const, text: `Linked ${id_a} ↔ ${id_b}.` }] };
      } catch (err: unknown) {
        return {
          content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
          isError: true,
        };
      }
    }
  );

  // Tool 10: Unlink Thoughts
  server.registerTool(
    "unlink_thoughts",
    {
      title: "Unlink Thoughts",
      description: "Remove a bidirectional link between two thoughts created by link_thoughts (or by the parent_thought_id option on capture_thought).",
      annotations: {
        readOnlyHint: false,
        openWorldHint: false,
        destructiveHint: false,
        idempotentHint: true,
      },
      inputSchema: {
        id_a: z.string().describe("First thought id"),
        id_b: z.string().describe("Second thought id"),
      },
    },
    async ({ id_a, id_b }) => {
      try {
        const { data: rows, error } = await supabase
          .from("thoughts")
          .select("id, metadata")
          .in("id", [id_a, id_b]);

        if (error || !rows) {
          return {
            content: [{ type: "text" as const, text: `Error: ${error?.message || "lookup failed"}` }],
            isError: true,
          };
        }

        for (const row of rows) {
          const otherId = row.id === id_a ? id_b : id_a;
          const meta = (row.metadata || {}) as Record<string, unknown>;
          const existing = Array.isArray(meta.linked_thought_ids) ? (meta.linked_thought_ids as string[]) : [];
          if (!existing.includes(otherId)) continue;
          const { error: updErr } = await supabase
            .from("thoughts")
            .update({ metadata: { ...meta, linked_thought_ids: existing.filter((x) => x !== otherId) } })
            .eq("id", row.id);
          if (updErr) {
            return {
              content: [{ type: "text" as const, text: `Failed to unlink: ${updErr.message}` }],
              isError: true,
            };
          }
        }

        return { content: [{ type: "text" as const, text: `Unlinked ${id_a} ↔ ${id_b}.` }] };
      } catch (err: unknown) {
        return {
          content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
          isError: true,
        };
      }
    }
  );

  // Tool 11: Backfill Title/Published Date
  server.registerTool(
    "backfill_title_published",
    {
      title: "Backfill Title/Published Date Metadata",
      description:
        "Maintenance tool: re-extracts \"title\" and \"published_date\" metadata for existing thoughts captured before those fields existed, without touching other fields. Also fills in extracted_links (regex-derived) and linked_thought_ids (empty array) if missing. Safe to re-run — only processes thoughts missing title (even if null).",
      annotations: {
        readOnlyHint: false,
        openWorldHint: false,
        destructiveHint: false,
        idempotentHint: true,
      },
      inputSchema: {},
    },
    async () => {
      try {
        const { data, error } = await supabase.from("thoughts").select("id, content, metadata");
        if (error) {
          return {
            content: [{ type: "text" as const, text: `Error: ${error.message}` }],
            isError: true,
          };
        }

        const candidates = (data || []).filter((t) => {
          const m = (t.metadata || {}) as Record<string, unknown>;
          return m.title === undefined;
        });

        let updated = 0;
        let foundSomething = 0;
        const errors: string[] = [];

        const BATCH = 5;
        for (let i = 0; i < candidates.length; i += BATCH) {
          const batch = candidates.slice(i, i + BATCH);
          await Promise.all(
            batch.map(async (t) => {
              try {
                const extracted = (await extractMetadata(t.content)) as Record<string, unknown>;
                const title = extracted.title ?? null;
                const published_date = extracted.published_date ?? null;
                const existingMeta = (t.metadata || {}) as Record<string, unknown>;
                const newMetadata: Record<string, unknown> = {
                  ...existingMeta,
                  title,
                  published_date,
                };
                if (newMetadata.extracted_links === undefined) newMetadata.extracted_links = extractLinksFromContent(t.content);
                if (newMetadata.linked_thought_ids === undefined) newMetadata.linked_thought_ids = [];
                const { error: updErr } = await supabase
                  .from("thoughts")
                  .update({ metadata: newMetadata })
                  .eq("id", t.id);
                if (updErr) {
                  errors.push(`${t.id}: ${updErr.message}`);
                } else {
                  updated++;
                  if (title || published_date) foundSomething++;
                }
              } catch (err: unknown) {
                errors.push(`${t.id}: ${(err as Error).message}`);
              }
            })
          );
        }

        if (!candidates.length) {
          return {
            content: [{ type: "text" as const, text: "Nothing to backfill — every thought already has title metadata (even if null)." }],
          };
        }

        let summary = `Backfilled ${updated}/${candidates.length} thought(s); ${foundSomething} had a title or published date to extract.`;
        if (errors.length) summary += `\n${errors.length} error(s):\n` + errors.join("\n");
        return { content: [{ type: "text" as const, text: summary }] };
      } catch (err: unknown) {
        return {
          content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
          isError: true,
        };
      }
    }
  );

  // Tool 14: Create Task
  server.registerTool(
    "create_task",
    {
      title: "Create Task",
      description:
        "Add a task to Open Brain. Deliberately cheap — no embedding, no AI metadata extraction, just one insert — so that capturing something you have to do is instant. Use this whenever the user says they need to do something, rather than capture_thought, which is for things they want to remember.",
      annotations: {
        readOnlyHint: false,
        openWorldHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
      inputSchema: {
        title: z.string().describe("The task in one line, as the user would say it out loud"),
        notes: z.string().optional().describe("Anything else worth keeping: context, a phone number, what 'done' looks like"),
        status: z
          .enum(TASK_STATUSES)
          .optional()
          .describe("inbox (captured, not yet thought about — the default), next (actionable now), waiting (blocked on someone else), done, dropped (decided against, kept as a record)"),
        project: z.string().optional().describe("A grouping label, e.g. 'house' or 'open brain'"),
        due_date: z.string().optional().describe("YYYY-MM-DD. The day it is actually due — not the day you hope to do it."),
        defer_until: z
          .string()
          .optional()
          .describe("YYYY-MM-DD. Hides the task from the default list until this date. Use it for anything that cannot be started yet, so the list stays a list of things that are actually doable."),
        recur: z
          .string()
          .optional()
          .describe(`How often it repeats: ${RECUR_HELP}. The next instance is created when this one is completed.`),
        recur_from: z
          .enum(["due", "completion"])
          .optional()
          .describe("Whether the next instance counts from the due date ('due' — bins go out every Tuesday whether or not you did it) or from when you actually finished ('completion' — water the plants 5 days after you last watered them). Defaults to completion."),
        parent_id: z.string().optional().describe("The id of a task this one is a subtask of"),
        thought_id: z.string().optional().describe("The id of the thought this task came out of, linking the task back to the note that prompted it"),
        source: z.string().optional().describe("Where it was captured, e.g. 'claude' or 'catalog'. Defaults to 'mcp'."),
        owner: z
          .enum(TASK_OWNERS)
          .optional()
          .describe("Who the task is for: 'me' (Stewart — the default) or 'claude' (a job for a Claude session, such as checking a scheduled task exists). Claude's tasks are kept out of Stewart's own To do list."),
      },
    },
    async (args) => {
      try {
        const title = (args.title || "").trim();
        if (!title) {
          return {
            content: [{ type: "text" as const, text: "A task needs a title." }],
            isError: true,
          };
        }

        // Dates and repeat rules are checked before the insert so a bad one
        // comes back as an explanation rather than a Postgres constraint error.
        for (const field of ["due_date", "defer_until"] as const) {
          const value = args[field];
          if (value !== undefined && !parseISODate(value)) {
            return {
              content: [{ type: "text" as const, text: `${field} must be a real date as YYYY-MM-DD — got "${value}".` }],
              isError: true,
            };
          }
        }
        if (args.recur !== undefined && !parseRecur(args.recur)) {
          return {
            content: [{ type: "text" as const, text: `Could not read the repeat rule "${args.recur}". Try one of: ${RECUR_HELP}.` }],
            isError: true,
          };
        }

        const row = {
          title,
          notes: args.notes ?? null,
          status: args.status ?? "inbox",
          project: args.project ?? null,
          due_date: args.due_date ?? null,
          defer_until: args.defer_until ?? null,
          recur: args.recur ?? null,
          recur_from: args.recur_from ?? "completion",
          parent_id: args.parent_id ?? null,
          thought_id: args.thought_id ?? null,
          source: args.source ?? "mcp",
          owner: args.owner ?? "me",
        };

        const { data, error } = await supabase
          .from("tasks")
          .insert(row)
          .select(TASK_COLUMNS)
          .single();

        if (error) {
          return {
            content: [{ type: "text" as const, text: `Could not create the task: ${error.message}` }],
            isError: true,
          };
        }

        const t = data as TaskRecord;
        const when = t.due_date ? `, due ${t.due_date}` : "";
        return {
          content: [{ type: "text" as const, text: `Created task "${t.title}" [${t.status}]${when}. [id: ${t.id}]` }],
        };
      } catch (err: unknown) {
        return {
          content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
          isError: true,
        };
      }
    }
  );

  // Tool 15: List Tasks
  server.registerTool(
    "list_tasks",
    {
      title: "List Tasks",
      description:
        "List tasks, open ones by default. Deferred tasks and finished ones are left out unless asked for, so the default answer is a list of things that can actually be done now.",
      annotations: {
        readOnlyHint: true,
      },
      inputSchema: {
        status: z
          .array(z.enum(TASK_STATUSES))
          .optional()
          .describe("Which statuses to include. Defaults to the open ones: inbox, next, waiting."),
        project: z.string().optional().describe("Only tasks in this project"),
        owner: z
          .enum(TASK_OWNERS)
          .optional()
          .describe("Only tasks for 'me' (Stewart) or 'claude'. Omit for both. When a Claude session asks what it has been given to do, pass 'claude'."),
        due_before: z.string().optional().describe("YYYY-MM-DD — only tasks due on or before this date. Pass today's date for 'what is due now'."),
        include_deferred: z
          .boolean()
          .optional()
          .describe("Include tasks deferred to a future date. Off by default — the whole point of deferring is not to see them."),
        search: z.string().optional().describe("Case-insensitive substring match on the title"),
        limit: z.number().optional().describe("Maximum tasks to return (default 50)"),
        format: z
          .enum(["text", "json"])
          .optional()
          .describe("\"text\" (default) for one readable line per task. \"json\" for an array of full task objects, used by the Open Brain Catalog GUI."),
      },
    },
    async ({ status, project, owner, due_before, include_deferred, search, limit, format }) => {
      try {
        const today = todayISO();
        const wanted = status && status.length ? status : OPEN_STATUSES;

        let q = supabase
          .from("tasks")
          .select(TASK_COLUMNS)
          .in("status", wanted)
          .order("due_date", { ascending: true, nullsFirst: false })
          .order("created_at", { ascending: true })
          .limit(limit ?? 50);

        if (project) q = q.eq("project", project);
        if (owner) q = q.eq("owner", owner);
        if (due_before) {
          if (!parseISODate(due_before)) {
            return {
              content: [{ type: "text" as const, text: `due_before must be a real date as YYYY-MM-DD — got "${due_before}".` }],
              isError: true,
            };
          }
          q = q.lte("due_date", due_before);
        }
        // A task with no defer date has nothing to hide behind, so it always
        // counts as available.
        if (!include_deferred) q = q.or(`defer_until.is.null,defer_until.lte.${today}`);
        if (search) q = q.ilike("title", `%${search}%`);

        const { data, error } = await q;

        if (error) {
          return {
            content: [{ type: "text" as const, text: `Error: ${error.message}` }],
            isError: true,
          };
        }

        const tasks = (data || []) as TaskRecord[];

        if (format === "json") {
          return { content: [{ type: "text" as const, text: JSON.stringify(tasks) }] };
        }

        if (!tasks.length) {
          return { content: [{ type: "text" as const, text: "No tasks match." }] };
        }

        const lines = tasks.map((t, i) => formatTask(t, i, today));
        return {
          content: [{ type: "text" as const, text: `${tasks.length} task(s):\n\n${lines.join("\n\n")}` }],
        };
      } catch (err: unknown) {
        return {
          content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
          isError: true,
        };
      }
    }
  );

  // Tool 16: Update Task
  server.registerTool(
    "update_task",
    {
      title: "Update Task",
      description:
        "Change a task. Only the fields you pass are touched; pass null to clear an optional one. Use this to reschedule, defer, file into a project, or move a task to waiting or dropped. To finish a task use complete_task instead, which also handles repeats.",
      annotations: {
        readOnlyHint: false,
        openWorldHint: false,
        destructiveHint: false,
        idempotentHint: true,
      },
      inputSchema: {
        id: z.string().describe("The id of the task to update"),
        title: z.string().optional().describe("New title"),
        notes: z.string().nullable().optional().describe("New notes (null to clear)"),
        status: z.enum(TASK_STATUSES).optional().describe("New status"),
        project: z.string().nullable().optional().describe("New project (null to clear)"),
        due_date: z.string().nullable().optional().describe("New due date, YYYY-MM-DD (null to clear)"),
        defer_until: z.string().nullable().optional().describe("New defer date, YYYY-MM-DD (null to clear)"),
        recur: z.string().nullable().optional().describe(`New repeat rule (null to stop repeating): ${RECUR_HELP}`),
        recur_from: z.enum(["due", "completion"]).optional().describe("Whether repeats count from the due date or from completion"),
        parent_id: z.string().nullable().optional().describe("New parent task id (null to detach)"),
        thought_id: z.string().nullable().optional().describe("New linked thought id (null to unlink)"),
        owner: z.enum(TASK_OWNERS).optional().describe("Hand the task to 'me' (Stewart) or 'claude'"),
      },
    },
    async (args) => {
      try {
        const { id, ...fields } = args;

        const update: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(fields)) {
          if (value !== undefined) update[key] = value;
        }

        if (typeof update.title === "string") {
          update.title = update.title.trim();
          if (!update.title) {
            return {
              content: [{ type: "text" as const, text: "A task needs a title." }],
              isError: true,
            };
          }
        }

        for (const field of ["due_date", "defer_until"] as const) {
          const value = update[field];
          if (typeof value === "string" && !parseISODate(value)) {
            return {
              content: [{ type: "text" as const, text: `${field} must be a real date as YYYY-MM-DD — got "${value}".` }],
              isError: true,
            };
          }
        }
        if (typeof update.recur === "string" && !parseRecur(update.recur)) {
          return {
            content: [{ type: "text" as const, text: `Could not read the repeat rule "${update.recur}". Try one of: ${RECUR_HELP}.` }],
            isError: true,
          };
        }

        if (!Object.keys(update).length) {
          return {
            content: [{ type: "text" as const, text: "Nothing to update — pass at least one field to change." }],
            isError: true,
          };
        }

        const { data, error } = await supabase
          .from("tasks")
          .update(update)
          .eq("id", id)
          .select(TASK_COLUMNS)
          .maybeSingle();

        if (error) {
          return {
            content: [{ type: "text" as const, text: `Could not update the task: ${error.message}` }],
            isError: true,
          };
        }
        if (!data) {
          return {
            content: [{ type: "text" as const, text: `No task with id "${id}".` }],
            isError: true,
          };
        }

        const t = data as TaskRecord;
        const changed = Object.keys(update).join(", ");
        return {
          content: [{ type: "text" as const, text: `Updated ${changed} on "${t.title}" [${t.status}]. [id: ${t.id}]` }],
        };
      } catch (err: unknown) {
        return {
          content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
          isError: true,
        };
      }
    }
  );

  // Tool 17: Complete Task
  server.registerTool(
    "complete_task",
    {
      title: "Complete Task",
      description:
        "Mark a task done. If it repeats, the next instance is created automatically with its due date worked out from the repeat rule. Completing an already-completed task does nothing, so it is safe to call twice.",
      annotations: {
        readOnlyHint: false,
        openWorldHint: false,
        destructiveHint: false,
        idempotentHint: true,
      },
      inputSchema: {
        id: z.string().describe("The id of the task to complete"),
      },
    },
    async ({ id }) => {
      try {
        const { data: existing, error: fetchError } = await supabase
          .from("tasks")
          .select(TASK_COLUMNS)
          .eq("id", id)
          .maybeSingle();

        if (fetchError || !existing) {
          return {
            content: [{ type: "text" as const, text: `No task with id "${id}"${fetchError ? ` — ${fetchError.message}` : ""}.` }],
            isError: true,
          };
        }

        const task = existing as TaskRecord;

        // Calling twice must not spawn a second copy of a repeating task.
        if (task.status === "done") {
          return {
            content: [{ type: "text" as const, text: `"${task.title}" was already completed${task.completed_at ? ` on ${task.completed_at.slice(0, 10)}` : ""}.` }],
          };
        }

        const { error: updErr } = await supabase
          .from("tasks")
          .update({ status: "done" })
          .eq("id", id);

        if (updErr) {
          return {
            content: [{ type: "text" as const, text: `Could not complete the task: ${updErr.message}` }],
            isError: true,
          };
        }

        const spec = task.recur ? parseRecur(task.recur) : null;
        if (!spec) {
          return { content: [{ type: "text" as const, text: `Completed "${task.title}".` }] };
        }

        const todayStr = todayISO();
        const today = parseISODate(todayStr)!;
        // From the due date, the schedule is the thing that matters and the
        // next instance follows the old one. From completion, it follows what
        // actually happened — which is today.
        const base =
          task.recur_from === "due" && task.due_date
            ? parseISODate(task.due_date) ?? today
            : today;
        const nextDue = formatISODate(nextRecurrence(spec, base, today));

        // A task deferred until a week before it was due should stay deferred
        // until a week before it is next due, so the gap travels with it.
        let nextDefer: string | null = null;
        if (task.defer_until && task.due_date) {
          const oldDefer = parseISODate(task.defer_until);
          const oldDue = parseISODate(task.due_date);
          const newDue = parseISODate(nextDue);
          if (oldDefer && oldDue && newDue) {
            const gap = oldDue.getTime() - oldDefer.getTime();
            nextDefer = formatISODate(new Date(newDue.getTime() - gap));
          }
        }

        const { data: spawned, error: insErr } = await supabase
          .from("tasks")
          .insert({
            title: task.title,
            notes: task.notes,
            // The repeat carries on in whatever state it was being worked in,
            // but a finished or abandoned one comes back as actionable.
            status: OPEN_STATUSES.includes(task.status) ? task.status : "next",
            project: task.project,
            due_date: nextDue,
            defer_until: nextDefer,
            recur: task.recur,
            recur_from: task.recur_from,
            parent_id: task.parent_id,
            thought_id: task.thought_id,
            source: task.source,
            owner: task.owner,
          })
          .select(TASK_COLUMNS)
          .single();

        if (insErr) {
          return {
            content: [{ type: "text" as const, text: `Completed "${task.title}", but could not create the next instance: ${insErr.message}` }],
            isError: true,
          };
        }

        const next = spawned as TaskRecord;
        return {
          content: [{ type: "text" as const, text: `Completed "${task.title}". Next one due ${next.due_date}. [id: ${next.id}]` }],
        };
      } catch (err: unknown) {
        return {
          content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
          isError: true,
        };
      }
    }
  );

  // Tool 18: Delete Task
  server.registerTool(
    "delete_task",
    {
      title: "Delete Task",
      description:
        "Permanently delete a task and any subtasks under it. This is for mistakes — a task captured twice, or one typed into the wrong place. For something you have decided not to do, set its status to dropped instead, which keeps the record of having decided.",
      annotations: {
        readOnlyHint: false,
        openWorldHint: false,
        destructiveHint: true,
        idempotentHint: true,
      },
      inputSchema: {
        id: z.string().describe("The id of the task to delete"),
      },
    },
    async ({ id }) => {
      try {
        const { data, error } = await supabase
          .from("tasks")
          .delete()
          .eq("id", id)
          .select("id, title")
          .maybeSingle();

        if (error) {
          return {
            content: [{ type: "text" as const, text: `Could not delete the task: ${error.message}` }],
            isError: true,
          };
        }
        if (!data) {
          return {
            content: [{ type: "text" as const, text: `No task with id "${id}".` }],
            isError: true,
          };
        }

        return {
          content: [{ type: "text" as const, text: `Deleted "${(data as { title: string }).title}".` }],
        };
      } catch (err: unknown) {
        return {
          content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
          isError: true,
        };
      }
    }
  );

  // Tool 19: Sweep Unfiled Tasks
  //
  // The sweep itself is a Postgres function on a nightly pg_cron schedule, not
  // anything this server drives — see the 20260823 migration for why. This tool
  // exists so the sweep can be looked at rather than only trusted: run it dry to
  // see what tonight would file, or run it now instead of waiting for 05:30.
  server.registerTool(
    "sweep_unfiled_tasks",
    {
      title: "Sweep Unfiled Tasks",
      description:
        "File any captured note the extractor typed as a task but which never became a task. This normally runs itself overnight; call it to see what is waiting (dry_run) or to file it now rather than waiting. Each note is considered once and then ledgered, so deleting a task it filed is a decision that sticks — the sweep will not put it back.",
      annotations: {
        readOnlyHint: false,
        openWorldHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
      inputSchema: {
        dry_run: z
          .boolean()
          .optional()
          .describe("Report what would be filed without filing it or writing anything down. Nothing is ledgered, so a dry run can be repeated and the real sweep still does the same work afterwards."),
        limit: z.number().optional().describe("Maximum notes to consider in one pass (default 25)"),
      },
    },
    async ({ dry_run, limit }) => {
      try {
        const { data, error } = await supabase.rpc("sweep_unfiled_tasks", {
          p_dry_run: dry_run ?? false,
          p_limit: limit ?? 25,
        });

        if (error) {
          return {
            content: [{ type: "text" as const, text: `Could not run the sweep: ${error.message}` }],
            isError: true,
          };
        }

        type SweepRow = {
          thought_id: string;
          outcome: string;
          task_id: string | null;
          title: string | null;
          defer_until: string | null;
        };
        const rows = (data ?? []) as SweepRow[];
        const filed = rows.filter((r) => r.outcome === "filed");
        const seen = rows.filter((r) => r.outcome === "already_filed");

        // Nothing to file is the expected answer on most nights, so it gets a
        // sentence of its own rather than an empty list that reads like a fault.
        if (!rows.length) {
          return {
            content: [{ type: "text" as const, text: "Nothing to file — every captured task has already been through the sweep." }],
          };
        }

        const verb = dry_run ? "Would file" : "Filed";
        const lines = filed.map((r) => {
          const when = r.defer_until ? `, hidden until ${r.defer_until}` : "";
          const id = r.task_id ? ` [id: ${r.task_id}]` : "";
          return `- ${r.title}${when}${id}\n  from note ${r.thought_id}`;
        });

        const parts: string[] = [];
        parts.push(filed.length ? `${verb} ${filed.length} task(s):\n${lines.join("\n")}` : `${verb} nothing.`);
        if (seen.length) {
          parts.push(`${seen.length} note(s) already had a task and were left alone.`);
        }
        if (dry_run) {
          parts.push("Dry run — nothing was written.");
        }

        return {
          content: [{ type: "text" as const, text: parts.join("\n\n") }],
        };
      } catch (err: unknown) {
        return {
          content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
          isError: true,
        };
      }
    }
  );

  // --- The Inbox (5 Nov 2026) ---
  // Quick captures wait here, unsorted, with the Sorter's suggestion of where
  // each belongs. Filing is done by the catalog (create_task, capture_thought
  // or today's journal), which then calls settle_inbox_item.
  server.registerTool(
    "add_to_inbox",
    {
      title: "Add to Inbox",
      description:
        "Drop something into Stewart's Open Brain inbox to be sorted later: a quick line, a spoken note, a photographed page. It is not yet a note or a task. The Sorter suggests where it belongs (a task, today's journal or a note) and Stewart files it with a tap in the catalog. Use this when he asks to 'put it in the inbox' or when something should wait for him to decide.",
      annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false, idempotentHint: false },
      inputSchema: {
        content: z.string().describe("What was captured, as written or said"),
        source: z.string().optional().describe("Where it came from, e.g. 'catalog', 'telegram' or 'claude'. Defaults to 'mcp'."),
      },
    },
    async ({ content, source }) => {
      const text = (content || "").trim();
      if (!text) return { content: [{ type: "text" as const, text: "Nothing to add: the content is empty." }], isError: true };
      const { data, error } = await supabase.from("inbox").insert({ content: text, source: source || "mcp" }).select("id").single();
      if (error) return { content: [{ type: "text" as const, text: `Could not add to the inbox: ${error.message}` }], isError: true };
      const id = (data as { id: string }).id;
      inBackground(sortInboxItem(id, text));
      return { content: [{ type: "text" as const, text: `Added to the inbox. [id: ${id}]` }] };
    }
  );

  server.registerTool(
    "list_inbox",
    {
      title: "List Inbox",
      description:
        "List what is waiting in Stewart's Open Brain inbox, newest first, each with the Sorter's suggestion (task, journal or note). Filed items are left out.",
      annotations: { readOnlyHint: true },
      inputSchema: {
        limit: z.number().optional().describe("Maximum items (default 100)"),
        format: z.enum(["text", "json"]).optional().describe("\"text\" (default) or \"json\" for full objects, used by the Open Brain Catalog GUI."),
      },
    },
    async ({ limit, format }) => {
      const { data, error } = await supabase
        .from("inbox")
        .select("id, content, source, created_at, suggestion")
        .is("filed_at", null)
        .order("created_at", { ascending: false })
        .limit(Math.min(Math.max(limit || 100, 1), 500));
      if (error) return { content: [{ type: "text" as const, text: `Could not read the inbox: ${error.message}` }], isError: true };
      const rows = (data || []) as InboxRow[];
      // Anything the background sort missed is sorted now, a few at a time.
      await Promise.all(rows.filter((r) => !r.suggestion).slice(0, 6).map(async (r) => {
        r.suggestion = await sortInboxItem(r.id, r.content);
      }));
      if (format === "json") return { content: [{ type: "text" as const, text: JSON.stringify(rows) }] };
      if (!rows.length) return { content: [{ type: "text" as const, text: "The inbox is empty." }] };
      const lines = rows.map((r, i) => {
        const s = r.suggestion;
        const to = s ? ` → ${s.kind}: ${s.title}${s.due_date ? `, due ${s.due_date}` : ""}` : "";
        return `${i + 1}. ${r.content.replace(/\s+/g, " ").slice(0, 160)}${to}\n   [id: ${r.id}] (${r.source}, ${r.created_at.slice(0, 16).replace("T", " ")})`;
      });
      return { content: [{ type: "text" as const, text: `${rows.length} waiting in the inbox:\n\n${lines.join("\n\n")}` }] };
    }
  );

  server.registerTool(
    "settle_inbox_item",
    {
      title: "Settle Inbox Item",
      description:
        "Take an item out of the inbox once it has been filed: say what it became (task, journal or note, with the new id) or 'dropped' when it is not worth keeping. Only call this after the task or note has actually been made, and only when Stewart has chosen.",
      annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false, idempotentHint: true },
      inputSchema: {
        id: z.string().describe("The inbox item's id"),
        filed_as: z.enum(FILED_AS).describe("What it became: task, journal, note, or dropped"),
        filed_id: z.string().optional().describe("The id of the task or note it became"),
      },
    },
    async ({ id, filed_as, filed_id }) => {
      const { data, error } = await supabase
        .from("inbox")
        .update({ filed_as, filed_id: filed_id ?? null, filed_at: new Date().toISOString() })
        .eq("id", id)
        .is("filed_at", null)
        .select("id");
      if (error) return { content: [{ type: "text" as const, text: `Could not settle it: ${error.message}` }], isError: true };
      if (!data?.length) return { content: [{ type: "text" as const, text: `No waiting inbox item with id ${id} (already filed?).` }] };
      return { content: [{ type: "text" as const, text: filed_as === "dropped" ? "Dropped from the inbox." : `Filed as a ${filed_as}.` }] };
    }
  );

  // --- Calendars for the Today view (5 Nov 2026; see calendar.ts) ---
  server.registerTool(
    "calendar_day",
    {
      title: "Calendar Day",
      description:
        "Stewart's calendar for one day, from his personal Google calendars, with his work calendar's meetings by title only (no places or people; all-day and free entries left out). Used by the catalog's Today view.",
      annotations: { readOnlyHint: true, openWorldHint: true },
      inputSchema: {
        date: z.string().optional().describe("YYYY-MM-DD; defaults to today in London"),
        format: z.enum(["text", "json"]).optional().describe("\"text\" (default) or \"json\", used by the Open Brain Catalog GUI."),
      },
    },
    async ({ date, format }) => {
      const day = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : londonToday();
      try {
        const out = await calendarDay(day);
        if (format === "json") return { content: [{ type: "text" as const, text: JSON.stringify(out) }] };
        const time = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit" });
        const lines = out.events.map((e) => e.all_day ? `- All day: ${e.title}` : `- ${time(e.start)}–${time(e.end)} ${e.title}${e.where ? ` (${e.where})` : ""}`);
        const text = `${day}: ${out.events.length ? "\n" + lines.join("\n") : "nothing in the calendar."}${out.problems.length ? "\n\nProblems: " + out.problems.join("; ") : ""}`;
        return { content: [{ type: "text" as const, text }] };
      } catch (err) {
        return { content: [{ type: "text" as const, text: `Could not read the calendar: ${(err as Error).message}` }], isError: true };
      }
    }
  );

  // --- The Calendar page: several days, and adding an event (5 Nov 2026) ---
  // The Money app's bills on their due dates (9 Dec 2026; see bills.ts). Reads
  // only the view money_bill_calendar. Until Money's bills migration is
  // applied the view is missing, and the calendar simply has no bills.
  async function calendarBills(start: string, days: number): Promise<BillDay[]> {
    const { data, error } = await supabase.from("money_bill_calendar").select("id,name,amount,currency,first_due,repeat,ended,seen,marks");
    if (error) {
      if (/PGRST205|42P01/.test(error.code ?? "") || /does not exist|schema cache/i.test(error.message)) return [];
      throw new Error(error.message);
    }
    return billDays((data ?? []) as BillRow[], start, addDays(start, days - 1), londonToday());
  }

  server.registerTool(
    "calendar_range",
    {
      title: "Calendar Range",
      description: "Stewart's calendar for several days (up to 42) from a start date, shaped like calendar_day: personal events in full, work meetings by title only, plus the Money app's bills on their due dates (name, amount, paid or not). Used by the catalog's Calendar page.",
      annotations: { readOnlyHint: true, openWorldHint: true },
      inputSchema: {
        start: z.string().describe("YYYY-MM-DD, the first day"),
        days: z.number().describe("How many days, 1 to 42"),
        format: z.enum(["text", "json"]).optional().describe("\"text\" (default) or \"json\", used by the Open Brain Catalog GUI."),
      },
    },
    async ({ start, days, format }) => {
      const first = isDay(start) ? start : londonToday();
      try {
        const range = await calendarRange(first, days);
        const bills = await calendarBills(first, range.days).catch((e) => { range.problems.push("Bills from Money: " + (e as Error).message); return [] as BillDay[]; });
        const out = { ...range, bills };
        if (format === "json") return { content: [{ type: "text" as const, text: JSON.stringify(out) }] };
        const time = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone: "Europe/London", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
        const lines = out.events.map((e) => e.all_day ? `- ${e.start} all day: ${e.title}` : `- ${time(e.start)} ${e.title}${e.where ? ` (${e.where})` : ""}`);
        const billLines = bills.map((b) => `- ${b.date}: ${billLabel(b)}`);
        return { content: [{ type: "text" as const, text: `${out.days} days from ${first}:\n${lines.join("\n") || "nothing in the calendar."}${billLines.length ? "\n\nBills:\n" + billLines.join("\n") : ""}${out.problems.length ? "\n\nProblems: " + out.problems.join("; ") : ""}` }] };
      } catch (err) {
        return { content: [{ type: "text" as const, text: `Could not read the calendar: ${(err as Error).message}` }], isError: true };
      }
    }
  );

  server.registerTool(
    "add_calendar_event",
    {
      title: "Add Calendar Event",
      description: "Add an event to Stewart's personal Google calendar. If the Google sign-in has no write access yet, says so (needs-calendar-write) and adds nothing.",
      annotations: { readOnlyHint: false, openWorldHint: true },
      inputSchema: {
        title: z.string(),
        date: z.string().describe("YYYY-MM-DD"),
        all_day: z.boolean().optional(),
        start: z.string().optional().describe("HH:MM, London time; required unless all_day"),
        end: z.string().optional().describe("HH:MM; defaults to an hour after start"),
        where: z.string().optional(),
      },
    },
    async (args) => {
      try {
        const out = await addCalendarEvent({ ...args, all_day: !!args.all_day });
        return { content: [{ type: "text" as const, text: `Added to the calendar | id: ${out.id}${out.link ? ` | ${out.link}` : ""}` }] };
      } catch (err) {
        const msg = (err as Error).message;
        return { content: [{ type: "text" as const, text: msg === NEEDS_WRITE ? `Could not add it: ${NEEDS_WRITE} (the Google sign-in can only read calendars; run google-reauth.py to allow adding)` : `Could not add it: ${msg}` }], isError: true };
      }
    }
  );

  // --- Today's extras: stays, tides, sunrise and sunset (5 Nov 2026; see briefing.ts) ---
  server.registerTool(
    "today_extras",
    {
      title: "Today Extras",
      description:
        "For one day in Jersey: sunrise and sunset, high and low tides with heights, and the rental stay tasks from the Wishing Stream bookings system (welcome and goodbye messages, review requests) due within stay_days, with today's arrivals and departures. Used by the catalog's Today and Stays pages. With stay_mail, also the emails in Gmail's French rentals label still waiting on Stewart (in the inbox or unread, last message not his). A part that cannot be read is named in problems.",
      annotations: { readOnlyHint: true, openWorldHint: true },
      inputSchema: {
        date: z.string().optional().describe("YYYY-MM-DD; defaults to today in London"),
        stay_days: z.number().optional().describe("Show stay tasks due within this many days (overdue ones always). Default 2, at most 60."),
        stay_mail: z.boolean().optional().describe("Also read the French rentals emails waiting on Stewart (the Stays page asks; Today does not)."),
        format: z.enum(["text", "json"]).optional().describe("\"text\" (default) or \"json\", used by the Open Brain Catalog GUI."),
      },
    },
    async ({ date, stay_days, stay_mail, format }) => {
      const day = date && isDay(date) ? date : londonToday();
      const out = await todayExtras(day, typeof stay_days === "number" ? stay_days : 2, !!stay_mail);
      if (format === "json") return { content: [{ type: "text" as const, text: JSON.stringify(out) }] };
      const lines: string[] = [day];
      if (out.sun) lines.push(`Sunrise ${out.sun.sunrise}, sunset ${out.sun.sunset}`);
      if (out.tides.length) lines.push("Tides: " + out.tides.map((t) => `${t.type === "high" ? "High" : "Low"} ${t.time} (${t.height_m} m)`).join(", "));
      if (out.stays) {
        for (const m of out.stays.movements) lines.push(`${m.kind === "arrival" ? "Arriving" : "Leaving"} today: ${m.guest_name ?? "a guest"} at ${m.gite}`);
        for (const t of out.stays.tasks) lines.push(`- ${t.label} for ${t.guest_name ?? "a guest"} at ${t.gite}, due ${t.due_on} [stay task id: ${t.id}]`);
        if (!out.stays.tasks.length && !out.stays.movements.length) lines.push("No stay tasks due.");
      }
      if (out.mail) {
        for (const m of out.mail) lines.push(`Email waiting: "${m.subject}" from ${m.from}, ${m.date}${m.unread ? " (unread)" : ""} ${m.url}`);
        if (!out.mail.length) lines.push("No French rentals emails waiting.");
      }
      if (out.problems.length) lines.push("Problems: " + out.problems.join("; "));
      return { content: [{ type: "text" as const, text: lines.join("\n") }] };
    }
  );

  server.registerTool(
    "tick_stay_task",
    {
      title: "Tick Stay Task",
      description: "Mark a rental stay task (from today_extras) as done in the Wishing Stream bookings system, when Stewart says the message has gone.",
      annotations: { readOnlyHint: false, openWorldHint: true },
      inputSchema: { id: z.string().describe("The stay task's id from today_extras") },
    },
    async ({ id }) => {
      const why = await tickStayTask(id);
      return why
        ? { content: [{ type: "text" as const, text: `Could not tick it off: ${why}` }], isError: true }
        : { content: [{ type: "text" as const, text: `Ticked off stay task ${id}.` }] };
    }
  );

  // --- The Morning plan's saved blocks (5 Nov 2026; see plan.ts) ---
  server.registerTool(
    "get_day_plan",
    {
      title: "Get Day Plan",
      description: "The blocks of time Stewart planned for a day with the Morning plan (start time, minutes, title, and the task each is for).",
      annotations: { readOnlyHint: true },
      inputSchema: {
        date: z.string().optional().describe("YYYY-MM-DD; defaults to today in London"),
        format: z.enum(["text", "json"]).optional().describe("\"text\" (default) or \"json\", used by the Open Brain Catalog GUI."),
      },
    },
    async ({ date, format }) => {
      const day = date && isDay(date) ? date : londonToday();
      const { data, error } = await supabase.from("plan_blocks")
        .select("start_time, minutes, title, task_id").eq("day", day).order("start_time");
      if (error) return { content: [{ type: "text" as const, text: `Could not read the plan: ${error.message}` }], isError: true };
      const blocks = (data || []).map((r: { start_time: string; minutes: number; title: string; task_id: string | null }) =>
        ({ start: r.start_time.slice(0, 5), minutes: r.minutes, title: r.title, task_id: r.task_id }));
      if (format === "json") return { content: [{ type: "text" as const, text: JSON.stringify({ date: day, blocks }) }] };
      if (!blocks.length) return { content: [{ type: "text" as const, text: `No plan for ${day}.` }] };
      return { content: [{ type: "text" as const, text: `Plan for ${day}:\n` + blocks.map((b) => `- ${b.start} for ${b.minutes} min: ${b.title}`).join("\n") }] };
    }
  );

  server.registerTool(
    "save_day_plan",
    {
      title: "Save Day Plan",
      description: "Replace a day's plan with these blocks, once Stewart has confirmed them in the Morning plan. An empty list clears the day. Only call this with blocks he chose.",
      annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false, idempotentHint: true },
      inputSchema: {
        date: z.string().describe("YYYY-MM-DD"),
        blocks: z.array(z.object({
          start: z.string().describe("HH:MM, local time"),
          minutes: z.number(),
          title: z.string(),
          task_id: z.string().nullable().optional(),
        })).describe("The planned blocks"),
      },
    },
    async ({ date, blocks }) => {
      const checked = checkPlan(date, blocks as PlanBlockIn[]);
      if ("problem" in checked) return { content: [{ type: "text" as const, text: `Not saved: ${checked.problem}.` }], isError: true };
      const del = await supabase.from("plan_blocks").delete().eq("day", date);
      if (del.error) return { content: [{ type: "text" as const, text: `Could not save the plan: ${del.error.message}` }], isError: true };
      if (checked.rows.length) {
        const ins = await supabase.from("plan_blocks").insert(checked.rows);
        if (ins.error) return { content: [{ type: "text" as const, text: `Could not save the plan: ${ins.error.message}` }], isError: true };
      }
      return { content: [{ type: "text" as const, text: checked.rows.length ? `Saved ${checked.rows.length} block(s) for ${date}.` : `Cleared the plan for ${date}.` }] };
    }
  );

  // --- Lists (16 Nov 2026; see lists.ts) ---
  // Named lists Stewart makes in the catalog's Lists tab. Not tasks.
  const listErr = (what: string, msg: string) => ({ content: [{ type: "text" as const, text: `Could not ${what}: ${msg}` }], isError: true });
  const listOk = (v: unknown) => ({ content: [{ type: "text" as const, text: typeof v === "string" ? v : JSON.stringify(v) }] });
  const touchList = (id: string) => supabase.from("lists").update({ updated_at: new Date().toISOString() }).eq("id", id);

  server.registerTool(
    "get_lists",
    {
      title: "Get Lists",
      description: `Stewart's named lists (shopping, packing, to read or watch, ideas, ranked, checklists) with their items. Kinds: ${Object.entries(LIST_KINDS).map(([k, v]) => `${k} (${v.label})`).join(", ")}.`,
      annotations: { readOnlyHint: true },
      inputSchema: {
        list_id: z.string().optional().describe("Only this list"),
        format: z.enum(["text", "json"]).optional().describe("\"text\" (default) or \"json\", used by the Open Brain Catalog GUI."),
      },
    },
    async ({ list_id, format }) => {
      let q = supabase.from("lists").select("id, name, kind, created_at, updated_at").is("archived_at", null).order("updated_at", { ascending: false });
      if (list_id) { if (!isId(list_id)) return listErr("read the lists", "that is not a list id"); q = q.eq("id", list_id); }
      const { data: lists, error } = await q;
      if (error) return listErr("read the lists", error.message);
      const ids = (lists || []).map((l: ListRow) => l.id);
      let items: ListItemRow[] = [];
      if (ids.length) {
        const r = await supabase.from("list_items").select("id, list_id, text, done, position").in("list_id", ids).order("position").order("created_at");
        if (r.error) return listErr("read the lists", r.error.message);
        items = r.data || [];
      }
      const full = (lists || []).map((l: ListRow) => ({ ...l, items: items.filter((i) => i.list_id === l.id) }));
      return listOk(format === "json" ? full : listsAsText(full));
    }
  );

  server.registerTool(
    "save_list",
    {
      title: "Save List",
      description: "Make a new named list, or rename one / change its kind when an id is given. Only for lists Stewart asked for.",
      annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false },
      inputSchema: {
        id: z.string().optional().describe("The list to change; leave out to make a new one"),
        name: z.string().describe("The list's name"),
        kind: z.enum(Object.keys(LIST_KINDS) as [string, ...string[]]).optional().describe("How its items behave; default checklist"),
      },
    },
    async ({ id, name, kind }) => {
      const checked = checkList(name, kind);
      if ("problem" in checked) return listErr("save the list", checked.problem);
      if (id) {
        if (!isId(id)) return listErr("save the list", "that is not a list id");
        const { data, error } = await supabase.from("lists").update({ ...checked.row, updated_at: new Date().toISOString() }).eq("id", id).select("id, name, kind, created_at, updated_at").single();
        return error ? listErr("save the list", error.message) : listOk(data);
      }
      const { data, error } = await supabase.from("lists").insert(checked.row).select("id, name, kind, created_at, updated_at").single();
      return error ? listErr("make the list", error.message) : listOk(data);
    }
  );

  server.registerTool(
    "archive_list",
    {
      title: "Archive List",
      description: "Take a list away from the Lists tab. It is archived, not deleted, so it can be brought back. Only when Stewart asks.",
      annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false },
      inputSchema: { id: z.string().describe("The list's id") },
    },
    async ({ id }) => {
      if (!isId(id)) return listErr("archive the list", "that is not a list id");
      const { error } = await supabase.from("lists").update({ archived_at: new Date().toISOString() }).eq("id", id);
      return error ? listErr("archive the list", error.message) : listOk("Archived.");
    }
  );

  server.registerTool(
    "add_list_item",
    {
      title: "Add List Item",
      description: "Add an item to the end of one of Stewart's lists.",
      annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false },
      inputSchema: { list_id: z.string().describe("The list's id"), text: z.string().describe("The item, one line") },
    },
    async ({ list_id, text }) => {
      if (!isId(list_id)) return listErr("add the item", "that is not a list id");
      const t = checkItemText(text);
      if ("problem" in t) return listErr("add the item", t.problem);
      const last = await supabase.from("list_items").select("position").eq("list_id", list_id).order("position", { ascending: false }).limit(1);
      if (last.error) return listErr("add the item", last.error.message);
      const position = ((last.data && last.data[0] && last.data[0].position) || 0) + 1;
      const { data, error } = await supabase.from("list_items").insert({ list_id, text: t.text, position }).select("id, list_id, text, done, position").single();
      if (error) return listErr("add the item", error.message);
      await touchList(list_id);
      return listOk(data);
    }
  );

  // Move tags and headings (7 Dec 2026). Shelves for browsing only: no note's
  // tags change. The rules are in tagplaces.ts.
  const tagPlaceText = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
  server.registerTool(
    "move_tag",
    {
      title: "Move a Tag",
      description: "Put a tag under a heading, under another tag, or back at the top of its heading. Its sub-tags move with it. Changes only how the catalog groups tags, never a note's tags.",
      annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false, idempotentHint: true },
      inputSchema: {
        topic: z.string().describe("The tag to move"),
        heading: z.string().optional().describe("Heading to move it to (top level of that heading). A new name makes a new heading."),
        parent_topic: z.string().nullable().optional().describe("Tag to put it under (it joins that tag's heading); null or \"\" to promote it to the top of its heading"),
      },
    },
    async ({ topic, heading, parent_topic }) => {
      const { data, error } = await supabase.from("topic_headings").select("topic, heading, source, parent_topic");
      if (error) return { ...tagPlaceText("Could not read the headings: " + error.message), isError: true };
      const plan = planTagMove((data || []) as TagRow[], { topic, heading, parent_topic });
      if ("error" in plan) return { ...tagPlaceText(plan.error), isError: true };
      const now = new Date().toISOString();
      const { error: werr } = await supabase.from("topic_headings")
        .upsert(plan.write.map((r) => ({ topic: r.topic, heading: r.heading, source: "stewart", parent_topic: r.parent_topic, updated_at: now })), { onConflict: "topic" });
      if (werr) return { ...tagPlaceText("Could not move the tag: " + werr.message), isError: true };
      const head = plan.write[0];
      return tagPlaceText(`Moved “${head.topic}” to ${head.parent_topic ? `under “${head.parent_topic}” in ` : ""}“${head.heading}”` + (plan.write.length > 1 ? ` (with ${plan.write.length - 1} sub-tag${plan.write.length === 2 ? "" : "s"})` : "") + ".");
    },
  );
  // Hidden tags (9 Dec 2026): hide or show tags' notes in the catalog's list,
  // the same on every device. Display only.
  server.registerTool(
    "set_hidden_tags",
    {
      title: "Hide or Show Tags",
      description: "Hide tags' notes from the catalog's note list, or show them again. The list is shared by every device. Display only: search, Ask and every other tool still see those notes.",
      annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false, idempotentHint: true },
      inputSchema: {
        hide: z.array(z.string()).optional().describe("Tags to hide"),
        show: z.array(z.string()).optional().describe("Tags to show again"),
        show_all: z.boolean().optional().describe("Show every hidden tag again"),
      },
    },
    async ({ hide, show, show_all }) => {
      const norm = (xs?: string[]) => [...new Set((xs || []).map((x) => String(x).trim().toLowerCase()).filter((x) => x && x.length <= 120))];
      const h = norm(hide), sh = norm(show);
      if (show_all) {
        const { error } = await supabase.from("hidden_tags").delete().neq("topic", "");
        if (error) return { ...tagPlaceText("Could not show the tags: " + error.message), isError: true };
      } else if (sh.length) {
        const { error } = await supabase.from("hidden_tags").delete().in("topic", sh);
        if (error) return { ...tagPlaceText("Could not show the tags: " + error.message), isError: true };
      }
      if (h.length) {
        const { error } = await supabase.from("hidden_tags").upsert(h.map((topic) => ({ topic })), { onConflict: "topic", ignoreDuplicates: true });
        if (error) return { ...tagPlaceText("Could not hide the tags: " + error.message), isError: true };
      }
      const { data, error } = await supabase.from("hidden_tags").select("topic").order("topic");
      if (error) return { ...tagPlaceText("Saved, but could not read the list back: " + error.message), isError: true };
      const list = ((data || []) as { topic: string }[]).map((r) => r.topic);
      return tagPlaceText(list.length ? `Hidden (${list.length}): ${list.join(", ")}` : "No tags are hidden.");
    },
  );

  server.registerTool(
    "change_heading",
    {
      title: "Change a Heading",
      description: "Rename a tag heading, hang it under another heading (or at the top), or set it Personal or Work. Its tags and sub-headings go with it.",
      annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false, idempotentHint: true },
      inputSchema: {
        heading: z.string().describe("The heading to change"),
        rename_to: z.string().optional(),
        parent: z.string().nullable().optional().describe("Heading to put it under; null or \"\" for the top level"),
        side: z.enum(["personal", "work"]).optional(),
      },
    },
    async ({ heading, rename_to, parent, side }) => {
      const [t, sd] = await Promise.all([
        supabase.from("topic_headings").select("topic, heading, source, parent_topic"),
        supabase.from("heading_sides").select("heading, side, parent"),
      ]);
      if (t.error || sd.error) return { ...tagPlaceText("Could not read the headings: " + (t.error || sd.error)!.message), isError: true };
      const plan = planHeadingChange((t.data || []) as TagRow[], (sd.data || []) as SideRow[], { heading, rename_to, parent, side });
      if ("error" in plan) return { ...tagPlaceText(plan.error), isError: true };
      const now = new Date().toISOString();
      // New name first, then the tags and sub-headings that point at it, then the old row.
      const w1 = plan.sides.length
        ? await supabase.from("heading_sides").upsert(plan.sides.map((r) => ({ ...r, updated_at: now })), { onConflict: "heading" })
        : { error: null };
      if (w1.error) return { ...tagPlaceText("Could not change the heading: " + w1.error.message), isError: true };
      if (plan.tags.length) {
        const w2 = await supabase.from("topic_headings").upsert(plan.tags.map((r) => ({ topic: r.topic, heading: r.heading, source: r.source || "stewart", parent_topic: r.parent_topic, updated_at: now })), { onConflict: "topic" });
        if (w2.error) return { ...tagPlaceText("Could not move its tags: " + w2.error.message), isError: true };
      }
      if (plan.removeSide) await supabase.from("heading_sides").delete().eq("heading", plan.removeSide);
      const h = plan.sides[0] || { heading: rename_to || heading, parent: null, side: "both sides" };
      return tagPlaceText(`“${h.heading}” is ${h.parent ? `under “${h.parent}”` : "a top-level heading"}, ${h.side}` + (plan.tags.length ? `, with its ${plan.tags.length} tag${plan.tags.length === 1 ? "" : "s"}` : "") + ".");
    },
  );

  // Rename or delete a tag (31 Dec 2026), for the catalog's Tags page. Each is
  // one database function, so a tag changes everywhere or nowhere.
  server.registerTool(
    "rename_tag",
    {
      title: "Rename a Tag",
      description: "Rename a tag on every note that has it, keeping its group, the tags under it and whether it is hidden. The old name folds into the new one from then on. Refused if the new name is already a tag, or the app depends on the old one.",
      annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: true, idempotentHint: false },
      inputSchema: { topic: z.string().describe("The tag as it is now"), rename_to: z.string().describe("Its new name") },
    },
    async ({ topic, rename_to }) => {
      const { data, error } = await supabase.rpc("rename_tag", { p_from: topic, p_to: rename_to });
      if (error) return { ...tagPlaceText(error.message), isError: true };
      return tagPlaceText(`Renamed to ${data.to}, on ${data.notes} note${data.notes === 1 ? "" : "s"}`);
    },
  );
  server.registerTool(
    "delete_tag",
    {
      title: "Delete a Tag",
      description: "Take a tag off every note and off its group. The notes stay; tags under it move up. Ask the user before calling this. Refused for tags the app depends on.",
      annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: true, idempotentHint: false },
      inputSchema: { topic: z.string().describe("The tag to delete") },
    },
    async ({ topic }) => {
      const { data, error } = await supabase.rpc("delete_tag", { p_tag: topic });
      if (error) return { ...tagPlaceText(error.message), isError: true };
      return tagPlaceText(`Tag deleted, off ${data.notes} note${data.notes === 1 ? "" : "s"}`);
    },
  );

  server.registerTool(
    "update_list_item",
    {
      title: "Update List Item",
      description: "Tick or untick an item, change its words, or move it up or down its list.",
      annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false },
      inputSchema: {
        id: z.string().describe("The item's id"),
        text: z.string().optional(),
        done: z.boolean().optional(),
        move: z.enum(["up", "down"]).optional().describe("Swap it with the item above or below"),
      },
    },
    async ({ id, text, done, move }) => {
      if (!isId(id)) return listErr("change the item", "that is not an item id");
      const cur = await supabase.from("list_items").select("id, list_id, position").eq("id", id).single();
      if (cur.error) return listErr("change the item", cur.error.message);
      const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (text !== undefined) { const t = checkItemText(text); if ("problem" in t) return listErr("change the item", t.problem); patch.text = t.text; }
      if (done !== undefined) patch.done = !!done;
      if (move) {
        const up = move === "up";
        const nb = await supabase.from("list_items").select("id, position").eq("list_id", cur.data.list_id)
          [up ? "lt" : "gt"]("position", cur.data.position).order("position", { ascending: !up }).limit(1);
        if (nb.error) return listErr("move the item", nb.error.message);
        const other = nb.data && nb.data[0];
        if (other) {
          const sw = await supabase.from("list_items").update({ position: cur.data.position }).eq("id", other.id);
          if (sw.error) return listErr("move the item", sw.error.message);
          patch.position = other.position;
        }
      }
      const { data, error } = await supabase.from("list_items").update(patch).eq("id", id).select("id, list_id, text, done, position").single();
      if (error) return listErr("change the item", error.message);
      await touchList(cur.data.list_id);
      return listOk(data);
    }
  );

  server.registerTool(
    "delete_list_item",
    {
      title: "Delete List Item",
      description: "Remove one item from a list, or every ticked item in a list (clear_ticked with the list's id). Only when Stewart asks.",
      annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: true },
      inputSchema: {
        id: z.string().optional().describe("The item's id"),
        clear_ticked: z.string().optional().describe("A list's id: remove all its ticked items"),
      },
    },
    async ({ id, clear_ticked }) => {
      if (clear_ticked) {
        if (!isId(clear_ticked)) return listErr("clear the ticked items", "that is not a list id");
        const { data, error } = await supabase.from("list_items").delete().eq("list_id", clear_ticked).eq("done", true).select("id");
        if (error) return listErr("clear the ticked items", error.message);
        await touchList(clear_ticked);
        return listOk(`Cleared ${(data || []).length} ticked item(s).`);
      }
      if (!isId(id)) return listErr("remove the item", "that is not an item id");
      const { data, error } = await supabase.from("list_items").delete().eq("id", id).select("list_id");
      if (error) return listErr("remove the item", error.message);
      if (data && data[0]) await touchList(data[0].list_id);
      return listOk("Removed.");
    }
  );

  server.registerTool(
    "send_telegram",
    {
      title: "Send Stewart a Telegram",
      description: `Send Stewart a short plain-text Telegram message from his Life Engine bot. It only ever goes to his own chat; you choose the words, not the recipient. For cloud sessions and scheduled tasks that need to reach his phone (a result, a failure, a decision waiting). Up to ${TELEGRAM_MAX} characters. Don't use it to chat; one message per run is usually right.`,
      annotations: { readOnlyHint: false, openWorldHint: true, destructiveHint: false },
      inputSchema: {
        text: z.string().describe("The message, plain text"),
      },
    },
    async ({ text }) => {
      const checked = checkTelegramText(text);
      if ("problem" in checked) {
        return { content: [{ type: "text" as const, text: `Not sent: ${checked.problem}` }], isError: true };
      }
      const sent = await sendTelegram(
        Deno.env.get("TELEGRAM_BOT_TOKEN") ?? "",
        Deno.env.get("TELEGRAM_CHAT_ID") ?? "7964238886",
        checked.text,
      );
      if ("problem" in sent) {
        return { content: [{ type: "text" as const, text: `Not sent: ${sent.problem}` }], isError: true };
      }
      return { content: [{ type: "text" as const, text: "Sent to Stewart on Telegram." }] };
    }
  );

  return server;
}

// --- Hono App with Auth + CORS ---

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-brain-key, accept, mcp-session-id, mcp-protocol-version, last-event-id",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS, DELETE",
};

// JSON-RPC error code for unauthorized requests.
// Per the JSON-RPC 2.0 spec, the range -32099 to -32000 is reserved for
// implementation-defined server errors. -32001 is the conventional
// "Unauthorized" code used by MCP clients/servers in the wild.
//
// Why a JSON-RPC envelope (HTTP 200) instead of a bare HTTP 401?
// Strict MCP hosts (Codex CLI, Claude Code) treat bare HTTP 4xx responses
// as transport-level failures and tear the connection down rather than
// surfacing the failure to the application layer. Wrapping the auth
// rejection in a JSON-RPC error keeps the connection alive and lets
// clients recover (e.g. prompt the user for a new key, refetch a stale
// cache) instead of dying.
const JSON_RPC_UNAUTHORIZED_CODE = -32001;
const UNAUTHORIZED_MESSAGE = "Unauthorized: missing or invalid authentication.";

/**
 * Read the request body as text without consuming the original request's
 * body stream for downstream handlers. Returns null on bodyless methods
 * or read failure.
 */
async function readBodyText(req: Request): Promise<string | null> {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "DELETE") {
    return null;
  }
  try {
    return await req.text();
  } catch {
    return null;
  }
}

/**
 * Best-effort extraction of the JSON-RPC `id` from a raw request body.
 * Returns null when the body is missing, not JSON, or not a JSON-RPC
 * shape with an id. Per the JSON-RPC 2.0 spec, id may be a string,
 * number, or null — we preserve any of those; anything else becomes null.
 */
function extractJsonRpcId(bodyText: string | null): string | number | null {
  if (!bodyText) return null;
  try {
    const parsed = JSON.parse(bodyText);
    if (parsed && typeof parsed === "object" && "id" in parsed) {
      const id = (parsed as { id: unknown }).id;
      if (typeof id === "string" || typeof id === "number" || id === null) {
        return id;
      }
    }
  } catch {
    // fall through — malformed body
  }
  return null;
}

/**
 * Build a JSON-RPC 2.0 error envelope response for auth failures.
 * Returns HTTP 200 — the JSON-RPC layer expresses the error so that
 * strict MCP clients keep the connection alive instead of treating
 * the failure as a transport-level fault.
 */
function unauthorizedResponse(id: string | number | null): Response {
  const body = {
    jsonrpc: "2.0",
    error: {
      code: JSON_RPC_UNAUTHORIZED_CODE,
      message: UNAUTHORIZED_MESSAGE,
    },
    id,
  };
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      ...corsHeaders,
    },
  });
}


// ---------- Ask Claude (7 Dec 2026) ----------
// POST /ask {question, scope: "page"|"brain"|"web", page: {view, title, text}, history, only?: {ids, label}}
// Claude searches the archive itself with read-only tools (ask.ts runAsk).
// Answers {answer, notes: [{n, id, title}], steps: [{tool, detail}], seen, web, model}.
const ASK_MODEL = Deno.env.get("ASK_MODEL") || ASK_MODEL_DEFAULT;
const ASK_COLUMNS = "id, content, metadata, created_at";

function clampInt(v: unknown, lo: number, hi: number, dflt: number) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
}
const isDate = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

// The three tools, for one question. With only (the catalog's filter, 8 Dec
// 2026) they see just those notes: searches over-fetch and keep the ones in
// the filter, lists ask for the filter's ids in batches, and open_note refuses
// a note outside it.
function askToolFor(only: Set<string> | null) {
  const inFilter = (id: string) => !only || only.has(id);
  return async function askTool(name: string, args: Record<string, unknown>, reg: NoteRegistry): Promise<{ text: string; detail: string }> {
    const where = only ? " in the filter" : "";
    if (name === "search_notes") {
      const query = String(args.query || "").trim().slice(0, 500);
      if (!query) return { text: "Give a query.", detail: "" };
      const limit = clampInt(args.limit, 1, 40, 12);
      const { data } = await matchThoughts({ query_embedding: await getEmbedding(query), match_threshold: 0.3, match_count: only ? 300 : limit + 10, filter: {} });
      const rows = ((data || []) as ThoughtMatch[]).filter((r) => inFilter(r.id));
      const top = rows.slice(0, limit + 10);
      const hidden = await shelvedIds(top.map((r) => r.id));
      const found = top.filter((r) => !hidden.has(r.id)) as unknown as NoteRow[];
      if (found.length < limit) {
        const have = new Set(found.map((r) => r.id));
        for (const hit of await keywordMatches(query, only ? 200 : limit - found.length)) {
          if (found.length >= limit) break;
          if (!have.has(hit.id) && inFilter(hit.id)) { found.push(hit as unknown as NoteRow); have.add(hit.id); }
        }
      }
      const list = found.slice(0, limit);
      return { text: formatNoteList(list, reg, `Search "${query}"${where}: ${list.length} notes`), detail: `Searched “${query}”${where} (${list.length})` };
    }
    if (name === "list_notes") {
      const limit = clampInt(args.limit, 1, ASK_LIMITS.listMax, 30);
      const bits: string[] = [];
      const build = () => {
        let q = supabase.from("thoughts").select(ASK_COLUMNS).eq("shelved", false).order("created_at", { ascending: false }).limit(limit);
        if (typeof args.topic === "string" && args.topic.trim()) q = q.contains("metadata", { topics: [args.topic.trim()] });
        if (typeof args.person === "string" && args.person.trim()) q = q.contains("metadata", { people: [args.person.trim()] });
        if (typeof args.type === "string" && args.type) q = q.contains("metadata", { type: args.type });
        if (isDate(args.since)) q = q.gte("created_at", args.since + "T00:00:00Z");
        if (isDate(args.until)) q = q.lte("created_at", args.until + "T23:59:59Z");
        return q;
      };
      if (typeof args.topic === "string" && args.topic.trim()) bits.push("#" + args.topic.trim());
      if (typeof args.person === "string" && args.person.trim()) bits.push(args.person.trim());
      if (typeof args.type === "string" && args.type) bits.push(args.type);
      if (isDate(args.since)) bits.push("from " + args.since);
      if (isDate(args.until)) bits.push("to " + args.until);
      let rows: NoteRow[];
      if (only) {
        // 200 ids a request keeps the URL well under the gateway's limit.
        const ids = [...only], batches: string[][] = [];
        for (let i = 0; i < ids.length; i += 200) batches.push(ids.slice(i, i + 200));
        const results = await Promise.all(batches.map((b) => build().in("id", b)));
        const bad = results.find((r) => r.error);
        if (bad) return { text: "List error: " + bad.error!.message, detail: "" };
        rows = results.flatMap((r) => (r.data || []) as NoteRow[])
          .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || ""))).slice(0, limit);
      } else {
        const { data, error } = await build();
        if (error) return { text: "List error: " + error.message, detail: "" };
        rows = (data || []) as NoteRow[];
      }
      const what = (bits.join(", ") || "recent notes") + where;
      return { text: formatNoteList(rows, reg, `Listed ${what}: ${rows.length} notes${rows.length === limit ? " (limit reached; there may be more)" : ""}`), detail: `Listed ${what} (${rows.length})` };
    }
    if (name === "open_note") {
      const id = reg.idFor(String(args.note || ""));
      if (!id) return { text: "No such note number or id.", detail: "" };
      if (!inFilter(id)) return { text: "That note is outside the notes he has filtered to, so it can't be opened in this question.", detail: "" };
      const { data, error } = await supabase.from("thoughts").select(ASK_COLUMNS).eq("id", id).single();
      if (error || !data) return { text: "Could not open that note.", detail: "" };
      const row = data as NoteRow;
      return { text: formatNote(row, reg), detail: `Opened “${thoughtTitle(row.content || "", row.created_at, row.metadata)}”` };
    }
    return { text: "Unknown tool.", detail: "" };
  };
}

async function askClaude(c: Context) {
  let body: unknown = null;
  try { body = await c.req.json(); } catch (_) { /* checked below */ }
  const req = checkAsk(body);
  if (typeof req === "string") return c.json({ error: req }, 400, corsHeaders);
  try {
    const callModel = async (b: Record<string, unknown>) => {
      const r = await fetch(`${OPENROUTER_BASE}/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${OPENROUTER_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify(b),
      });
      if (!r.ok) {
        const msg = await r.text().catch(() => "");
        throw new Error(`The model did not answer (${r.status}). ${msg.slice(0, 200)}`);
      }
      const d = await r.json();
      return { message: (d?.choices?.[0]?.message || {}) as ModelMessage, model: d?.model };
    };
    const out = await runAsk(req, ASK_MODEL, callModel, askToolFor(req.only ? new Set(req.only.ids) : null));
    if (req.only) (out as Record<string, unknown>).only = req.only.ids.length;
    return c.json(out, 200, corsHeaders);
  } catch (err) {
    return c.json({ error: (err as Error).message }, 502, corsHeaders);
  }
}

const app = new Hono();

// CORS preflight — required for browser/Electron-based clients (Claude Desktop, claude.ai)
app.options("*", (c) => {
  return c.text("ok", 200, corsHeaders);
});

app.all("*", async (c) => {
  // Accept access key via header OR URL query parameter
  const provided = c.req.header("x-brain-key") || new URL(c.req.url).searchParams.get("key");
  if (!provided || provided !== MCP_ACCESS_KEY) {
    // Return a JSON-RPC 2.0 error envelope (HTTP 200) instead of a bare
    // HTTP 401 so strict MCP hosts treat this as an application-level
    // error rather than a transport fault and keep the connection alive.
    // Best-effort echo of the inbound request id keeps the response
    // correlated; malformed/missing bodies fall back to id: null.
    const bodyText = await readBodyText(c.req.raw);
    const id = extractJsonRpcId(bodyText);
    return unauthorizedResponse(id);
  }

  if (c.req.method === "POST" && new URL(c.req.url).pathname.endsWith("/ask")) {
    return askClaude(c);
  }
  if (c.req.method === "POST" && new URL(c.req.url).pathname.endsWith("/read-photo")) {
    return readPhoto(c);
  }
  if (c.req.method === "POST" && new URL(c.req.url).pathname.endsWith("/identify-book")) {
    return identifyBook(c);
  }
  if (c.req.method === "POST" && new URL(c.req.url).pathname.endsWith("/photos/upload")) {
    return uploadPhoto(c);
  }
  if (c.req.method === "POST" && new URL(c.req.url).pathname.endsWith("/photos/sign")) {
    return signPhotos(c);
  }
  if (c.req.method === "POST" && new URL(c.req.url).pathname.endsWith("/audio/upload")) {
    return uploadAudio(c);
  }
  if (c.req.method === "POST" && new URL(c.req.url).pathname.endsWith("/audio/sign")) {
    return signAudio(c);
  }
  if (c.req.method === "POST" && new URL(c.req.url).pathname.endsWith("/audio/transcribe")) {
    return transcribeAudio(c);
  }

  // Fix: Claude Desktop connectors don't send the Accept header that
  // StreamableHTTPTransport requires. Build a patched request if missing.
  // See: https://github.com/NateBJones-Projects/OB1/issues/33
  if (!c.req.header("accept")?.includes("text/event-stream")) {
    const headers = new Headers(c.req.raw.headers);
    headers.set("Accept", "application/json, text/event-stream");
    const patched = new Request(c.req.raw.url, {
      method: c.req.raw.method,
      headers,
      body: c.req.raw.body,
      // @ts-ignore -- duplex required for streaming body in Deno
      duplex: "half",
    });
    Object.defineProperty(c.req, "raw", { value: patched, writable: true });
  }

  const server = buildServer();
  const transport = new StreamableHTTPTransport();
  await server.connect(transport);
  const response = await transport.handleRequest(c);
  if (!response) return c.json({ error: "No response from MCP transport" }, 500, corsHeaders);
  response.headers.delete("mcp-session-id");
  for (const [k, v] of Object.entries(corsHeaders)) response.headers.set(k, v);
  return response;
});

Deno.serve(app.fetch);
