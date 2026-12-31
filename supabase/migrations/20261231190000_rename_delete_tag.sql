-- Rename or delete a tag from the catalog's Tags page (31 Dec 2026).
--
-- One function each, so a tag changes everywhere or nowhere: on the notes, on
-- its shelf (topic_headings, and the tags under it), in the vocabulary, the
-- hidden list, the personal rules and the aliases. Every note changed is in
-- tag_change_log ('renamed to …' / 'tag deleted …'), which is the way back.
-- Housekeeping is on, so a note's updated_at is not stamped.
--
-- Some tags are how the apps find their notes; those are refused. Nothing here
-- merges two tags: renaming to a tag that exists is refused too.

create or replace function public.tag_is_built_in(p_tag text)
returns boolean language sql stable set search_path to '' as $$
  select lower(btrim(p_tag)) = any (array['journal','book','want to read','meeting prep','meeting notes','pinned','work','meditation',
           'author','teacher','changelog','work order','ai dashboard','ai model scores','task'])
      or exists (select 1 from public.shelved_topics s where lower(s.topic) = lower(btrim(p_tag)));
$$;

-- Swap a tag on every note (p_to null takes it off). The order of a note's
-- tags is kept, and a note never ends up with the same tag twice.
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
  return n;
end;
$$;

create or replace function public.rename_tag(p_from text, p_to text)
returns jsonb language plpgsql set search_path to '' as $$
declare v_from text := btrim(regexp_replace(coalesce(p_from, ''), '\s+', ' ', 'g'));
        v_to   text := btrim(regexp_replace(coalesce(p_to, ''), '\s+', ' ', 'g'));
        v_same boolean; n integer;
begin
  if v_from = '' or v_to = '' then raise exception 'Give the tag a name.'; end if;
  if length(v_to) > 60 or v_to like '%,%' then raise exception 'A tag is under 60 letters, with no comma.'; end if;
  v_same := lower(v_from) = lower(v_to);          -- only the capitals change
  if not v_same and public.tag_is_built_in(v_from) then raise exception '“%” is used by the app itself, so it can''t be renamed.', v_from; end if;
  if not v_same and public.tag_is_built_in(v_to) then raise exception '“%” is a name the app uses. Choose another.', v_to; end if;
  if not v_same and (exists (select 1 from public.topic_headings h where lower(h.topic) = lower(v_to))
      or exists (select 1 from public.thoughts t, jsonb_array_elements_text(case when jsonb_typeof(t.metadata->'topics') = 'array' then t.metadata->'topics' else '[]' end) x where lower(btrim(x)) = lower(v_to)))
  then raise exception 'There is already a tag called %.', v_to; end if;

  n := public.retag_notes(v_from, v_to, 'renamed to ' || v_to || ' on the Tags page');
  update public.topic_headings set topic = v_to, source = 'stewart', updated_at = now() where lower(topic) = lower(v_from);
  update public.topic_headings set parent_topic = v_to, updated_at = now() where lower(parent_topic) = lower(v_from);
  if not v_same then
    delete from public.topic_vocabulary where lower(topic) = lower(v_to);
    delete from public.hidden_tags where topic = lower(v_to);
    delete from public.personal_rules where match = 'exact' and lower(pattern) = lower(v_to);
  end if;
  update public.topic_vocabulary set topic = v_to where lower(topic) = lower(v_from);
  update public.hidden_tags set topic = lower(v_to) where topic = lower(v_from);
  update public.personal_rules set pattern = v_to where match = 'exact' and lower(pattern) = lower(v_from);

  -- The old name folds into the new one if anything is filed under it later.
  if v_same then
    update public.topic_aliases set canonical = v_to where lower(canonical) = lower(v_from);
  else
    delete from public.topic_aliases where lower(alias) in (lower(v_to), lower(v_from));
    update public.topic_aliases set canonical = v_to where lower(canonical) = lower(v_from);
    insert into public.topic_aliases (alias, canonical, note) values (v_from, v_to, 'renamed on the Tags page');
  end if;
  return jsonb_build_object('from', v_from, 'to', v_to, 'notes', n);
end;
$$;

create or replace function public.delete_tag(p_tag text)
returns jsonb language plpgsql set search_path to '' as $$
declare v_tag text := btrim(regexp_replace(coalesce(p_tag, ''), '\s+', ' ', 'g')); v_up text; n integer; k integer;
begin
  if v_tag = '' then raise exception 'Name the tag to delete.'; end if;
  if public.tag_is_built_in(v_tag) then raise exception '“%” is used by the app itself, so it can''t be deleted.', v_tag; end if;
  n := public.retag_notes(v_tag, null, 'tag deleted on the Tags page');
  -- Tags under it move up to where it sat.
  select parent_topic into v_up from public.topic_headings where lower(topic) = lower(v_tag);
  update public.topic_headings set parent_topic = v_up, updated_at = now() where lower(parent_topic) = lower(v_tag);
  delete from public.topic_headings where lower(topic) = lower(v_tag);
  get diagnostics k = row_count;
  if n = 0 and k = 0 then raise exception 'There is no tag called %.', v_tag; end if;
  delete from public.topic_vocabulary where lower(topic) = lower(v_tag);
  delete from public.hidden_tags where topic = lower(v_tag);
  delete from public.personal_rules where match = 'exact' and lower(pattern) = lower(v_tag);
  delete from public.topic_aliases where lower(canonical) = lower(v_tag);
  return jsonb_build_object('tag', v_tag, 'notes', n);
end;
$$;

revoke all on function public.tag_is_built_in(text), public.retag_notes(text, text, text), public.rename_tag(text, text), public.delete_tag(text) from public, anon, authenticated;
grant execute on function public.tag_is_built_in(text), public.retag_notes(text, text, text), public.rename_tag(text, text), public.delete_tag(text) to service_role;
