-- Renaming or deleting a tag also changes books not yet finished (31 Dec 2026).
--
-- Their tags sit in books_wanted.tags, since they have no note. rename_tag and
-- delete_tag both work through retag_notes, so this replaces that one function
-- (from 20261231190000_rename_delete_tag) and adds the last statement. The
-- number returned is still notes only.
--
-- Needs 20261231180000_book_shelves and 20261231190000_rename_delete_tag.

create or replace function public.retag_notes(p_from text, p_to text, p_reason text)
returns integer language plpgsql set search_path to '' as $$
declare n integer;
begin
  perform set_config('open_brain.housekeeping', 'on', true);
  with hit as (
    select t.id from public.thoughts t
    where jsonb_typeof(t.metadata->'topics') = 'array'
      and exists (select 1 from jsonb_array_elements_text(t.metadata->'topics') x where lower(btrim(x)) = lower(p_from))
  ), logged as (
    insert into public.tag_change_log (thought_id, tag, change, reason)
    select id, p_from, 'removed', p_reason from hit
    union all select id, p_to, 'added', p_reason from hit where p_to is not null
  ), done as (
    update public.thoughts t
    set metadata = jsonb_set(t.metadata, '{topics}', coalesce((
      select jsonb_agg(d.tag order by d.pos) from (
        select distinct on (lower(btrim(s.tag))) s.tag, s.pos from (
          select case when lower(btrim(e.x)) = lower(p_from) then p_to else e.x end as tag, e.pos
          from jsonb_array_elements_text(t.metadata->'topics') with ordinality e(x, pos)) s
        where s.tag is not null order by lower(btrim(s.tag)), s.pos) d), '[]'::jsonb))
    where t.id in (select id from hit)
    returning 1
  ) select count(*) into n from done;

  update public.books_wanted w
  set tags = coalesce((
    select array_agg(d.tag order by d.pos) from (
      select distinct on (lower(btrim(s.tag))) s.tag, s.pos from (
        select case when lower(btrim(e.x)) = lower(p_from) then p_to else e.x end as tag, e.pos
        from unnest(w.tags) with ordinality e(x, pos)) s
      where s.tag is not null order by lower(btrim(s.tag)), s.pos) d), '{}')
  where exists (select 1 from unnest(w.tags) x where lower(btrim(x)) = lower(p_from));
  return n;
end;
$$;
