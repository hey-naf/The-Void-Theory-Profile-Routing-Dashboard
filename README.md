# Claude Dashboard — Handoff README

Last updated: 2026-12-12
Project folder: `C:\Users\Naf\Desktop\Claude Dashboard`

This file is the working memory for the project. Read it before changing the UI,
the state model, the story scanner, or the local server.

---

## 1. What this is

A local-only production board for a YouTube/story workflow. It has two pages:

- `index.html` — the **Profile Routing** board. Manage Chrome/Gmail profiles,
  assign them to groups, track video parts, and mark work idle / working / done.
- `dashboard.html` — the **Dashboard**. Read-only analytics plus the Story
  Pipeline tracker for the 27 story folders on `G:`.

The app is plain HTML/CSS/JavaScript. No build step, no framework, no npm.
`server.py` is a small Python standard-library server that serves the files,
persists state, scans the story folders, and stores manual story-stage overrides.

The design is deliberately editorial: paper/ink surfaces, mono labels, strong
rules, restrained accent colours. Do not turn it into a generic admin template.

### Screenshots

All screenshots below use synthetic demo data. Profile names, Gmail addresses,
group titles, story titles, and stages are placeholders; no real account or
production story title is shown.

**Profile Routing board** — group rails, slot states, and row actions:

![Profile Routing board with demo accounts](docs/screenshots/01-board-home.png)

**Video title suggestions** — typing `cosmic` shows numbered story suggestions;
use the arrow keys and Enter to pick one:

![Video title suggestions with demo stories](docs/screenshots/02-video-title-suggestions.png)

**Story Pipeline** — Completed on the left, Work in progress on the right,
with 12-stage badges and manual Auto/stage dropdowns:

![Story Pipeline with demo stories](docs/screenshots/03-story-pipeline.png)

**Bulk selection** — Select reveals checkboxes, select-all, and the stage chooser:

![Bulk story selection with demo stories](docs/screenshots/04-bulk-selection.png)

---

## 2. Quick start

Double-click `START.bat`.

It starts `server.py` with Python and opens the board in the default browser.
The server picks a free port in the `8765–8775` range.

The console now prints:

```text
Local: http://127.0.0.1:8765/
LAN:   http://192.168.x.x:8765/
```

Open the LAN address on a phone connected to the same Wi-Fi. Windows Firewall
may ask for permission; allow Python on **Private networks**.

**Do not open `index.html` directly from disk for normal use.** `file://` blocks
the JSON fetches used by the Lottie rail animations, the story API, and the
Dashboard state. Use the server.

The server binds to `0.0.0.0`, so LAN access is enabled. There is **no
authentication**. Anyone on the same network can view and change the board. Both
pages display a warning banner when loaded from a non-localhost hostname.

---

## 3. File map

| Path | Purpose |
|---|---|
| `index.html` | Profile Routing board markup. |
| `app.js` | Board logic: profiles, groups, slots, statuses, undo, import/export, drawers, Lottie rails. |
| `styles.css` | Shared shell + board styles, theme variables, drawer/toast styles. |
| `dashboard.html` | Dashboard markup, action buttons, drawers, LAN warning slot. |
| `dashboard.js` | Dashboard charts, Story Pipeline, drag selection, auto-refresh, actions, drawers. |
| `dashboard.css` | Dashboard-only layout, story rows, badges, meters, responsive rules. |
| `server.py` | Local HTTP server, state API, story scanner, override API. |
| `dashboard-state.json` | Live board state. Written by the server. Do not hand-edit while running. |
| `dashboard-state.backup.json` | Older manual backup; not automatically restored. |
| `story-overrides.json` | Manual story-stage overrides, keyed by story number. |
| `logs/launches.jsonl` | Append-only launch time + LAN IP log (ignored by Git). |
| `lotties/manifest.json` | Lists available idle/working Lottie files. |
| `lotties/idle/*.json` | Looping animations used by idle groups. |
| `lotties/working/*.json` | Looping animations used by working groups. |
| `vendor/lottie.min.js` | Vendored lottie-web 5.12.2. No CDN dependency. |
| `favicon.svg` | Themed tab icon. |
| `docs/screenshots/*.png` | Synthetic feature screenshots embedded in this README. |
| `START.bat` | Windows launcher for `server.py`. |
| `HY4 dashboard continue prompt.txt` | Historical handoff prompt; not loaded by the app. |

