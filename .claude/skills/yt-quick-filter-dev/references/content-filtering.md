# Content script filtering (`src/scripts/content.js`)

When touching `src/scripts/content.js`.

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
