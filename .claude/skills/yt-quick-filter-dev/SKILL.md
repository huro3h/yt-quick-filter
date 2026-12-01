---
name: yt-quick-filter-dev
description: Architecture and implementation notes for the YT Quick Filter Chrome extension (channel/title blocking with popup toggles). Use when extending, debugging, or adding features to this extension.
---

# YT Quick Filter — development notes

A Manifest V3 Chrome extension that blocks YouTube channels (by ID) and video
titles (by keyword/regex), with per-entry ON/OFF toggles manageable from the
popup, plus a management screen (options page) for adding/removing filters.

It is a lighter, popup-first alternative to existing YouTube
filtering extensions that manage everything through a single options page
text editor. The scope is deliberately narrow: **channel ID + title
keyword filtering only** — no video ID / comment / advanced JS blocking.

## File layout

```
manifest.json                 MV3 manifest
assets/icons/{16,48,128}.png     Toolbar icon, gray — shown when the global switch is off
assets/icons/{16,48,128}-on.png  Same glyph recolored red — shown when the global switch is on
src/lib/filterStore.js        Shared data model + storage + resolvers (plain script, attaches to window/self.FilterStore)
src/lib/exportFile.js         Export target: remembers the picked folder handle + file name (IndexedDB) and overwrites the file (window.ExportFile, options page only)
src/scripts/background.js     Sets default storage on install; handles keyboard shortcut commands.
src/scripts/content.js        Runs on youtube.com: DOM filtering + "block channel" button
src/scripts/content.css       Styles for the injected block button + toast
src/popup/                    Popup UI: master ON/OFF + per-filter toggle list + search
src/options/                  Options page: add/remove filters, backup import/export
```

`filterStore.js` is loaded as a plain (non-module) script in all four
contexts (content script, popup, options, background service worker), so
`FilterStore.*` is available as a global everywhere. Content script load
order in the manifest matters: `filterStore.js` must precede `content.js`.
The background service worker is classic (no `"type": "module"` in the
manifest), so it pulls it in with `importScripts('../lib/filterStore.js')`
instead of a `<script>` tag.

## Keyboard shortcuts

Three `commands` are declared in `manifest.json` (`01_toggle-global`,
`02_toggle-title-filters`, `03_toggle-channel-filters`), all with **no
`suggested_key`** — deliberately left unassigned so installing the extension
doesn't silently claim a key combo the user may already use elsewhere. Users
bind their own at `chrome://extensions/shortcuts`. `background.js` listens
via `chrome.commands.onCommand` and flips the same storage fields the popup's
switches do (`enabled` / `categoryEnabled[kind]`), so the popup (open or not)
picks up the change through the existing `chrome.storage.onChanged` listener.

The `01_`/`02_`/`03_` prefixes on the command names are load-bearing, not
cosmetic: `chrome://extensions/shortcuts` lists an extension's commands
sorted by the command's internal name (the manifest key), not by its
`description` text or manifest order. Without the prefix the list comes out
as channel/global/title (alphabetical on `toggle-channel-filters` <
`toggle-global` < `toggle-title-filters`), which doesn't match the intended
global→title→channel reading order. If a fourth command is ever added, give
it a `04_` prefix (or renumber) to land where intended.

### Badge feedback

Pressing a shortcut changes storage silently (no popup, no notification), so
the toolbar badge doubles as the only visible confirmation. The action API
only supports one badge per icon, so both category states are packed into a
2-letter badge text (`background.js`, `badgeTextFor`): `T`/`C` when that
category is actually filtering, `-` when it isn't — "actually filtering"
means the global switch AND that category's switch are both on, not just
the category switch alone, so the badge reflects real behavior rather than
a config value that might be moot. `refreshActionUi()` (`background.js`)
handles both the badge and the toolbar icon color together, and runs on
install, browser startup, and every `chrome.storage.onChanged` for the data
key, so both stay correct whether the state changed via a shortcut, the
popup, or the options page.

The icon color reflects only the global switch (`data.enabled`), not the
per-category state — `chrome.action.setIcon` swaps between the two static
PNG sets above rather than drawing anything at runtime. The red variant is
made by taking each gray PNG's alpha channel and re-filling the
RGB with the popup's `--accent` red (`#e62117`), so the antialiased edges
match exactly; regenerate it the same way if the base icon glyph ever
changes.

