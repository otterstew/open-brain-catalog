-- Shelves and tags for Books (31 Dec 2026). Stewart, of Goodreads:
-- "i like the new tags, shelves option in good reads for my books app".
--
-- A book is either a finished book (a note) or a line in books_wanted, so a
-- place on a shelf names one or the other. When a wanted
-- book is finished its line gets the note's id, and the server follows that,
-- so nothing has to be moved.
--
-- Taking a shelf away only marks it, so it can be put back with its books.
--
-- Only the server (service role) reads or writes these. Adds two tables and
-- one column; changes nothing already there. Re-runnable.

create table if not exists public.book_shelves (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 60),
  position int not null default 0,
  removed_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists book_shelves_name on public.book_shelves (lower(btrim(name))) where removed_at is null;

create table if not exists public.book_shelf_books (
  id uuid primary key default gen_random_uuid(),
  shelf_id uuid not null references public.book_shelves(id) on delete cascade,
  note_id uuid references public.thoughts(id) on delete cascade,
  wanted_id uuid references public.books_wanted(id) on delete cascade,
  added_at timestamptz not null default now(),
  check (num_nonnulls(note_id, wanted_id) = 1)
);
create unique index if not exists book_shelf_books_note on public.book_shelf_books (shelf_id, note_id) where note_id is not null;
create unique index if not exists book_shelf_books_wanted on public.book_shelf_books (shelf_id, wanted_id) where wanted_id is not null;
create index if not exists book_shelf_books_by_note on public.book_shelf_books (note_id);
create index if not exists book_shelf_books_by_wanted on public.book_shelf_books (wanted_id);

-- A book he hasn't finished has no note to hold tags. log_book moves them to
-- the note when he finishes it.
alter table public.books_wanted add column if not exists tags text[] not null default '{}';

alter table public.book_shelves enable row level security;
alter table public.book_shelf_books enable row level security;
revoke all on public.book_shelves, public.book_shelf_books from anon, authenticated;