---

## 4. Data flow

### Board state

`dashboard-state.json` is the source of truth when the server is running.
The browser also mirrors the state to localStorage under:

```text
profile-routing-board.v1
```

The server validates only the top-level shape on save:

```json
{
  "version": 1,
  "profiles": [],
  "rows": [],
  "logs": [],
  "history": [],
  "parts7": true,
  "g5names": {}
}
```

`parts7` and `g5names` are legacy/board extras. The Dashboard keeps the raw
object for save/export so those fields are not lost. Its display model only
normalizes `profiles`, `rows`, `logs`, and `history`.

### Board shape

- `profiles[]`: `{ id, name, email, note, chromeProfile }` — `chromeProfile` is the
  Chrome directory such as `Default` or `Profile 16`.
- `rows[]`: `{ id, label, title, partCount, category, notes, accent, collapsed, completed, anim, slots[] }`
- `slots[]`: `{ id, profileId, part, status }`
- `status`: `idle` | `working` | `done`
- `logs[]`: `{ id, ts, type, text }`
- `history[]`: `{ id, ts, group, title, parts }`

A profile can appear in only one slot. The normalizer deduplicates profile IDs
and prevents a profile being claimed twice.

### Why the state is kept in a file

It makes the board usable offline, survives browser cache clears, and lets both
pages read the same data. The browser copy is a fallback, not the primary store.

---

## 5. Board page — `index.html`

### Main interactions

- **Add group** creates a row with a configurable number of parts.
- Row spacing is compact so all five groups fit at 1920×1080 at 100% scale.
- The **C / E** button at the top right switches between **Compact** view and
  **Expanded** view. Compact is the roomy no-scroll layout. Expanded restores
  the original spacing, where group 5 is partly below the fold. The choice is
  stored in the browser.
- Each slot holds one Chrome profile; `Idle`, `Working`, `Done` set the slot state.
- **Batch Idle / Working** sets every assigned slot in that group. **Working**
  stays lit whenever at least one assigned slot is `working`, even if other
  parts are `done`.
- Part numbers can be adjusted with the `+` / `−` controls.
- Group completion is explicit and moves the group into the completed section.
- **Profiles** opens the master pool drawer.
- **Log** opens the activity drawer with search, type filter, clear, and notes.
- **Save now / Export / Import** operate on the full state.
- **Undo** uses serialized state snapshots; `Ctrl/Cmd+Z` also works outside inputs.
- **Search / Filter** filter visible groups.
- Two **launch** buttons appear only on the first five groups. The arrow opens
  only assigned profiles marked `working` with a part/chapter number; the
  grid-and-arrow opens every assigned profile regardless of status or part.
  Neither passes a URL, so Chrome uses each profile’s own startup behaviour.
- Slots marked `done` show a green circular SVG tick beside the part chip.
- The **X** button left of the part stepper clears the video title. It clears
  immediately when the group is idle, but asks for confirmation when the group
  is working. After clearing, an **Undo / Dismiss** popup stays for five
  seconds.
- **Theme** toggles `html.dark` and stores `profile-board-theme`.

### Video title suggestions

The board fetches `/api/stories` on load and offers suggestions inside each
**Video title** input:

- Suggestion source: stages `01` through `07` only. Exported, thumbnail,
  uploaded, and non-story entries are excluded.
- Typing `cosmic` or `19` shows matching numbered titles.
- **↓ / ↑** move through the list, **Enter** picks, **Esc** closes it.
- Picking inserts the full visible value, e.g.
  `19. Cosmic Web; The Hidden Skeleton of the Universe`.
- The pick is logged as a normal row-title change and saved with board state.
  It never writes a story-stage override.
- In `file://` mode the API is unavailable, so suggestions stay empty and the
  input remains a normal text field.

### Quota reset chip

Each group has a compact quota chip immediately left of **Idle / Working**.

- Click the chip to open a custom iOS-style wheel picker with Hour, Minute and
  AM/PM columns. Rows are painted from scroll position on `requestAnimationFrame`
  with a curved 3D drum transform, and the selected time is shown in a large
  readout below the wheels.
  One mouse wheel notch moves exactly one visible value in the hour and minute
  columns, skipping the blank end row. Wheels also support drag gestures.
  Circular looping is currently disabled: `01–12` and `00, 10, 20, 30, 40, 50`
  are single non-wrapping sequences with one blank row after `12` and `50`.
  Only a time is entered; the app stores the next occurrence internally.