`chrome.action.setIcon({ path: 'assets/icons/16.png' })` (a plain
manifest-relative string) intermittently throws `Failed to set icon '...':
Failed to fetch` when called from this service worker — resolve the path
with `chrome.runtime.getURL(...)` first (see `iconSet()`) and it works
reliably. This affects *both* icon states: the default stored `enabled` is
`true`, so the "on" icon is what a fresh install tries to set first, which
can make it look like only the red `-on` files are broken.

## Storage schema

Single `chrome.storage.local` key `ytQuickFilterData`:

```js
{
  enabled: true,           // global kill switch
  categoryEnabled: {        // per-kind bulk ON/OFF, independent of each filter's own `enabled`
    channelId: true,
    title: true,
  },
  filters: [
    {
      id: "abc123",         // generated, not the channel id
      kind: "channelId",    // "channelId" | "title"
      value: "UCxxxxxxxxxxxxxxxxxxxxxx",  // canonical UC id (channelId) or keyword/regex text (title)
      enabled: true,
      createdAt: 1234567890,
      handle: "@somechannel",  // channelId only, optional — see "Handle matching" below
      name: "Some Channel",    // channelId only, optional — display label only, not used for matching
    },
  ],
  whitelist: [               // channels exempt from ALL filtering (see below)
    {
      id: "def456",          // generated
      value: "UCxxxxxxxxxxxxxxxxxxxxxx",  // canonical UC id
      enabled: true,
      createdAt: 1234567890,
      handle: "@somechannel",  // optional, resolved like a channelId filter's
      name: "Some Channel",    // optional, display label
    },
  ],
}
```

### Whitelist (exempt channels)

`whitelist` is a separate top-level array, **not** a filter `kind`: `filters`
hide cards, the whitelist protects them. An entry has the same
`value`/`handle`/`name` triple as a channelId filter (channel-only, no `kind`),
resolved through the same `resolveChannelMetaFrom*` machinery. It lives in its
own array deliberately so it isn't swept up by the channel category toggle or
the toolbar badge logic. CRUD: `FilterStore.addWhitelist` / `removeWhitelist` /
`setWhitelistEnabled` (mirror the filter equivalents; add de-dupes by lowercased
`value`). `compileMatchers` emits `whitelistIds` + `whitelistHandles` Sets
(only for `enabled` entries). They are built before the global-switch early
return, so they stay populated while the switch is off: the thumbnail block
button and the block toast's "moved from the whitelist" check both rely on
them regardless of the switch, while hiding itself never runs when it's off. `content.js` `isChannelWhitelisted(href)` mirrors
`isChannelBlocked` (dual id/handle match) and is checked **first** in both
`evaluateVideoCard` and `evaluateChannelCard`: a whitelisted channel short-circuits
to "not hidden" before any title/channel filter runs, so whitelist always wins
over a conflicting block. A channel filter and a whitelist entry for the **same** channel are mutually
exclusive (last write wins), enforced in the store so every add path is
consistent: `addFilter(channelId, …)` evicts any whitelist entry with the same
lowercased `value`, and `addWhitelist(…)` evicts any channelId filter with the
same value (title adds never touch the whitelist). Callers detect the move by
checking their prior-state snapshot *before* the add and swap the toast
accordingly ("チャンネルのフィルターから削除してホワイトリストに登録しました" and
its inverse; the content-script block button uses the in-memory `matchers`
whitelist Sets for the same check). Managed only on the options page (a
full-width card below the title/channel columns) — not exposed in the popup or
as a per-card quick button (possible follow-ups). Old backups/imports without a `whitelist`
key are backfilled to `[]` by `getData`, and every read of `data.whitelist` is
`|| []`-guarded for the pre-backfill newValue that arrives via `storage.onChanged`.

Title filters support `/pattern/flags` regex syntax, else
fall back to a plain case-insensitive substring match (`FilterStore.buildTitleRegex`).
Case-insensitive is the default in **both** forms: the substring branch always
compiles with `i`, and an explicit `/…/` gets `i` appended if the user didn't
write it (letter case never matters; there is no opt-out).

