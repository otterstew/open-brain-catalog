// Moving tags and headings from the catalog (7 Dec 2026).
//
// Where a tag sits lives in public.topic_headings (topic → heading, and
// optionally parent_topic: the tag it sits under); a heading's side and the
// heading it hangs under live in public.heading_sides. Neither changes what any
// note is tagged with: these are shelves for browsing.
//
// The functions here only PLAN the change: given the current rows and what
// Stewart asked for, they return the rows to write, or a reason it can't be
// done. index.ts writes them. Kept pure so the rules can be tested.

export type TagRow = { topic: string; heading: string; source?: string; parent_topic: string | null };
export type SideRow = { heading: string; side: "personal" | "work"; parent: string | null };

export type TagMove = { topic: string; heading?: string; parent_topic?: string | null };
export type HeadingChange = { heading: string; rename_to?: string; parent?: string | null; side?: "personal" | "work" };

const clean = (s: unknown) => (typeof s === "string" ? s.replace(/\s+/g, " ").trim() : "");
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

// Move a tag to a heading, under another tag, or back to the top of its heading.
//   {topic, heading}                 → top level of that heading
//   {topic, parent_topic: "MTTC"}    → under MTTC, in MTTC's heading
//   {topic, parent_topic: null}      → promoted to the top of its heading
// Its own sub-tags move with it. A tag can't sit under itself or under one of
// its own sub-tags.
export function planTagMove(rows: TagRow[], req: TagMove): { write: TagRow[] } | { error: string } {
  const topic = clean(req.topic);
  if (!topic) return { error: "Name the tag to move." };
  const byTopic = new Map(rows.map((r) => [r.topic.toLowerCase(), r]));
  const current = byTopic.get(topic.toLowerCase());
  const name = current ? current.topic : topic;

  let heading = clean(req.heading);
  let parent: string | null = current ? current.parent_topic : null;

  if (req.parent_topic !== undefined) {
    const p = clean(req.parent_topic);
    if (!p) parent = null;
    else {
      if (same(p, name)) return { error: "A tag can't sit under itself." };
      const pr = byTopic.get(p.toLowerCase());
      if (!pr) return { error: `“${p}” has no heading yet: give it one first.` };
      // No loops: walk up from the new parent; meeting the tag means it would sit under its own sub-tag.
      let up: TagRow | undefined = pr, guard = 0;
      while (up && up.parent_topic && guard++ < 50) {
        if (same(up.parent_topic, name)) return { error: `“${pr.topic}” is under “${name}” already, so “${name}” can't go under it.` };
        up = byTopic.get(up.parent_topic.toLowerCase());
      }
      parent = pr.topic;
      heading = pr.heading;   // a sub-tag always shares its parent's heading
    }
  } else if (heading) {
    parent = null;            // moving to a heading puts it at that heading's top level
  }
  if (!heading) heading = current ? current.heading : "";
  if (!heading) return { error: "Choose a heading for this tag." };

  const write: TagRow[] = [{ topic: name, heading, source: "stewart", parent_topic: parent }];
  // Sub-tags (and theirs) follow to the new heading, keeping their parents.
  const queue = [name];
  const seen = new Set([name.toLowerCase()]);
  while (queue.length) {
    const p = queue.shift()!;
    for (const r of rows) {
      if (r.parent_topic && same(r.parent_topic, p) && !seen.has(r.topic.toLowerCase())) {
        seen.add(r.topic.toLowerCase());
        if (!same(r.heading, heading)) write.push({ ...r, heading, source: "stewart" });
        queue.push(r.topic);
      }
    }
  }
  return { write };
}

// Rename a heading, hang it under another heading (or at the top), or set its
// side. A heading under another takes that heading's side. Renaming carries
// every tag and sub-heading with it.
export function planHeadingChange(tags: TagRow[], sides: SideRow[], req: HeadingChange):
  { tags: TagRow[]; sides: SideRow[]; removeSide?: string } | { error: string } {
  const heading = clean(req.heading);
  if (!heading) return { error: "Name the heading." };
  const bySide = new Map(sides.map((s) => [s.heading.toLowerCase(), s]));
  const known = bySide.get(heading.toLowerCase()) || null;
  const usedByTags = tags.some((t) => same(t.heading, heading));
  if (!known && !usedByTags) return { error: `There is no heading “${heading}”.` };
  const name = known ? known.heading : tags.find((t) => same(t.heading, heading))!.heading;

  const rename = clean(req.rename_to);
  if (req.rename_to !== undefined && !rename) return { error: "Give the heading a name." };
  const newName = rename || name;
  if (rename && !same(rename, name) && (bySide.has(rename.toLowerCase()) || tags.some((t) => same(t.heading, rename)))) {
    return { error: `“${rename}” is already a heading. Move its tags instead, or pick another name.` };
  }

  let parent: string | null = known ? known.parent : null;
  let side: "personal" | "work" = known ? known.side : "personal";
  if (req.parent !== undefined) {
    const p = clean(req.parent);
    if (!p) parent = null;
    else {
      if (same(p, name)) return { error: "A heading can't sit under itself." };
      const pr = bySide.get(p.toLowerCase());
      if (!pr) return { error: `There is no heading “${p}” to put it under.` };
      let up: SideRow | undefined = pr, guard = 0;
      while (up && up.parent && guard++ < 50) {
        if (same(up.parent, name)) return { error: `“${pr.heading}” is under “${name}” already.` };
        up = bySide.get(up.parent.toLowerCase());
      }
      parent = pr.heading;
      side = pr.side;
    }
  }
  if (req.side === "personal" || req.side === "work") {
    if (parent && req.parent === undefined && bySide.get(parent.toLowerCase())?.side !== req.side) {
      return { error: `“${name}” sits under “${parent}”, which is ${bySide.get(parent.toLowerCase())?.side}. Move it to the top first.` };
    }
    side = req.side;
  }

  // A heading with no side row shows on both sides; keep it that way unless a
  // side or a parent heading was asked for.
  const needsSide = !!known || req.side !== undefined || !!parent;
  const outSides: SideRow[] = needsSide ? [{ heading: newName, side, parent }] : [];
  // Sub-headings follow a rename and a change of side.
  for (const s of sides) {
    if (s.parent && same(s.parent, name)) outSides.push({ ...s, parent: newName, side });
  }
  const outTags = same(newName, name) ? [] : tags.filter((t) => same(t.heading, name)).map((t) => ({ ...t, heading: newName }));
  return { tags: outTags, sides: outSides, ...(same(newName, name) || !known ? {} : { removeSide: name }) };
}