- A time later than the PC clock means today; an earlier time means tomorrow.
  For example, `3:30 AM` set at `10:20 PM` is treated as tomorrow.
- Before the reset: `RESET 3:30 AM`. After it: `USAGE BACK · --:--` with a
  dashed border, ready for the next reset time.
- The chip rechecks the PC clock every 5 seconds and again whenever the tab is
  focused, so it changes at the correct minute without a page reload. The
  stored time is per group and follows normal state save/export.
- When a saved reset time is reached, the Activity log gets one
  `Quota reset reached … usage is back` entry for that group.

### Rail animations

Each group rail contains a 36px Lottie animation under the GROUP label.

- A group is **working** if it is not completed and at least one assigned slot is
  `working`.
- Working groups draw from `lotties/working`; all others draw from `lotties/idle`.
- The per-row `anim` index is stored in state, so a group keeps its pick.
- The dice button beside Idle/Working rerolls that group’s animation.
- The header sparkle button toggles all animations and stores
  `profile-board-anim` (`on` / `off`).
- Animation JSON is fetched once and cached in memory. Instances are destroyed
  on every board render.
- To add an animation: drop the JSON in the correct folder and add its filename
  to `lotties/manifest.json`. No code change is needed.

`man-in-the-park.json` was removed at Naf’s request; the idle set has 6 files,
the working set has 7.

---

## 6. Dashboard page — `dashboard.html`

### Top section: Story Pipeline

A two-pane card:

- **Completed** — only stage `12` Uploaded to YouTube, descending by number
  (`13` down to `01`).
- **Work in progress** — every story in stages `01` through `11`, ascending by
  number (`14` down to `27`).

The header shows the completed count, in-progress count, and average
progression. Each row shows the story number, title, numbered stage badge,
12-segment meter, stage percentage, and an Auto/stage dropdown. At stage 08 the
badge carries a `rendered/total` ratio: unique `Part N` numbers in part MP4
filenames over unique `Part N` numbers in part `.md` files.

On Auto, the 12 meter boxes are an evidence map, not a simple fill-up-to badge:
each box is filled only when that stage has a positive signal. Blank means no
evidence was found for that stage. Hover any box for a tooltip naming the stage
and explaining why it is filled or blank; blank boxes with later evidence say
that the step may have been skipped or done outside the tracked signals. Draft
thumbnails fill box 10; finalized root thumbnails fill box 11. The Auto badge
follows the detected stage, while the meter stays an evidence map so earlier
gaps remain visible. Auto has a floor of 07 when the matching home group is
Working. Stage 07 is filled from the home-page Working state or inferred from
rendered/exported output. Stage 12 is manual only. Manual overrides keep the
fill-through behaviour up to the chosen stage.

### Board-driven stage 07

Stage `07 Video’s Generating` has no direct folder-file signal. It is driven by
the home page Working state, and its evidence box is also filled when rendered
chunks or an exported video prove generation happened. A thumbnail alone does
not fill it. If a group is marked **Working** and its **Video title** matches a
story title, that story is shown at stage 07 while on Auto. An idle group with
the same title does not trigger the Auto stage. Matching ignores case, accents,
and punctuation, and a leading story number such as `17.`. Manual overrides and
later folder stages still win; board matching only lifts a story that would
otherwise be below stage 07. When the group is set back to Idle or the title is
removed, Auto falls back to folder detection. The Dashboard polls the state file
every 10 seconds, so working/title changes on the home page appear automatically.

**Rescan** forces an immediate folder scan. The Dashboard also polls
`/api/stories` every 10 seconds and re-renders only when the signature changes
(number, title, folder, stage, or override).

### Multi-selection

Checkboxes are hidden by default.

- Each pane header has **Select**. It reveals checkboxes, select-all, and the
  bulk bar; the same button becomes **Done** and clears the selection.
- Drag-selection works in both **Completed** and **Work in progress**. A normal
  drag clears the previous selection; Ctrl/Cmd/Shift drag adds. Text selection
  is disabled in both panes.