A filter of kind `k` is only actually active when all three layers agree:
`data.enabled && data.categoryEnabled[k] && filter.enabled` (enforced in
`FilterStore.compileMatchers`, popup priority: global > per-kind bulk >
individual). `categoryEnabled` is a separate override, not a mass-write to
each filter's `enabled` — toggling a category off and back on restores
whatever individual on/off state each filter already had. The popup's
per-kind bulk switches live inline in the tab bar, to the left of each
`.tab-btn` label (`.tab-item` wrapping both in `popup.html`) — they're
siblings of the tab button, not nested inside it, since a `<button>` can't
validly contain another interactive control like a checkbox.

## Why channel filtering needs both an ID and a handle

YouTube's rendered channel links are inconsistent: a lot of surfaces (search
results, home feed, subscriptions) render `href="/@handle"` instead of
`href="/channel/UC..."`. The UC id essentially never appears in that DOM at
all — it only lives in YouTube's internal JSON data model, which a plain
content script can't reach (page-context JS state isn't visible from an
isolated-world content script without deeper reverse engineering, which is
intentionally avoided — see "Rejected approach" below).

So every channelId filter is matched two ways (`FilterStore.compileMatchers`
→ `channelIds` Set + `channelHandles` Set; `content.js` → `isChannelBlocked`):

- if the card's link is `/channel/UC...` → compare the UC id directly
- if the card's link is `/@handle` → compare the lowercased handle directly

Whenever only one identifier is known (user blocked via a handle-rendered
card, or typed just an ID into the options form), the other one is resolved
by fetching the channel's public page and reading identifiers YouTube embeds
in the HTML — no login/cookies needed, it's public data:

- `<link rel="canonical" href="https://www.youtube.com/channel/UC...">` → UC id
- `"vanityChannelUrl":"https://www.youtube.com/@handle"` → handle
- `"channelMetadataRenderer":{"title":"..."}` → display name

All three come from a **single fetch**, done in `FilterStore.resolveChannelMetaFromHandle(handle)` /
`resolveChannelMetaFromId(id)` (`extractChannelMetaFromHtml` does the regex
extraction). Both the content script's block button and the options page's
manual-add form call these.

Manually-added filters where the user only typed a UC id (and resolution
failed/was skipped) won't match handle-rendered cards until re-resolved —
this is a known, accepted gap.

## Content script filtering (`src/scripts/content.js`)

Pure DOM approach, no page-context/MAIN-world injection, no interception of
YouTube's fetch/XHR responses:

- `ALL_SELECTOR` — a curated list of "card" custom elements representing one
  video or channel (`ytd-rich-item-renderer`, `ytd-video-renderer`,
  `ytd-compact-video-renderer`, `yt-lockup-view-model` for the newer Lit-based
  redesign, `ytd-channel-renderer`, etc.)
- A single `MutationObserver` on `document.documentElement` batches newly
  added nodes into a `requestAnimationFrame`-flushed queue (`schedule`/`flushPending`)
  and runs `processElement` on anything matching `ALL_SELECTOR`.
- `processElement` extracts the title text and channel link href from each
  card via a prioritized list of selectors with generic fallbacks
  (`TITLE_SELECTORS`, `CHANNEL_LINK_SELECTORS`), checks them against the
  compiled matchers, and hides matches with `display:none !important` +
  a `data-yqf-hidden` marker (so it can be un-hidden if filters change).
- Re-runs on `yt-navigate-finish` (YouTube's SPA navigation event) and on
  `chrome.storage.onChanged` for the filter data key.

### Rejected approach: injecting into YouTube's native "⋮" menu

A "Block Channel" item inside YouTube's own three-dot context menu (how
some other blocking extensions do it) is not used. That
requires intercepting `ytInitialData`/XHR-JSON responses and injecting fake
menu-item entries into YouTube's internal Polymer data model (deep,
version-fragile reverse engineering — parsing `eventSink`/`polymerController`
internals, different renderer shapes per surface, etc.). A DOM-only variant
(clone an existing menu item into the rendered dropdown) is unreliable to
detect/verify without live browser testing, so it isn't used either.

