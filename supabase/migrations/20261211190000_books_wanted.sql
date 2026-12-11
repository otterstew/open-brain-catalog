-- Want to read (11 Dec 2026). Stewart: "it would be great to add a want to
-- read list to books too instead of having it tagged under standard notes".
--
-- A book he has not read is a line on a list, not a note: a note exists
-- because something was read or written, and a reading list of thirty-odd
-- titles as thirty-odd notes would fill the Notes list with empty promises
-- (the archive tried that once with every article it saw mentioned, and it
-- was reversed). When he finishes one, log_book makes the real book note,
-- starting from his reason for wanting it, and the line here is marked done
-- with the note's id, so the list remembers where it went.
--
-- The list started as the note "Books I want to read" (20 Sep 2026); its
-- lines were copied in, sections kept, on 11 Dec 2026.
--
-- Only the server (service role) reads or writes it. Re-runnable.

create table if not exists public.books_wanted (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(btrim(title)) between 1 and 300),
  author text check (author is null or length(author) <= 300),
  year int check (year is null or year between 1 and 2100),
  why text check (why is null or length(why) <= 4000),
  -- The heading it sits under ("Buddhist practice and insight"); null = added since.
  section text check (section is null or length(section) <= 120),
  -- A photo path in the note-photos bucket, like a note's ![Cover](photo:…).
  cover text check (cover is null or cover ~ '^\d{4}/\d{2}/[0-9a-f-]{36}\.(jpg|webp|png)$'),
  isbn text check (isbn is null or isbn ~ '^97[89]\d{10}$'),
  position int not null default 0,
  added date not null default (now() at time zone 'Europe/London')::date,
  -- want = on the list; read = finished (note_id is the book note it became);
  -- dropped = taken off without reading. Lines are never deleted, so the
  -- list can say where a book went.
  status text not null default 'want' check (status in ('want', 'read', 'dropped')),
  done_at date,
  note_id uuid references public.thoughts(id) on delete set null
);

create index if not exists books_wanted_open on public.books_wanted (status, section, position);

alter table public.books_wanted enable row level security;
revoke all on public.books_wanted from anon, authenticated;