- Bulk actions: choose a stage and **Apply to selected**, or choose **Auto** to
  clear manual overrides. **Clear** clears the selection.
- Bulk stage changes are parallel POSTs to `/api/story-stage`.
- The list scroll position is preserved across re-renders.
- The list scrollbar is transparent by default and appears while scrolling,
  then hides after 3 seconds.

### Other Dashboard sections

- Pipeline stages — a read-only horizontal ribbon of all 12 stages in their
  actual light/dark stage colours, placed above Current snapshot
- Current snapshot
- Status breakdown donut
- Group progress
- Activity — last 14 days
- Completed work table

### Dashboard header actions

- A status chip above the buttons shows `File saved HH:MM:SS AM/PM` after a
  successful file save, or `Browser saved …` when only localStorage is available.
- **Undo** — reverses Dashboard-side state changes (import, clear log). It is
  not the board’s undo stack.
- **Save now** — writes the raw state and adds a log entry.
- **Export** — downloads the raw state as JSON.
- **Import** — validates a JSON backup, confirms, replaces state, saves, and
  reloads stories.
- **Profiles** — read-only drawer; edit on the board.
- **Log** — activity drawer; can copy all entries or clear the log.

---

## 7. Story Pipeline rules

### Root

```text
G:\CONTENTS\4. The Void Theory (^.^)\
```

`STORY_ROOT` lives in `server.py`. If the folder moves, change that constant.

The scanner includes only folders matching `^(\d+)\.\s*(.+)$` with a number of
1 or more. It excludes `0. Images`, `BACKGROUND MUSIC`, `Plain-Script`,
`nn. TEMPLATE`, and any other non-numbered folder.

### Twelve stages

| # | Name | Meaning |
|---|---|---|
| 01 | Brainstorm Title | Folder/title exists; no script yet. |
| 02 | Script Written | A script `.md`/`.txt`/`.doc`/`.docx`/`.rtf` exists and is unaudited. |
| 03 | Audited Script | A script `.md`/`.docx` exists inside a `DEFAULT` subfolder, or its name contains `audit`/`audited`/`auted`. |
| 04 | Script Chunks | `Part N` / `Chunk N` markdown scripts exist. |
| 05 | Voiceover’s Generated | Part ZIP voiceover packages match the chunk set. |
| 06 | Lock File Generated | A `.md` or `.docx` with `lock` in its name exists in a `DEFAULT` folder. |
| 07 | Video’s Generating | Home-page Working state, or inferred from rendered/exported output. |
| 08 | Chunks Rendered | A video with "Part"/"Chunk" in its filename exists; badge shows rendered/total part numbers. |
| 09 | Video Exported | A non-part video whose filename matches the story title exists. |
| 10 | Draft thumbnails Generated | An image exists inside a `thumbnails` subfolder. |
| 11 | Thumbnails Finalized | An image exists directly in the story root. |
| 12 | Uploaded to YouTube | **Manual only** — never auto-detected. |

### Detection logic

The scanner looks at filenames and folder names, never file contents:

- Script files: `.md`, `.txt`, `.doc`, `.docx`, `.rtf`, excluding names matching
  instruction / style-lock / research / policy / template. Lock files are also
  excluded from ordinary script evidence.
- Script audit: a script whose name contains `Unaudited` is always **unaudited**
  (02), even inside a `DEFAULT` folder. Otherwise a script `.md` or `.docx`
  inside any folder whose name contains `DEFAULT` is **audited** (03), as is a
  root script whose name contains `audit`, `audited` or `auted` (for example
  `auted.md`). If both audited and unaudited copies exist, the explicitly
  unaudited name wins.
- Chunks: `Part N` / `Chunk N` numbers found in `.md` files anywhere under the
  story folder.
- Voiceovers: part `.zip` files with matching `Part N` numbers; the
  `claude-kurzgesagt-...` package is ignored. Audio files are counted, but do not
  advance the stage on their own.
- Lock files: a `.md` or `.docx` whose name contains `lock` (any case) inside any
  folder whose name contains `DEFAULT`, for example
  `17. DEFAULT\17. STYLE-LOCK.md`.
- Videos: a video containing "Part" or "Chunk" is rendered chunk footage (08).
  A video without either word must also match the story title to count as the
  exported video (09). Title matching normalizes case, accents and punctuation,
  then requires either the full title phrase or at least 80% of its words.