**Current approach instead:** cards with a thumbnail get the shared overlay
button described below. Cards without one get a small button injected
directly into the card, immediately before the channel-name block (`ensureBlockButton`,
inserted before the closest of `ytd-channel-name` / `ytd-video-owner-renderer`
/ `.yt-content-metadata-view-model` / `#channel-name` / `#byline`, not inside
it — inserting *inside* those risks the Polymer component wiping our node on
its own re-render). One button per card, guarded by a `data-yqf-btn-added`
flag. Click handler: `preventDefault`/`stopPropagation` (cards are often
wrapped in a navigation `<a>`), resolve the channel id (fetching only if the
DOM only gave us a handle), `FilterStore.addFilter(...)`, toast, `scanAll()`.

**Thumbnail overlay.** Beside the channel name the button breaks cards with
a thumbnail: in `ytd-grid-video-renderer` the `#byline-container`
is `flex-wrap: wrap` + `max-height: 1.8rem` + `overflow: hidden`, so a long
name no longer fits next to the 16px button, wraps to line 2 and is clipped
— the card shows only the ⊘ with no channel name. So when a card has a
thumbnail (`ytd-thumbnail` or the Lit `yt-thumbnail-view-model`), there is no
per-card button at all: `ensureBlockButton` just records
`thumbnail -> {card, link}` in a WeakMap, and **one shared `position:fixed`
button** (`.yqf-block-btn-thumb`, red ⊘ on a dark circle, 28px) appended to
`document.documentElement` is moved to the hovered thumbnail's bottom-left.
Cards without a thumbnail (channel cards, the Shorts player) use the
beside-the-name button. Measured reasons for the shared/fixed design:

- On search results (and home), hovering starts YouTube's **inline preview**,
  a `ytd-video-preview` living elsewhere in `ytd-app` and laid over the
  thumbnail. The page container (`ytd-search`, `z-index: 0`) is a stacking
  context, so a button *inside* the thumbnail stays under the preview whatever
  its z-index (measured: `elementFromPoint` at the button hit the preview).
- Once the preview covers the thumbnail, the thumbnail stops being `:hover`,
  so hover is decided in a `pointermove` listener instead: a registered
  thumbnail under the pointer → show; pointer over our button or the preview
  *and* inside the thumbnail's rect → keep; anything else (incl. the masthead)
  → hide. Hidden on any scroll (fixed position would drift) and when the
  pointer leaves the window.
- Thumbnails of whitelisted channels never show the button: the
  `pointermove` handler checks `isThumbnailWhitelisted` (re-reads the card's
  channel link, then `isChannelWhitelisted`) before showing it, so a channel
  that can't be hidden doesn't offer a one-click block.
- `handleBlockButtonClick(event, card, fallbackLink)` re-reads the channel link
  from the card at click time, since YouTube recycles card elements.

