<!-- Copy of the "Open Brain" design system artifact (https://claude.ai/artifact/3jXYEb5mpqXC7SVwC2UXaF), which is the source of truth. -->

# Open Brain

Open Brain is Stewart's second brain: notes, the journal, tasks and the day, written on the Mac and read on the phone. **Night tide** is its look: calm and dark-first, like reading by a lamp, with teal for doing and gold for tags.

Chosen 7 Dec 2026 (direction B of review 1), replacing Otter for this app. Inspired by Bear: tags down the left, a list of notes, then just the note.

## The look in six rules

1. **Dark first, day as well.** Night is the main theme: a deep blue-green ground (`bg`), never pure black. Day is the same idea in daylight: pale blue-grey ground, the same teal and gold, darker.
2. **Three columns on the Mac, one at a time on the phone.** Sidebar (`surface-side`), note list (`surface-list`), then the note (`bg`). Columns are told apart by fill, never by borders.
3. **Teal means do, gold means tag.** Teal marks the one primary action, the new-note button, the current place, links and focus. Gold is only ever a tag. No other colours except the three signals (`ok`, `warn`, `fail`), which stay small.
4. **Two voices.** Instrument Sans for the interface; Literata, a reading serif, for the note itself so long notes read like a book. JetBrains Mono for dates, counts and times.
5. **Just the note.** Markdown stays plain text, with its marks (`#`, `##`, `-`, `>`) shown faded in `mark`, Bear-style. Tools sit top-right in ink-3 until needed.
6. **Four front doors.** Notes, Today, Search, More. Everything else is a tag or lives under More.

## Structure: four places

| Place | What's in it | Mac | Phone |
|---|---|---|---|
| Notes | Every note. Journal, Lists, Meeting prep and Library are tags here, not screens. | Sidebar item + tag list | Tab 1, tag chips under search |
| Today | Calendar events and tasks together, with times | Sidebar item | Tab 2 |
| Search | Search by meaning across everything | Field at the top of the sidebar, ⌘K | Tab 3 |
| More | Stays, Money, the archive's shape, settings, refresh, lock | Bottom of the sidebar | Tab 4 |

A new note is one button: top of the note list on the Mac (`ob-new`), bottom-right above the tab bar on the phone (`ob-fab`).

**Ask Claude** is available everywhere without being a fifth place: ⌘J or "Ask Claude" under the four places on the Mac, a small round button above the new-note button on the phone. It can look at this page, your notes, or the web (see AskPanel).

## Colour

| Token | Night | Day | Use |
|---|---|---|---|
| `bg` | #0f171b | #f5f7f7 | Page and the note |
| `surface-side` | #0a1114 | #e9eeee | Sidebar, tab bar, chips |
| `surface-list` | #0d1418 | #f0f3f3 | The note list |
| `surface-selected` | #18262c | #dce5e4 | Current item, open row, hover |
| `ink` | #e2ebeb | #13202a | Main text (12.8:1+) |
| `ink-2` | #a9b8ba | #46545c | Snippets, secondary (6:1+) |
| `ink-3` | #8fa0a3 | #56646c | Dates, counts, placeholders (4.7:1+) |
| `teal` / `teal-text` | #4fc1b8 / #5ccbc2 | #0e6b6a | Actions / teal words (4.9:1+) |
| `gold` on `gold-tint` | #e2b85c on #2b2412 | #7a5612 on #f3e7cc | Tags (5.4:1+) |

Every text colour passes 4.5:1 on every surface in both themes. `mark` and `hairline` are decoration only.

## Type

- **Interface** (`--font-ui`, Instrument Sans): screen title 26, column title 16, row title 14.5, body 14, snippet 13, tab label 11.5.
- **Reading** (`--font-read`, Literata): note title 27, headings 19, body 17 on 28 line height, quotes italic.
- **Figures** (`--font-mono`, JetBrains Mono): meta 12, times 13.

All three are Google Fonts. Load them with:

```html
<link href="https://fonts.googleapis.com/css2?family=Instrument+Sans:wght@400;500;600;700&family=Literata:ital,opsz,wght@0,7..72,400;0,7..72,600;0,7..72,700;1,7..72,400&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet">
```

## Icons

Phosphor, **regular** weight (`ph ph-…`), 18px beside words, 22px in the tab bar, 24px alone. ink-2 or ink-3 by default; teal only for the current item. Never emoji.

```html
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@phosphor-icons/web@2.1.1/src/regular/style.css">
```

## Space and shape

Spacing in 4px steps (`space-1` 4 … `space-12` 48). Phone gutter 16px; note side padding 48px on the Mac. Radii: tags 6, rows, fields and buttons 8, panels and sheets 12, the phone's new-note button 16. No pills, no shadows, no borders round cards.

## Components

Classes start `ob-` and live in `components/bundle.css`. Build from them before writing new CSS; new CSS uses tokens, never raw hex or px.

| Need | Class |
|---|---|
| Buttons | `ob-btn` (+ `--primary`, `--quiet`, `--danger`), `ob-iconbtn`, `ob-new`, `ob-fab` |
| Search | `ob-search` (+ `--on-bg`) |
| Form field | `ob-field` (+ `--error`) |
| Tag | `ob-tag`, `ob-tagtext` |
| Filters (phone) | `ob-chips` > `ob-chip[aria-pressed]` |
| Sidebar | `ob-side` > `ob-nav[aria-current]`, `ob-group`, `ob-count` |
| Note list | `ob-list` > `ob-list__bar` + `ob-row` |
| The note | `ob-note`, `ob-md`, `ob-tags`, `mark` |
| Tasks | `ob-task` (`is-due`, `is-done`) |
| Phone navigation | `ob-tabbar` |
| Messages | `ob-notice` (`--ok/--warn/--fail`), `ob-toast` |
| Empty and loading | `ob-empty`, `ob-skel` |
| Confirm | `ob-dialog` (Mac), `ob-sheet` (phone) |
| Ask Claude | `ob-ask` (panel), `ob-ask__scope`, `ob-ask__q`, `ob-ask__a`, `ob-ask__cite`, `ob-askfab` (phone button) |

Not included, because Open Brain doesn't use them: data tables, toggles, radio groups. Add them here first if a screen needs one.

## Layout

- Phone first: 16px gutter, 44px tap targets, no sideways scroll, the new-note button in thumb reach.
- Under 760px: one column at a time (list, then the note), the tab bar replaces the sidebar.
- From 760px: sidebar + list; from 1100px: sidebar + list + note.
- Left-aligned throughout. The note column is never wider than 680px.

## Words

British English, sentence case everywhere, plain verbs. Buttons name the verb and the thing ("Save note", "Delete note"). Dates day-first: `7 Dec` in lists, `7 Dec 2026` on a note, stored `YYYY-MM-DD`. Empty states say what will appear and how to make it appear. No exclamation marks, no whimsy.

## Never

- Otter's pieces (greige, iA Writer, Cormorant, heather); this app has left Otter.
- Photo or video backgrounds.
- Pure black, or blue-black with neon; purple gradients; glass blur.
- A border round every card, blurred shadows, coloured stripes down a card's edge, pills.
- Spaced capitals or mono eyebrows over sections.
- Cream with terracotta; Fraunces, Inter, IBM Plex, Bricolage, DM Sans and the other generic Claude faces.
- More than four front doors; a separate screen for something that could be a tag.

## Before calling a screen done

- [ ] Night, Day and 390px wide screenshots taken and looked at.
- [ ] Every text pair 4.5:1 (3:1 at 24px+), icons and focus rings 3:1, in both themes.
- [ ] One primary (teal) action per view; gold used only for tags.
- [ ] Fonts actually loaded (Instrument Sans, Literata, JetBrains Mono).
- [ ] Every colour and size from a token.
- [ ] No sideways scroll on the phone; tap targets 44px.


## The family thread (shared by every app, agreed 9 Dec 2026)

Each of Stewart's apps has its own colours, faces and one big idea; these rules are the same in all of them, so moving between apps feels familiar:

1. One face for words and tabular figures for numbers; one accent for the one primary action, the current place and focus; ok, warn and fail as the only other colours.
2. Flat panels on a tinted ground: no borders round cards, no shadows on panels, hairlines only between rows. Light and dark both designed, every text pair 4.5:1.
3. Phone first: 16px gutter, 44px taps, no sideways scroll; bottom tabs (four or five), the add button bottom-right above them, one primary action per view.
4. Token names are the same everywhere, values are each app's own: `--bg`, `--surface`, `--surface-2`, `--ink`, `--ink-2`, `--ink-3`, `--accent`, `--on-accent`, `--ok`, `--warn`, `--fail`, `--font-words`, `--font-figures`, `--font-display`. Apps written before this keep their names until they are next restyled.
5. Phosphor icon shapes in every app, at the app's own weight (inline SVG where the app must work offline).
6. Dates: `7 Dec` in lists, `7 Dec 2026` in full, day first; stored `YYYY-MM-DD`.
7. A small "Notes" mark top-left in every app other than Open Brain, going back to openbrain.thewishingstream.com.
8. Home-screen icons on one grid: a rounded square in the app's ground colour with one glyph in its accent.
9. Words: British English, sentence case, plain verbs, no exclamation marks; empty states say what will appear and how.
10. Never: cream with terracotta, the generic Claude faces, pills, spaced capitals, coloured stripes down a card, or another app's accent.

Hues in use, so no two apps share one: Notes teal (with gold tags), AI Desk cyan, Money bottle green, Health rose, Trips marine blue. Planned: Drive mode amber, the study apps violet, the Wishing Stream owner page from the public site's palette.

## The note list on the phone (v1.2, 18 Dec 2026)

- The screen's name is the title (Notes, Journal, Tasks, Lists) in Instrument Sans 28/700, in ink; search and New note are 44px icons top-right. No New note bar under the title.
- One grouped list on paper, 12px corners, thin `stone-2` lines inset 16px between rows (fill still separates the list from the ground; no border round it).
- Each row: title 17/600, a first line of the note in ink-2 (one line, Markdown marks dropped), then date · kind · first tag on one line, left-aligned, 13px in the interface face (tag in gold). Dates in the list are `17 Dec`, with the year only when it isn't this one.
- Mono stays for figures and times, not for meta lines or the list's count and controls.

## Decisions

- 7 Dec 2026: Stewart chose a new language for Open Brain over refining Otter. Pain points: too many screens and options, notes hard to find, colours dull, the phone clumsy.
- 7 Dec 2026: reference app Bear. Of three directions (A Bear paper: near-white with crimson; B Night tide; C Sage: grey-green), he chose **B**.
- Echoes the teal and gold he liked for AI Desk's night look, without its starfield: Open Brain stays plain.
- Structure cut to four places; Journal, Lists, Meeting prep and Library become tags.
- 7 Dec 2026: Stewart asked for a way to talk to an agent or model, Claude first, from inside the app, able to refer to the page he's on, the rest of the app, or further afield. Built as the Ask Claude panel with three scopes. Reached through OpenRouter so other models can follow.

- 18 Dec 2026: Stewart found commercial apps (Strava, Garmin Connect, GitHub, Claude) cleaner. Review "Tighter Health and Notes" (https://claude.ai/artifact/Be35jqozrtGiu1iQGP2FnF) proposed eight structural rules; **he chose "both, as shown"**, including the title "Notes" in place of the Sea Glass wordmark on the list.

## Changelog

- v1.0 — 7 Dec 2026 — created from review 1, direction B.
- v1.1 — 7 Dec 2026 — added the Ask Claude panel (AskPanel).
- v1.1.1 — 9 Dec 2026 — added the shared family thread (agreed for every app). The design system artifact needs the same section.
- v1.2 — 18 Dec 2026 — tighter note list on the phone: screen name as title, compose icon, grouped rows with inset lines, a first line under each title, one-line meta in the interface face, day-first list dates. The design system artifact needs the same section.