- Draft thumbnails: any image inside a folder named `thumbnails` means draft
  thumbnails exist (10). This does not mean finalized thumbnails.
- Finalized thumbnails: any image directly in the story root means thumbnails
  are finalized (11). Upload is not implied.
- Upload: stage 12 is manual only. No file pattern can select it automatically.
- Stage priority: root image → 11; `thumbnails/` image → 10; title-matching
  final video → 09; part/chunk video → 08; lock file → 06; matching part MD +
  ZIP numbers → 05; any part MD → 04; audited script MD/DOCX → 03; other script →
  02; otherwise → 01. Stage 07 has no direct file signal; stage 12 is manual.

Worked examples:

- Story 15 has `ExoPlanets - Part 1 & 2.mp4`, so it auto-detects as
  **08 Chunks Rendered**, not an exported video.
- Story 13 has a root thumbnail image, so it auto-detects as
  **11 Thumbnails Finalized**. Its manual override keeps it at 12 Uploaded.
- Story 17 has `17. DEFAULT\17. STYLE-LOCK.md`, so its lock evidence is stage
  **06 Lock File Generated**.
- Story 16 has its script `.docx` inside `Default/`, so its script evidence is
  **03 Audited Script**; matching part MD/ZIP files then lift it to 05.
- A root `auted.md` or `audited.md` also counts as **03 Audited Script**.
  `Unaudited.md` stays at **02 Script Written**.
- Story 23 has a `DEFAULT` copy named `... - Script - Unaudited.docx`, so it
  stays at **02 Script Written** despite the folder.

This is evidence-based, not authoritative. Manual overrides are the escape hatch.

### Folder naming

The current standard is:

```text
19. Story Title\
  19. DEFAULT\
  19. PARTS\
  19. Voiceovers\
```

The scanner also understands older forms such as `19--DEFAULT`,
`1--Default`, and `13. Script for Voiceovers`. It matches the words, not the
exact prefix. The 36 folders under 13–27 were normalized to `NN. NAME` on
2026-12-12; no further rename is required for detection.

### Titles and reordering

The leading number is the identity and sort key. Everything after the first
dot and space is the title.

```text
19. Cosmic Web; The Hidden Skeleton of the Universe
```

becomes title `Cosmic Web; The Hidden Skeleton of the Universe`. Rename it to:

```text
19. The Hidden Skeleton of the Universe: The Cosmic Web
```

and the Dashboard picks up the new title within about 10 seconds. Renumbering
folders reorders the Dashboard automatically.

**Important:** manual stage overrides are stored by number. If you renumber a
story, its override stays with that number, not with the title/content.

### Auto vs manual

- Auto-detection returns stage 11 when a root-level image is present, and stage
  10 when an image exists only inside a `thumbnails` folder.
- Auto-detection never returns stage 12. Uploaded to YouTube is manual only.
- A manual override always wins over detection, including forcing 12 before a
  thumbnail exists, or forcing a stage despite misleading filenames.
- Selecting **Auto** in a row clears that story’s override.
- Bulk **Auto** clears overrides for every selected story.
- `story-overrides.json` is separate from board state so story tracking can be
  reset independently.
- On 2026-12-12 the old 8-stage overrides were migrated to the 10-stage layout:
  old 6 → 7, old 7 → 8, old 8 → 10. The backup is
  `story-overrides.json.bak-8stage`.
- On 2026-12-14 the 10-stage overrides were migrated to 12 stages: old 6 → 7,
  old 7 → 8, old 8 → 9, old 9 → 11, old 10 → 12. The backup is
  `story-overrides.json.bak-12stage`.

---

## 8. Stage colours

The palette runs from pink/coral through teal, yellow, green and purple:

| Stage | Colour |
|---|---|
| 01 Brainstorm Title | `#D94FB8` pink |
| 02 Script Written | `#FF9EA4` soft coral |
| 03 Audited Script | `#FFA1C8` light pink |
| 04 Script Chunks | `#C87BA8` muted rose |
| 05 Voiceover’s Generated | `#E28B3A` orange |
| 06 Lock File Generated | `#0AC89F` teal |
| 07 Video’s Generating | `#D9A400` yellow |
| 08 Chunks Rendered | `#5A8F63` soft green |
| 09 Video Exported | `#2E7D5B` green |
| 10 Draft thumbnails Generated | `#5555B5` indigo |
| 11 Thumbnails Finalized | `#1B553C` dark green |
| 12 Uploaded to YouTube | `#123F2E` deepest green |