Verified in Brave Nightly (logged out) on a topic channel's live grid and on
search results with the inline preview playing: button on top
(`elementFromPoint`), click blocks the right channel and hides the card with no
navigation, hidden after the pointer leaves. Pages with no channel link in the
card (the watch-page sidebar lockups, a channel's own videos tab) get no button
(`ensureBlockButton` needs a channel link).

Icon: Google Material Symbols "block" glyph (Apache-2.0, free to use),
rasterized from its official SVG path — see `assets/icons/`. The same visual
language (gray circle+slash) is reused inline for the per-card block button
(`BLOCK_ICON_SVG` in `content.js`).

The success toast carries a "取り消し" (undo) link (`showToast`'s `onUndo`
param). Rather than reverse-engineering what to undo (delete the new filter?
re-disable it? restore an evicted whitelist entry?), `handleBlockButtonClick`
snapshots the whole storage object via `FilterStore.getData()` *before*
calling `addFilter`, and undo just calls `FilterStore.setData(beforeData)` —
a full state restore, correct regardless of which of those cases applied.
Undo itself has no further undo (clicking it swaps in a plain "取り消しました"
confirmation toast, no link), to avoid an undo/redo stack. Only one toast
element is reused at a time — a second block action replaces
the first toast (and its undo opportunity) outright.

### Shorts player (`youtube.com/shorts/...`)

The standalone Shorts player is a different renderer tree from every other
surface: `ytd-reel-video-renderer` wraps a Lit-based `yt-reel-channel-bar-view-model`
(avatar + `@handle` link + subscribe button) rather than any of the existing
`CHANNEL_LINK_SELECTORS`/`CHANNEL_NAME_BLOCK_SELECTORS` matches. The channel
link's generic fallback (`a[href^="/channel/"], a[href^="/@"]`) covers
it; `.ytReelChannelBarViewModelChannelName` in
`CHANNEL_NAME_BLOCK_SELECTORS` anchors the button between the avatar and the
name.

`ytd-reel-video-renderer` is intentionally in its own `SHORTS_SELECTORS`
constant, folded into `ALL_SELECTOR` (so it gets a block button) but excluded
from the hide-evaluation branch in `processElement`: it's the single
actively-playing video on a page you navigated straight to, not a list card,
so hiding it the way a feed item gets `display:none`d isn't the same kind of
useful — that's a deliberate scope cut, not an oversight, in case someone
later wants to extend blocking to auto-skip a blocked Short.

**Timing gotcha:** unlike feed cards, whose channel link is already in the DOM
in the same mutation that inserts the card, the Shorts channel bar renders
*after* `ytd-reel-video-renderer` already exists — a later, separate child
mutation. At that point `ensureBlockButton` bails silently (no link found yet),
and re-processing only a newly-added node itself or its descendants would never
retry an already-existing ancestor. So `flushPending` also
walks up from every mutated node (`el.closest(ALL_SELECTOR)`) and retries
`ensureBlockButton` on that ancestor if it doesn't have the
`data-yqf-btn-added` flag yet — cheap once attached since the flag then short-circuits it, and general enough to cover
any other card whose channel link arrives late.

## UI display conventions

- Popup and options both render channel filters as **name (fallback: handle,
  fallback: raw ID)**. Options additionally shows the raw ID in a muted
  `.value-id` span next to the name when a name/handle is known (`"Some Channel (UC...)"`).
  Popup keeps it to a single label (space-constrained).
- Search boxes (popup + options) match against `value`, `name`, and `handle`
  all at once.
- `addFilter(kind, value, meta)` de-dupes by `kind` + lowercased `value`; a
  re-add just re-enables the existing entry and refreshes `meta.handle`/`meta.name`
  if newly provided.
- Title filters are editable in place on the options page: each title row has
  an ✎ button that swaps the row for an inline `<input>` (`makeEditRow` in
  `options.js`) — Enter / 保存 confirms, Esc / キャンセル reverts. Confirming
  calls `FilterStore.updateFilterValue(id, newValue)` (rewrites only `value`)
  then re-renders, which discards the temporary editing row. Empty / no-op /
  duplicate (same `kind` + lowercased `value`) checks live in the options UI,
  not in `updateFilterValue`. **Channel filters deliberately have no edit
  affordance** — their `value` is a UC id paired with a resolved
  `handle`/`name`, and hand-editing the raw id would desync that triple
  (re-add via the form, which re-resolves, instead).

## Export to a fixed file

The exported settings are kept in a git repo (private, encrypted) so changes
show up as diffs; every exporting extension in ~/projects uses this same design
(bookmark-set-opener too). The export picks a **folder**, not a file:
picking a file with `showSaveFilePicker` is not used because a file handle only
exposes the file name, so the page could not show where it writes, and the
file name should be held by the extension.
`src/lib/exportFile.js` calls `showDirectoryPicker` (id `export-file`,
`mode: "readwrite"`) on first use; IndexedDB `export-file`/`handles` keeps
`exportDir` (folder handle) and `fileName`. Name fallback: `fileName` → the
name of a legacy `exportFile` file handle (stored by older versions that picked
a file) → `yt-quick-filter-settings.json`. Each export: `queryPermission` →
`requestPermission` (after a browser restart) → re-pick if denied, then
`dir.getFileHandle(name, {create:true})`. Folder handles only expose the
folder's own name, not the full path. The options page is a normal tab, so the
picker runs straight from the click.

UI: a right-aligned row under the header —
`エクスポート先: <folder>/[name input] フォルダを変更`. The input saves on
`change` (blur / Enter); names with `/ \ :`, a leading dot or empty are
rejected (error toast) and reverted; `.json` is appended if missing. Export
also saves the input first (typing then clicking Export would otherwise race
the `change` save).

**Key order gotcha (measured):** `chrome.storage` hands objects back with keys
sorted by name, but a filter just added on the options page keeps insertion
order (`id, kind, value, enabled, createdAt`). Exporting `currentData` as-is
would produce different files for the same settings depending on whether the page
had been reloaded. `sortKeys()` in `options.js` sorts keys recursively (arrays
keep their order) before `JSON.stringify`; trailing newline. Import does not
care about key order.

**Brave has neither `showDirectoryPicker` nor `showSaveFilePicker`** → falls
back to `<a download>` with the input's name and hides 「フォルダを変更」.
Verified in Brave Nightly (scratch script, `showDirectoryPicker` stubbed to
return OPFS folders): default name, download with the typed name (+`.json`),
legacy `exportFile` handle's name carried over, `private-settings/<name>` toast and folder label,
no picker on the 2nd export, bad names reverted, folder change. **Not
verified:** the real folder dialog and the re-permission prompt in Chrome.

## Repo hygiene: no real examples in comments/docs

This repo is **public** (`github.com/huro3h/yt-quick-filter`). While
implementing or debugging, it's normal to reference a real article, channel,
or other identifying source as a concrete example (e.g. testing handle
resolution against an actual channel). That's fine for in-conversation
discussion, but **never carry it into code comments, commit messages, or
this skill file** — anything that ends up in the public repo. Use an
obviously-fake placeholder instead (e.g. `@サンプルチャンネル名`, `Some Channel`,
`example-channel`). If a real example has leaked into code or docs, replace
it before committing.

## Gotchas

- CSS specificity: a `html[dark] .selector` rule can silently out-rank a
  plain `.selector:hover` rule (more type/attribute selectors = higher
  specificity even without `!important`). Any dark-theme override needs a
  matching `html[dark] .selector:hover` companion or hover states break in
  dark mode only.
- Status message flicker: naive `setTimeout`-based "flash a message, clear
  after 2s" helpers race if called twice in quick succession (e.g. "resolving…"
  then "done" within 2s) — the first timer clears the second message early.
  So the toast helpers (`showToast` in `options.js` / `content.js`) keep the
  timer (`toastTimer`) and clear the previous one before scheduling a new one.
