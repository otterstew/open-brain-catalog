-- Reading now (11 Dec 2026, evening). Stewart: "I'd like a reading now
-- section, so I can just have something very similar where I've just taken a
-- picture of whatever it is I'm reading now", and "a read again bit, because
-- you do revisit books".
--
-- A book he is reading is a books_wanted line with status 'reading' and the
-- day he started. It is still not a note: log_book makes (or adds a read to)
-- the book note when he finishes, and marks the line read. A reread is a
-- reading line whose note_id is the book note already there.
--
-- Rereads themselves live on the note (metadata reads: a day, a year, or
-- "before"), so nothing else changes in the database. Re-runnable.

alter table public.books_wanted add column if not exists started date;

alter table public.books_wanted drop constraint if exists books_wanted_status_check;
alter table public.books_wanted add constraint books_wanted_status_check
  check (status in ('want', 'reading', 'read', 'dropped'));