The three pink values came from the brain emoji Naf supplied. Each stage defines
`--stage-color`, `--stage-bg`, `--stage-line`, and `--stage-fg` on
`.story-row.stage-N` in `dashboard.css`. The badge uses the tinted background;
the row left edge and filled meter segments use `--stage-color`, so they stay in
sync. Dark-theme variants are defined separately.

To change the palette, edit those ten blocks, not individual badges.

---

## 9. Server and API

`server.py` uses `SimpleHTTPRequestHandler` + `ThreadingHTTPServer`, serving the
project folder. It is intentionally small and dependency-free.

### Endpoints

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/state` | Return `dashboard-state.json` (404 if absent). |
| `POST` | `/api/state` | Validate and atomically replace board state. |
| `GET` | `/api/stories` | Scan story folders and return stages/overrides. |
| `POST` | `/api/story-stage` | Set `{ id, stage }`; `stage: null` clears override. |
| `POST` | `/api/launch-group` | Launch profiles for `{ id, mode }` where mode is `working` or `all`; loopback only. |

### Behaviour

- State saves are atomic via `dashboard-state.json.tmp` then `os.replace`.
- POST bodies are capped at 5 MB.
- State saves require `profiles`, `rows`, and `logs` arrays.
- Story overrides are written atomically to `story-overrides.json`.
- `/api/launch-group` accepts requests only from loopback. `working` launches
  only slots with a part number marked `working`; `all` launches every assigned
  profile. Chrome profile directory names are validated and launched with no
  URL. Every request appends one JSON line to `logs/launches.jsonl` with only
  the local launch time and this PC's private IPv4 addresses.
- `Cache-Control: no-store` and `X-Content-Type-Options: nosniff` are sent.
- The server binds `0.0.0.0` and prints Local + LAN URLs.
- The LAN interface has no authentication. Use only on trusted networks.

---

## 10. Why these choices

- **Local server instead of a hosted app:** the story library lives on `G:`, and
  the board must work offline. A local server can scan it without uploading
  anything.
- **Two pages instead of one:** the board is for editing assignments; the
  Dashboard is for reading progress. Mixing them made the board noisy.
- **File-based state:** transparent, easy to back up, and readable by both pages.
- **Evidence-based story detection:** the folders have evolved over time, so
  exact-name rules would break. Word matching plus manual override is resilient.
- **"Part" blocks Video Exported:** a video with Part/Chunk in its name is
  rendered chunk footage (08), not the exported video (09). This fixes story 15.
- **Two thumbnail stages:** images in `thumbnails/` mean drafted thumbnails
  (10); images in the story root mean finalized thumbnails (11). Neither implies
  upload (12).
- **Lock file checkpoint:** a `.md`/`.docx` with `lock` inside a `DEFAULT` folder
  fills stage 06.
- **Stage 07 needs output or home state:** "Video’s Generating" is driven by the
  home-page Working state or inferred from rendered/exported output; a thumbnail
  alone does not fill it.
- **Number-based identity:** lets Naf reorder stories by renumbering folders
  without touching the Dashboard.
- **Two-pane Dashboard:** all stories for review, working stages for focus.
- **Pink-to-green palette:** stage 1 is the “brainstorm” brain-pink; the ramp
  moves toward dark green as work approaches completion.
- **Vendored Lottie:** no CDN, no network dependency, works on the LAN.
- **No framework:** the whole app is readable in a text editor and has no build
  step to break.

---

## 11. How to change safely

### Add or replace a Lottie

1. Put the JSON in `lotties/idle/` or `lotties/working/`.
2. Add the filename to the matching array in `lotties/manifest.json`.
3. Reload the board. No JavaScript change needed.

### Add or change a story stage

Update all of these together:

- `server.py` → `STAGE_NAMES`
- `dashboard.js` → `STAGES`
- `dashboard.css` → `.story-row.stage-N` variables
- `server.py` → `detect_stage()` if the stage has a new file signal

### Change story root

Edit `STORY_ROOT` in `server.py`, restart the server, then rescan.

### Change board state shape

Update `normalizeState()` in `app.js` and `normalize()` in `dashboard.js`.
Remember that Dashboard export/save uses the raw state, so do not drop fields
that the board still needs.

### Before risky changes

Export a JSON backup from the board or Dashboard. The board also keeps
`dashboard-state.backup.json`, but it is not automatically refreshed.

---

## 12. Known limitations / gotchas

- LAN access is unauthenticated. Do not use it on public Wi-Fi.
- Windows Firewall can block the LAN port even when the server is bound to
  `0.0.0.0`.
- `file://` mode loses Lottie animations, the story API, and Dashboard scanning.
- A root-level image is stage 11 Thumbnails Finalized, not Uploaded. Images in
  a folder whose name ends with `thumbnails` (including `17. Thumbnails`) are
  stage 10 Draft thumbnails. The Dashboard fills those boxes and the Auto badge
  follows the detected stage. Stage 12 always needs a manual choice.
