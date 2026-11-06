(function () {
  'use strict';

  // Container-level renderers: each one represents a single video or channel "card".
  const VIDEO_SELECTORS = [
    'ytd-rich-item-renderer',
    'ytd-video-renderer',
    'ytd-compact-video-renderer',
    'ytd-grid-video-renderer',
    'ytd-playlist-video-renderer',
    'ytd-playlist-panel-video-renderer',
    'ytd-reel-item-renderer',
    'ytd-radio-renderer',
    'yt-lockup-view-model',
    'ytm-shorts-lockup-view-model-v2',
  ];

  const CHANNEL_SELECTORS = ['ytd-channel-renderer', 'ytd-grid-channel-renderer'];

  // The standalone Shorts player (youtube.com/shorts/...) — button-only, never
  // hidden by evaluateVideoCard: it's the single actively-playing video, not a
  // list card, so hiding it the same way a feed item is hidden isn't wanted.
  const SHORTS_SELECTORS = ['ytd-reel-video-renderer'];

  const ALL_SELECTOR = VIDEO_SELECTORS.concat(CHANNEL_SELECTORS).concat(SHORTS_SELECTORS).join(',');

  const TITLE_SELECTORS = [
    '#video-title',
    'a#video-title-link',
    'span#video-title',
    '.yt-lockup-metadata-view-model-wiz__title',
    'h3 a',
    '#title a',
    '#title',
  ];

  const CHANNEL_LINK_SELECTORS = [
    'ytd-channel-name a',
    '#channel-name a',
    '.yt-content-metadata-view-model a',
    'ytd-video-owner-renderer a',
    '#byline a',
  ];

  // Elements to insert the block button before, so it's not fighting with a
  // Polymer component's own re-rendering of its light-dom text content.
  const CHANNEL_NAME_BLOCK_SELECTORS = [
    'ytd-channel-name',
    'ytd-video-owner-renderer',
    '.yt-content-metadata-view-model',
    '#channel-name',
    '#byline',
    '.ytReelChannelBarViewModelChannelName',
  ];

  // Thumbnails the block button is overlaid on (bottom-left, while hovered).
  // `ytd-thumbnail` is the Polymer one (grid, search results);
  // `yt-thumbnail-view-model` is the newer Lit lockup (channel video tabs,
  // watch-page sidebar). Cards without one (channel cards, the Shorts player)
  // keep the button beside the channel name.
  const THUMBNAIL_HOST_SELECTOR = 'ytd-thumbnail, yt-thumbnail-view-model';

  const BLOCK_ICON_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"></circle><line x1="5.8" y1="18.2" x2="18.2" y2="5.8"></line></svg>';

  let matchers = {
    enabled: false,
    channelIds: new Set(),
    channelHandles: new Set(),
    titles: [],
    whitelistIds: new Set(),
    whitelistHandles: new Set(),
  };

  function textOf(el) {
    if (!el) return '';
    return (el.textContent || el.getAttribute?.('aria-label') || el.getAttribute?.('title') || '').trim();
  }

  function firstMatch(root, selectors) {
    for (const sel of selectors) {
      const el = root.querySelector(sel);
      if (el) return el;
    }
    return null;
  }

  function findChannelLink(root) {
    const el = firstMatch(root, CHANNEL_LINK_SELECTORS);
    if (el) return el;
    // Fallback: any link that looks like a channel/handle URL.
    const links = root.querySelectorAll('a[href^="/channel/"], a[href^="/@"]');
    return links.length ? links[0] : null;
  }

  function extractChannelId(href) {
    const m = /\/channel\/(UC[\w-]{20,})/.exec(href || '');
    return m ? m[1] : null;
  }

  // Handles can contain non-Latin characters (e.g. "@サンプルチャンネル名"), so
  // match everything up to the next URL delimiter rather than restricting to \w.
  function extractChannelHandle(href) {
    const m = /^\/(@[^/?#]+)/.exec(href || '');
    return m ? m[1].toLowerCase() : null;
  }

  // Newer YouTube layouts mostly render channel links as "/@handle" instead of
  // "/channel/UC...", so the UC id often isn't present in the DOM at all.
  async function resolveChannelId(href) {
    const directId = extractChannelId(href);
    if (directId) return directId;

    const handle = extractChannelHandle(href);
    if (!handle) return null;

    const meta = await FilterStore.resolveChannelMetaFromHandle(handle);
    return meta.id;
  }

  function isChannelBlocked(href) {
    const id = extractChannelId(href);
    if (id && matchers.channelIds.has(id)) return true;

    const handle = extractChannelHandle(href);
    if (handle && matchers.channelHandles.has(handle)) return true;

    return false;
  }

  // Whitelisted channels are exempt from all filtering — checked before any
  // title/channel match so their cards are never hidden.
  function isChannelWhitelisted(href) {
    const id = extractChannelId(href);
    if (id && matchers.whitelistIds.has(id)) return true;

    const handle = extractChannelHandle(href);
    if (handle && matchers.whitelistHandles.has(handle)) return true;

    return false;
  }

  function isTitleBlocked(title) {
    if (!title) return false;
    return matchers.titles.some((re) => re.test(title));
  }

  function evaluateVideoCard(el) {
    const channelLink = findChannelLink(el);
    const href = channelLink ? channelLink.getAttribute('href') || '' : '';
    if (href && isChannelWhitelisted(href)) return false;

    const titleEl = firstMatch(el, TITLE_SELECTORS);
    const title = textOf(titleEl);
    if (isTitleBlocked(title)) return true;

    if (href && isChannelBlocked(href)) return true;
    return false;
  }

  function evaluateChannelCard(el) {
    const link = el.querySelector('a[href^="/channel/"], a[href^="/@"]');
    const href = link ? link.getAttribute('href') || '' : '';
    if (isChannelWhitelisted(href)) return false;
    return isChannelBlocked(href);
  }

  // ---- Block button injected next to the channel name ----

  let toastEl = null;
  let toastTimer = null;

  // `onUndo`, if given, renders a "取り消し" link to the right of the message
  // that runs the callback then swaps in a plain confirmation toast (no undo
  // of the undo — keeps this from turning into a redo stack).
  function showToast(message, onUndo) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = 'yqf-toast';
      document.body.appendChild(toastEl);
    }
    toastEl.innerHTML = '';

    const textEl = document.createElement('span');
    textEl.textContent = message;
    toastEl.appendChild(textEl);

    if (onUndo) {
      const undoBtn = document.createElement('button');
      undoBtn.type = 'button';
      undoBtn.className = 'yqf-toast-undo';
      undoBtn.textContent = '取り消し';
      undoBtn.addEventListener('click', async () => {
        await onUndo();
        showToast('取り消しました');
      });
      toastEl.appendChild(undoBtn);
    }

    requestAnimationFrame(() => toastEl.classList.add('yqf-toast-visible'));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.classList.remove('yqf-toast-visible');
    }, 2200);
  }

  async function handleBlockButtonClick(event, card, fallbackLink) {
    event.preventDefault();
    event.stopPropagation();

    // Read the link at click time: YouTube recycles card elements across SPA
    // navigations, so the one seen when the button was added may be stale.
    const link = findChannelLink(card) || fallbackLink;
    const href = link.getAttribute('href') || '';
    if (!href) {
      showToast('チャンネル情報を取得できませんでした');
      return;
    }

    showToast('チャンネルをブロック中...');
    const handle = extractChannelHandle(href);
    const name = textOf(link);
    const id = await resolveChannelId(href);
    if (!id) {
      showToast('チャンネルIDを取得できませんでした');
      return;
    }

    // Snapshot before mutating so undo can restore the exact prior state —
    // whether that's "no filter", "filter existed but disabled", or "this
    // channel was whitelisted" — rather than guessing what to reverse.
    const beforeData = await FilterStore.getData();

    // Channel filters and the whitelist are mutually exclusive: if this channel
    // was whitelisted, addFilter evicts it — reflect that in the toast.
    const wasWhitelisted = matchers.whitelistIds.has(id) || (handle && matchers.whitelistHandles.has(handle));
    await FilterStore.addFilter(FilterStore.KIND.CHANNEL_ID, id, { handle, name });
    showToast(wasWhitelisted ? 'ホワイトリストから削除してブロックしました' : 'チャンネルをブロックしました', async () => {
      await FilterStore.setData(beforeData);
      scanAll();
    });
    scanAll();
  }

  function ensureBlockButton(el) {
    if (el.dataset.yqfBtnAdded) return;

    const link = findChannelLink(el) || el.querySelector('a[href^="/channel/"], a[href^="/@"]');
    if (!link) return;

    const thumbnail = el.querySelector(THUMBNAIL_HOST_SELECTOR);
    if (thumbnail) {
      el.dataset.yqfBtnAdded = '1';
      // Nested cards (ytd-rich-item-renderer > yt-lockup-view-model) share one
      // thumbnail; the first (outer) card wins, which is the one that gets hidden.
      if (!thumbnailCards.has(thumbnail)) thumbnailCards.set(thumbnail, { card: el, link });
      return;
    }

    const anchorPoint = link.closest(CHANNEL_NAME_BLOCK_SELECTORS.join(',')) || link;
    const parent = anchorPoint.parentElement;
    if (!parent) return;

    el.dataset.yqfBtnAdded = '1';
    parent.insertBefore(createBlockButton(el, link), anchorPoint);
  }

  // card/link null = the shared thumbnail overlay, which wires its own click.
  function createBlockButton(card, link) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'yqf-block-btn';
    btn.title = 'このチャンネルをブロック';
    btn.setAttribute('aria-label', 'チャンネルをブロック');
    btn.innerHTML = BLOCK_ICON_SVG;
    if (card) btn.addEventListener('click', (event) => handleBlockButtonClick(event, card, link));
    return btn;
  }

  function processElement(el) {
    if (!el.matches || !el.matches(ALL_SELECTOR)) return;

    ensureBlockButton(el);

    const isShorts = SHORTS_SELECTORS.some((sel) => el.matches(sel));
    let blocked = false;
    if (matchers.enabled && !isShorts) {
      blocked = CHANNEL_SELECTORS.some((sel) => el.matches(sel))
        ? evaluateChannelCard(el)
        : evaluateVideoCard(el);
    }

    if (blocked) {
      el.style.setProperty('display', 'none', 'important');
      el.dataset.yqfHidden = '1';
    } else if (el.dataset.yqfHidden === '1') {
      el.style.removeProperty('display');
      delete el.dataset.yqfHidden;
    }
  }

  function scanAll() {
    document.querySelectorAll(ALL_SELECTOR).forEach(processElement);
  }

  // Batch mutation-triggered work into animation frames to avoid thrashing.
  const pending = new Set();
  let scheduled = false;

  function flushPending() {
    scheduled = false;
    pending.forEach((el) => {
      if (!el.isConnected) return;
      if (el.matches && el.matches(ALL_SELECTOR)) {
        processElement(el);
      } else if (el.querySelectorAll) {
        el.querySelectorAll(ALL_SELECTOR).forEach(processElement);
      }
      // Some cards (e.g. the Shorts player's channel bar) render their channel
      // link asynchronously as a child mutation after the card itself already
      // exists, so retry the block button on the nearest ancestor card too.
      // Cheap once attached: gated by ensureBlockButton's own dataset flag.
      const ancestorCard = el.closest && el.closest(ALL_SELECTOR);
      if (ancestorCard && !ancestorCard.dataset.yqfBtnAdded) {
        ensureBlockButton(ancestorCard);
      }
    });
    pending.clear();
  }

  function schedule(el) {
    pending.add(el);
    if (!scheduled) {
      scheduled = true;
      requestAnimationFrame(flushPending);
    }
  }

  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      mutation.addedNodes.forEach((node) => {
        if (node.nodeType !== Node.ELEMENT_NODE) return;
        schedule(node);
      });
    }
  });

  function startObserving() {
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  function refreshMatchers(data) {
    matchers = FilterStore.compileMatchers(data);
    scanAll();
  }

  function init() {
    FilterStore.getData().then(refreshMatchers);

    if (document.documentElement) {
      startObserving();
    } else {
      new MutationObserver((_, obs) => {
        if (document.documentElement) {
          obs.disconnect();
          startObserving();
        }
      }).observe(document, { childList: true });
    }
  }

  chrome.storage.onChanged.addListener((changes) => {
    if (Object.hasOwn(changes, FilterStore.STORAGE_KEY)) {
      refreshMatchers(changes[FilterStore.STORAGE_KEY].newValue);
    }
  });

  // The thumbnail overlay is ONE shared, position:fixed button attached to the
  // document root and moved onto whichever thumbnail the pointer is over.
  // It can't live inside the thumbnail: on search results / home, hovering
  // starts YouTube's inline preview player, laid over the thumbnail from
  // elsewhere in ytd-app, and the page container (e.g. ytd-search, z-index 0)
  // is a stacking context no z-index inside it can escape. For the same reason
  // "hovered" is decided by pointer position, not CSS :hover — once the preview
  // covers the thumbnail, the thumbnail itself is no longer :hover.
  const thumbnailCards = new WeakMap(); // thumbnail -> { card, link }
  const PREVIEW_SELECTOR = 'ytd-video-preview';
  let overlayButton = null;
  let hoveredThumbnail = null;

  function getOverlayButton() {
    if (!overlayButton) {
      overlayButton = createBlockButton(null, null);
      overlayButton.classList.add('yqf-block-btn-thumb');
      overlayButton.addEventListener('click', (event) => {
        const entry = hoveredThumbnail && thumbnailCards.get(hoveredThumbnail);
        if (!entry) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        handleBlockButtonClick(event, entry.card, entry.link);
        setHoveredThumbnail(null);
      });
    }
    if (!overlayButton.isConnected) document.documentElement.appendChild(overlayButton);
    return overlayButton;
  }

  function setHoveredThumbnail(next) {
    hoveredThumbnail = next;
    if (!next) {
      if (overlayButton) overlayButton.classList.remove('yqf-visible');
      return;
    }
    const btn = getOverlayButton();
    const r = next.getBoundingClientRect();
    btn.style.left = `${r.left + 6}px`;
    btn.style.top = `${r.bottom - 6 - btn.offsetHeight}px`;
    btn.classList.add('yqf-visible');
  }

  function pointerInside(el, x, y) {
    const r = el.getBoundingClientRect();
    return x >= r.left && x < r.right && y >= r.top && y < r.bottom;
  }

  document.addEventListener(
    'pointermove',
    (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      const host = target.closest(THUMBNAIL_HOST_SELECTOR);
      if (host && thumbnailCards.has(host)) {
        setHoveredThumbnail(host);
        return;
      }
      // Still "on" the hovered thumbnail if the pointer is over our button or
      // the inline preview covering it, and inside the thumbnail's box.
      const overCover = target === overlayButton || overlayButton?.contains(target) || target.closest(PREVIEW_SELECTOR);
      if (hoveredThumbnail && hoveredThumbnail.isConnected && overCover && pointerInside(hoveredThumbnail, event.clientX, event.clientY)) {
        return;
      }
      if (hoveredThumbnail) setHoveredThumbnail(null);
    },
    { passive: true }
  );
  // The button is fixed-position; drop it on scroll and let the next pointermove re-place it.
  document.addEventListener('scroll', () => hoveredThumbnail && setHoveredThumbnail(null), { passive: true, capture: true });
  // Pointer left the window (pointerout with no destination).
  document.addEventListener('pointerout', (event) => {
    if (!event.relatedTarget && hoveredThumbnail) setHoveredThumbnail(null);
  });

  document.addEventListener('yt-navigate-finish', scanAll);
  document.addEventListener('DOMContentLoaded', scanAll);

  init();
})();