- Don't trust `curl`'s output as proof of what a *logged-in, JS-rendered*
  page looks like, but it's a fast and reliable way to check what's embedded
  in YouTube's server-rendered HTML/JSON (canonical links, `vanityChannelUrl`,
  `channelMetadataRenderer`) before writing extraction regexes.
- Removing and re-loading an unpacked extension from `chrome://extensions`
  is *not* the fix for `chrome.action.setIcon` "Failed to fetch" — that's a
  relative-path resolution bug in the service worker, not a stale file
  listing. See "Badge feedback" above for the actual fix
  (`chrome.runtime.getURL`).

## Versioning & release notes

The process (Keep a Changelog + SemVer, `CHANGELOG.md` with a `[Unreleased]`
section, `manifest.json` version bump, annotated tag) is the workspace-wide
convention — see **rule 4** of `~/projects/.claude/skills/projects-workspace/SKILL.md`
(skill: `projects-workspace`). Don't restate the steps here.

Project-specific: `CHANGELOG.md` starts at **1.0.0 as a single "初回リリース"
entry** that covers everything up to and including the whitelist feature
(there are no per-commit entries for earlier work). `CHANGELOG.md` has no
`[x.y.z]: <url>` compare-link definitions at the bottom.

## Testing

No automated test harness. Manual verification only:
`chrome://extensions` → Developer mode → Load unpacked → select the project
root → reload after each change → test on a real youtube.com page (grid,
search results, and a channel's live/videos tab are the layouts verified).

## Ideas for next time

- Cache resolved handle↔id lookups (a separate storage key) so re-blocking a
  channel encountered again elsewhere doesn't refetch.
- Title filter management could use the same "block button" pattern (a
  quick "block this title keyword" affordance) if that's ever wanted.