- A non-part video only auto-marks stage 09 when at least 80% of the story title
  appears in its filename. Shorts or alternate cuts without the title do not count.
- A single part/chunk MP4 auto-marks stage 08, even if more parts are expected.
- Stage 07 has no direct folder-file signal; it can be set manually, from a
  matching home-page Working title, or inferred from rendered/exported output.
- Manual overrides follow the story number, not the title.
- The Dashboard polls every 10 seconds; it is not a websocket/live push.
- `dashboard-state.backup.json` is a stale manual backup, not a rolling backup.
- Story scanning reads filenames only, so large video files are not opened.

---

## 13. Verification checklist

After changing the board:

1. Start `START.bat`.
2. Board loads with groups and Lottie rails.
3. Toggle a group to Working; button uses the group accent; rail switches to a
   working animation.
4. Save now, export, import a backup, and undo.
5. Dashboard loads with charts and Story Pipeline.
6. Rescan stories; check counts and stages.
7. Select a story, set a manual stage, then set Auto; the override clears.
8. Drag-select several stories in Completed and in Work in progress; bulk Apply
   and bulk Auto work from either pane.
9. Rename a story folder title/number; wait 10 seconds and confirm auto-update.
10. Open the LAN URL on a phone; the warning banner appears.
11. Confirm the 12-stage examples: story 13/14/15 = 12 manual, story 16 = 08,
    story 17 = 05, story 18 = 05.
12. Type `cosmic` in a Video title box; pick story 19 with ↓ then Enter.
13. Confirm Dashboard panes read Completed 13 and Work in progress 14.
14. Confirm Completed is `13 → 01` and Work in progress is `14 → 27`.
15. Put a story title in a home group and mark that group Working; wait 10
    seconds; that story shows 07 on Auto.
16. Set that group back to Idle or remove the title; wait 10 seconds; the story
    returns to its folder-detected stage.
17. Confirm launch buttons appear only on the first five groups.
18. Click one launch button with those Chrome profiles closed; only profiles
    with a part number open, with no URL passed, and part-less profiles stay
    manual.
19. Add a root thumbnail to a story whose earlier stages are incomplete; box 11
    fills but Auto stays on the last confirmed stage.
20. Hover filled and blank meter boxes; each explains its stage and why it is
    filled or blank.
21. For a story with rendered chunks but no matching Working group, confirm box
    07 is filled. For a thumbnail-only story, confirm box 07 stays blank.
22. Add a `.md`/`.docx` containing `lock` inside a `DEFAULT` folder; box 06 fills.
    Add an image inside `thumbnails/`; box 10 fills without filling box 11.
23. Add a root `auted.md`; the story detects as 03. Rename it to
    `Unaudited.md`; it drops back to 02.
24. Confirm story 20 shows `08 Chunks Rendered · 1/5` in its badge when one part
    MP4 exists against five part MD numbers.
25. Mark one part `done` and another `working` in the same group; the **Working**
    button stays lit.
26. Click a quota chip, set a future time, and confirm `RESET …`. Set an expired
    time in state and confirm `USAGE BACK · --:--` after reload.
27. Confirm the picker has Hour / Minute / AM-PM wheels with a highlighted
    centre band; setting `3:30 PM` saves as `15:30`.
