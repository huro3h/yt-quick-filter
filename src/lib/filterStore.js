/**
 * Shared storage/data-model module for YT Quick Filter.
 * Loaded as a plain script in popup, options, and content-script contexts
 * (attaches itself to `self.FilterStore`).
 */
(function (root) {
  'use strict';

  const STORAGE_KEY = 'ytQuickFilterData';

  const KIND = {
    CHANNEL_ID: 'channelId',
    TITLE: 'title',
  };

  function defaultCategoryEnabled() {
    return { [KIND.CHANNEL_ID]: true, [KIND.TITLE]: true };
  }

  function defaultData() {
    return {
      enabled: true,
      categoryEnabled: defaultCategoryEnabled(),
      filters: [],
      // Channels exempt from all filtering: a card whose channel is whitelisted
      // is never hidden, even if a title/channel filter would otherwise match.
      // Same {id/handle/name} shape as a channelId filter (no `kind`, it's
      // channel-only), but kept in its own array so it isn't swept up by the
      // channel category toggle or the badge logic.
      whitelist: [],
    };
  }

  function genId() {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  function getData() {
    return new Promise((resolve) => {
      chrome.storage.local.get(STORAGE_KEY, (result) => {
        const data = result[STORAGE_KEY];
        if (!data || !Array.isArray(data.filters)) {
          resolve(defaultData());
          return;
        }
        if (!data.categoryEnabled) {
          data.categoryEnabled = defaultCategoryEnabled();
        }
        if (!Array.isArray(data.whitelist)) {
          data.whitelist = [];
        }
        resolve(data);
      });
    });
  }

  function setData(data) {
    return new Promise((resolve) => {
      chrome.storage.local.set({ [STORAGE_KEY]: data }, resolve);
    });
  }

  // `meta.handle` (e.g. "@somechannel") is an optional extra matching key for
  // channelId filters, since YouTube frequently renders channel links as
  // "/@handle" in the DOM without the underlying UC id anywhere visible.
  // `meta.name` is the channel's display name, kept purely so the UI can show
  // something more recognizable than a raw UC id.
  async function addFilter(kind, value, meta = {}) {
    const trimmed = value.trim();
    if (!trimmed) return getData();

    const data = await getData();

    // A channel filter and a whitelist entry for the same channel are mutually
    // exclusive (last write wins): registering a channel as a filter evicts it
    // from the whitelist. Matched on the resolved UC id (`value`), which every
    // add path stores for both sides.
    if (kind === KIND.CHANNEL_ID) {
      data.whitelist = data.whitelist.filter(
        (w) => w.value.toLowerCase() !== trimmed.toLowerCase()
      );
    }

    const existing = data.filters.find(
      (f) => f.kind === kind && f.value.toLowerCase() === trimmed.toLowerCase()
    );
    if (existing) {
      existing.enabled = true;
      if (meta.handle) existing.handle = meta.handle.toLowerCase();
      if (meta.name) existing.name = meta.name;
    } else {
      const filter = {
        id: genId(),
        kind,
        value: trimmed,
        enabled: true,
        createdAt: Date.now(),
      };
      if (meta.handle) filter.handle = meta.handle.toLowerCase();
      if (meta.name) filter.name = meta.name;
      data.filters.push(filter);
    }
    await setData(data);
    return data;
  }

  // Best label to show a channelId filter as: prefer the human-readable name,
  // fall back to the handle, and finally the raw UC id.
  function channelDisplayLabel(filter) {
    return filter.name || filter.handle || filter.value;
  }

  async function removeFilter(id) {
    const data = await getData();
    data.filters = data.filters.filter((f) => f.id !== id);
    await setData(data);
    return data;
  }

  // Rewrite an existing filter's `value` in place. Intended for title filters
  // (the options page only exposes an edit affordance for those) — channelId
  // filters carry an id/handle/name triple that must stay consistent, so they
  // aren't edited this way. Empty/duplicate/no-op checks are left to the UI.
  async function updateFilterValue(id, newValue) {
    const trimmed = newValue.trim();
    if (!trimmed) return getData();
    const data = await getData();
    const filter = data.filters.find((f) => f.id === id);
    if (filter) filter.value = trimmed;
    await setData(data);
    return data;
  }

  // Reorder the entries of a single kind within `filters` to match `orderedIds`
  // (filter ids in the desired new order). The array is the sole source of list
  // order — there is no separate weight/order field — so reordering just rewrites
  // the array. Entries of the *other* kind keep their positions (their slots are
  // left untouched and the reordered kind is threaded back through its own slots).
  async function reorderFilters(kind, orderedIds) {
    const data = await getData();
    const rank = new Map(orderedIds.map((id, i) => [id, i]));
    const reordered = data.filters
      .filter((f) => f.kind === kind && rank.has(f.id))
      .sort((a, b) => rank.get(a.id) - rank.get(b.id));
    let i = 0;
    data.filters = data.filters.map((f) =>
      f.kind === kind && rank.has(f.id) ? reordered[i++] : f
    );
    await setData(data);
    return data;
  }

  // Reorder the whitelist array to match `orderedIds`. Same "array order is the
  // order" model as reorderFilters; entries missing from orderedIds fall to the
  // end (stable sort keeps their relative order).
  async function reorderWhitelist(orderedIds) {
    const data = await getData();
    const rank = new Map(orderedIds.map((id, i) => [id, i]));
    data.whitelist = (data.whitelist || []).slice().sort((a, b) => {
      const ra = rank.has(a.id) ? rank.get(a.id) : Infinity;
      const rb = rank.has(b.id) ? rank.get(b.id) : Infinity;
      return ra - rb;
    });
    await setData(data);
    return data;
  }

  async function setFilterEnabled(id, enabled) {
    const data = await getData();
    const filter = data.filters.find((f) => f.id === id);
    if (filter) filter.enabled = enabled;
    await setData(data);
    return data;
  }

  async function setGlobalEnabled(enabled) {
    const data = await getData();
    data.enabled = enabled;
    await setData(data);
    return data;
  }

  // Toggle every filter of a given kind on/off at once, without touching each
  // filter's own `enabled` flag (so re-enabling the category restores whatever
  // individual state each filter had before).
  async function setCategoryEnabled(kind, enabled) {
    const data = await getData();
    data.categoryEnabled[kind] = enabled;
    await setData(data);
    return data;
  }

  // ---- Whitelist (channels exempt from filtering) ----
  // Mirrors add/remove/setEnabled for `filters`, but operates on the separate
  // `whitelist` array and is channel-only (`value` is a UC id, with an optional
  // `handle`/`name` resolved the same way channelId filters are).

  async function addWhitelist(value, meta = {}) {
    const trimmed = value.trim();
    if (!trimmed) return getData();

    const data = await getData();

    // Mutually exclusive with channel filters (see addFilter): whitelisting a
    // channel evicts any channel filter for the same UC id.
    data.filters = data.filters.filter(
      (f) => !(f.kind === KIND.CHANNEL_ID && f.value.toLowerCase() === trimmed.toLowerCase())
    );

    const existing = data.whitelist.find(
      (w) => w.value.toLowerCase() === trimmed.toLowerCase()
    );
    if (existing) {
      existing.enabled = true;
      if (meta.handle) existing.handle = meta.handle.toLowerCase();
      if (meta.name) existing.name = meta.name;
    } else {
      const entry = {
        id: genId(),
        value: trimmed,
        enabled: true,
        createdAt: Date.now(),
      };
      if (meta.handle) entry.handle = meta.handle.toLowerCase();
      if (meta.name) entry.name = meta.name;
      data.whitelist.push(entry);
    }
    await setData(data);
    return data;
  }

  async function removeWhitelist(id) {
    const data = await getData();
    data.whitelist = data.whitelist.filter((w) => w.id !== id);
    await setData(data);
    return data;
  }

  async function setWhitelistEnabled(id, enabled) {
    const data = await getData();
    const entry = data.whitelist.find((w) => w.id === id);
    if (entry) entry.enabled = enabled;
    await setData(data);
    return data;
  }

  // Parse a title filter value into a RegExp.
  // Supports raw `/pattern/flags` syntax (like BlockTube) or falls back to a
  // plain case-insensitive substring/word match. Case-insensitive is the
  // default in both forms: if an explicit `/…/` has no `i` flag, we add it
  // (so title matching never depends on letter case unless a user opts out —
  // which isn't currently exposed).
  function buildTitleRegex(value) {
    const explicit = /^\/(.*)\/([a-z]*)$/.exec(value);
    if (explicit) {
      try {
        const flags = explicit[2].includes('i') ? explicit[2] : explicit[2] + 'i';
        return new RegExp(explicit[1], flags);
      } catch (e) {
        return null;
      }
    }
    try {
      const escaped = value.replace(/[\\^$*+?.()|[\]{}]/g, '\\$&');
      return new RegExp(escaped, 'i');
    } catch (e) {
      return null;
    }
  }

  // Resolve a channel's id / handle / display name from its public page HTML.
  // Used both by the content script's "block channel" button (for the id it
  // can't read from a "/@handle" link) and the options page's manual add
  // form, so a value typed/discovered in either form can be stored alongside
  // its counterparts for more reliable DOM matching and a readable label.
  function extractChannelMetaFromHtml(html) {
    const idMatch = /<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{20,})"/.exec(html);
    const handleMatch = /"vanityChannelUrl":"https?:\/\/(?:www\.)?youtube\.com\/(@[^"\\]+)"/.exec(html);
    const nameMatch = /"channelMetadataRenderer":\{"title":"((?:[^"\\]|\\.)*)"/.exec(html);

    let name = null;
    if (nameMatch) {
      try {
        name = JSON.parse(`"${nameMatch[1]}"`);
      } catch (e) {
        name = null;
      }
    }

    return {
      id: idMatch ? idMatch[1] : null,
      handle: handleMatch ? handleMatch[1].toLowerCase() : null,
      name,
    };
  }

  async function fetchChannelMeta(url) {
    try {
      const res = await fetch(url);
      const html = await res.text();
      return extractChannelMetaFromHtml(html);
    } catch (e) {
      return { id: null, handle: null, name: null };
    }
  }

  function resolveChannelMetaFromHandle(handle) {
    return fetchChannelMeta(`https://www.youtube.com/${handle}`);
  }

  function resolveChannelMetaFromId(id) {
    return fetchChannelMeta(`https://www.youtube.com/channel/${id}`);
  }

  // Build fast lookup structures for the content script from raw storage data.
  function compileMatchers(data) {
    const matchers = {
      enabled: !!data.enabled,
      channelIds: new Set(),
      channelHandles: new Set(),
      titles: [],
      // Channels the content script must never hide, checked before any filter.
      whitelistIds: new Set(),
      whitelistHandles: new Set(),
    };

    if (!matchers.enabled) return matchers;

    const categoryEnabled = data.categoryEnabled || defaultCategoryEnabled();

    for (const f of data.filters) {
      if (!f.enabled) continue;
      if (categoryEnabled[f.kind] === false) continue;
      if (f.kind === KIND.CHANNEL_ID) {
        matchers.channelIds.add(f.value.trim());
        if (f.handle) matchers.channelHandles.add(f.handle.toLowerCase());
      } else if (f.kind === KIND.TITLE) {
        const re = buildTitleRegex(f.value);
        if (re) matchers.titles.push(re);
      }
    }

    for (const w of data.whitelist || []) {
      if (!w.enabled) continue;
      matchers.whitelistIds.add(w.value.trim());
      if (w.handle) matchers.whitelistHandles.add(w.handle.toLowerCase());
    }

    return matchers;
  }

  root.FilterStore = {
    KIND,
    STORAGE_KEY,
    defaultData,
    getData,
    setData,
    addFilter,
    removeFilter,
    updateFilterValue,
    reorderFilters,
    reorderWhitelist,
    setFilterEnabled,
    setGlobalEnabled,
    setCategoryEnabled,
    addWhitelist,
    removeWhitelist,
    setWhitelistEnabled,
    buildTitleRegex,
    compileMatchers,
    channelDisplayLabel,
    resolveChannelMetaFromHandle,
    resolveChannelMetaFromId,
  };
})(typeof window !== 'undefined' ? window : self);
