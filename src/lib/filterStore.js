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

  async function addFilter(kind, value, meta = {}) {
    const trimmed = value.trim();
    if (!trimmed) return getData();

    const data = await getData();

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

  function channelDisplayLabel(filter) {
    return filter.name || filter.handle || filter.value;
  }

  async function removeFilter(id) {
    const data = await getData();
    data.filters = data.filters.filter((f) => f.id !== id);
    await setData(data);
    return data;
  }

  async function updateFilterValue(id, newValue) {
    const trimmed = newValue.trim();
    if (!trimmed) return getData();
    const data = await getData();
    const filter = data.filters.find((f) => f.id === id);
    if (filter) filter.value = trimmed;
    await setData(data);
    return data;
  }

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

  async function setCategoryEnabled(kind, enabled) {
    const data = await getData();
    data.categoryEnabled[kind] = enabled;
    await setData(data);
    return data;
  }

  async function addWhitelist(value, meta = {}) {
    const trimmed = value.trim();
    if (!trimmed) return getData();

    const data = await getData();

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

  function compileMatchers(data) {
    const matchers = {
      enabled: !!data.enabled,
      channelIds: new Set(),
      channelHandles: new Set(),
      titles: [],
      whitelistIds: new Set(),
      whitelistHandles: new Set(),
    };

    for (const w of data.whitelist || []) {
      if (!w.enabled) continue;
      matchers.whitelistIds.add(w.value.trim());
      if (w.handle) matchers.whitelistHandles.add(w.handle.toLowerCase());
    }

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
