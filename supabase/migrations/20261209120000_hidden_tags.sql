-- Hidden tags, kept in the archive (9 Dec 2026). The catalog lets Stewart hide
-- a tag's notes from the list until he shows them again. Until now that choice
-- lived in each browser's localStorage, so the Mac and the phone each hid
-- different tags. He asked for them to match: the list now lives here and
-- every device reads it with topic_vocabulary and writes it with
-- set_hidden_tags. Display only: nothing on the server filters by it.
--
-- One row per hidden tag, stored lower-cased (the catalog compares tags
-- lower-cased). Re-runnable.

create table if not exists public.hidden_tags (
  topic text primary key check (topic = lower(btrim(topic)) and length(topic) between 1 and 120),
  hidden_at timestamptz not null default now()
);

-- Only the server (service role) reads or writes it, like every other table.
alter table public.hidden_tags enable row level security;
revoke all on public.hidden_tags from anon, authenticated;
