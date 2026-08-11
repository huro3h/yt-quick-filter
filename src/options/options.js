(function () {
  'use strict';

  const {
    KIND,
    getData,
    setData,
    setGlobalEnabled,
    setFilterEnabled,
    removeFilter,
    updateFilterValue,
    reorderFilters,
    reorderWhitelist,
    addFilter,
    addWhitelist,
    removeWhitelist,
    setWhitelistEnabled,
    resolveChannelMetaFromHandle,
    resolveChannelMetaFromId,
  } = FilterStore;

  const $ = (id) => document.getElementById(id);

  const globalToggle = $('global-toggle');
  const globalStatus = $('global-status');
  const searchInput = $('search-input');
  const channelList = $('channel-list');
  const titleList = $('title-list');
  const channelCount = $('channel-count');
  const titleCount = $('title-count');
  const channelForm = $('channel-form');
  const channelValue = $('channel-value');
  const titleForm = $('title-form');
  const titleValue = $('title-value');
  const whitelistList = $('whitelist-list');
  const whitelistCount = $('whitelist-count');
  const whitelistForm = $('whitelist-form');
  const whitelistValue = $('whitelist-value');
  const exportBtn = $('export-btn');
  const importBtn = $('import-btn');
  const importFile = $('import-file');
  const toast = $('toast');

  let currentData = null;
  let currentQuery = '';

  function matchesQuery(filter) {
    if (!currentQuery) return true;
    const haystack = [filter.value, filter.name, filter.handle].filter(Boolean).join(' ').toLowerCase();
    return haystack.includes(currentQuery);
  }

  // Render a channel entry's label into `container` as "Name (UC...)" when a
  // name/handle is known, else the raw id. Shared by channel filters and
  // whitelist rows (both carry the same value/name/handle triple).
  function fillChannelLabel(container, entry) {
    container.title = [entry.name, entry.handle, entry.value].filter(Boolean).join(' · ');
    const label = entry.name || entry.handle;
    if (label) {
      const nameSpan = document.createElement('span');
      nameSpan.textContent = label;
      container.appendChild(nameSpan);

      const idSpan = document.createElement('span');
      idSpan.className = 'value-id';
      idSpan.textContent = ` (${entry.value})`;
      container.appendChild(idSpan);
    } else {
      container.textContent = entry.value;
    }
  }

  // A grab handle prepended to a row when reordering is allowed. Only the handle
  // is `draggable` (not the whole row), so the toggle/edit/remove controls and
  // text selection keep working normally.
  function makeDragHandle() {
    const handle = document.createElement('span');
    handle.className = 'drag-handle';
    handle.textContent = '⠿';
    handle.title = 'ドラッグして並べ替え';
    handle.setAttribute('draggable', 'true');
    return handle;
  }

  function makeRow(filter, canReorder) {
    const li = document.createElement('li');
    li.className = 'filter-row' + (filter.enabled ? '' : ' disabled');
    li.dataset.id = filter.id;

    if (canReorder) li.appendChild(makeDragHandle());

    const label = document.createElement('label');
    label.className = 'switch small';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = filter.enabled;
    input.addEventListener('change', async () => {
      await setFilterEnabled(filter.id, input.checked);
      filter.enabled = input.checked;
      li.classList.toggle('disabled', !input.checked);
    });
    const slider = document.createElement('span');
    slider.className = 'slider';
    label.append(input, slider);
    li.appendChild(label);

    const value = document.createElement('span');
    value.className = 'value';
    if (filter.kind === KIND.CHANNEL_ID) {
      fillChannelLabel(value, filter);
    } else {
      value.textContent = filter.value;
      value.title = filter.value;
    }
    li.appendChild(value);

    // Title filters can be edited in place (channel filters can't — see
    // updateFilterValue's note about the id/handle/name triple).
    if (filter.kind === KIND.TITLE) {
      const editBtn = document.createElement('button');
      editBtn.className = 'edit-btn';
      editBtn.textContent = '✎';
      editBtn.title = '編集';
      editBtn.addEventListener('click', () => {
        li.replaceWith(makeEditRow(filter));
      });
      li.appendChild(editBtn);
    }

    const removeBtn = document.createElement('button');
    removeBtn.className = 'remove-btn';
    removeBtn.textContent = '×';
    removeBtn.title = '削除';
    removeBtn.addEventListener('click', async () => {
      await removeFilter(filter.id);
      currentData.filters = currentData.filters.filter((f) => f.id !== filter.id);
      render();
      showToast('削除しました');
    });
    li.appendChild(removeBtn);

    return li;
  }

  // Inline editor swapped in for a title row when its ✎ is clicked. Confirming
  // re-renders the whole list, so the temporary editing row is discarded; the
  // same happens on cancel/Esc or if a concurrent render() fires.
  function makeEditRow(filter) {
    const li = document.createElement('li');
    li.className = 'filter-row editing';

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'edit-input';
    input.value = filter.value;

    const save = async () => {
      const newValue = input.value.trim();
      if (!newValue || newValue === filter.value) {
        render();
        return;
      }
      const dup = currentData.filters.find(
        (f) => f.id !== filter.id && f.kind === filter.kind && f.value.toLowerCase() === newValue.toLowerCase()
      );
      if (dup) {
        showToast('同じキーワードが既に登録されています', 'error');
        input.focus();
        return;
      }
      currentData = await updateFilterValue(filter.id, newValue);
      render();
      showToast('更新しました');
    };

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        save();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        render();
      }
    });

    const saveBtn = document.createElement('button');
    saveBtn.className = 'edit-save-btn';
    saveBtn.textContent = '保存';
    saveBtn.addEventListener('click', save);

    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'edit-cancel-btn';
    cancelBtn.textContent = 'キャンセル';
    cancelBtn.addEventListener('click', () => render());

    li.append(input, saveBtn, cancelBtn);
    requestAnimationFrame(() => {
      input.focus();
      input.select();
    });
    return li;
  }

  // Whitelist rows are channel entries with an on/off toggle and remove button.
  // No inline edit (like channel filters, the value/handle/name triple must
  // stay consistent — re-add via the form to re-resolve).
  function makeWhitelistRow(entry, canReorder) {
    const li = document.createElement('li');
    li.className = 'filter-row' + (entry.enabled ? '' : ' disabled');
    li.dataset.id = entry.id;

    if (canReorder) li.appendChild(makeDragHandle());

    const label = document.createElement('label');
    label.className = 'switch small';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = entry.enabled;
    input.addEventListener('change', async () => {
      await setWhitelistEnabled(entry.id, input.checked);
      entry.enabled = input.checked;
      li.classList.toggle('disabled', !input.checked);
    });
    const slider = document.createElement('span');
    slider.className = 'slider';
    label.append(input, slider);
    li.appendChild(label);

    const value = document.createElement('span');
    value.className = 'value';
    fillChannelLabel(value, entry);
    li.appendChild(value);

    const removeBtn = document.createElement('button');
    removeBtn.className = 'remove-btn';
    removeBtn.textContent = '×';
    removeBtn.title = '削除';
    removeBtn.addEventListener('click', async () => {
      await removeWhitelist(entry.id);
      currentData.whitelist = (currentData.whitelist || []).filter((w) => w.id !== entry.id);
      render();
      showToast('削除しました');
    });
    li.appendChild(removeBtn);

    return li;
  }

  function render() {
    if (!currentData) return;

    const channelFilters = currentData.filters.filter((f) => f.kind === KIND.CHANNEL_ID && matchesQuery(f));
    const titleFilters = currentData.filters.filter((f) => f.kind === KIND.TITLE && matchesQuery(f));

    const whitelistEntries = (currentData.whitelist || []).filter(matchesQuery);

    // Reordering rewrites the stored array order, but a search shows only a
    // subset — dragging within a filtered view would be ambiguous — so drag
    // handles are only rendered when no search query is active.
    const canReorder = !currentQuery;

    channelList.replaceChildren(...channelFilters.map((f) => makeRow(f, canReorder)));
    titleList.replaceChildren(...titleFilters.map((f) => makeRow(f, canReorder)));
    whitelistList.replaceChildren(...whitelistEntries.map((e) => makeWhitelistRow(e, canReorder)));

    channelCount.textContent = String(channelFilters.length);
    titleCount.textContent = String(titleFilters.length);
    whitelistCount.textContent = String(whitelistEntries.length);

    if (!whitelistEntries.length) {
      const p = document.createElement('li');
      p.className = 'empty-hint';
      p.textContent = '該当するホワイトリストはありません';
      whitelistList.appendChild(p);
    }

    if (!channelFilters.length) {
      const p = document.createElement('li');
      p.className = 'empty-hint';
      p.textContent = '該当するチャンネルフィルターはありません';
      channelList.appendChild(p);
    }
    if (!titleFilters.length) {
      const p = document.createElement('li');
      p.className = 'empty-hint';
      p.textContent = '該当するタイトルフィルターはありません';
      titleList.appendChild(p);
    }
  }

  let toastTimer = null;

  // type: 'success'(緑) / 'error'(赤) / 'neutral'(進行中などの中立=既定の暗色)
  function showToast(text, type = 'success', autoHide = true) {
    toast.textContent = text;
    toast.classList.remove('toast-success', 'toast-error');
    if (type === 'success') toast.classList.add('toast-success');
    else if (type === 'error') toast.classList.add('toast-error');
    requestAnimationFrame(() => toast.classList.add('toast-visible'));
    clearTimeout(toastTimer);
    if (!autoHide) return;
    toastTimer = setTimeout(() => {
      toast.classList.remove('toast-visible');
    }, 2200);
  }

  // Accepts a channel id, an "@handle", or a full channel URL of either form.
  function classifyChannelInput(raw) {
    const value = raw.trim();
    const idInUrl = /\/channel\/(UC[\w-]{20,})/.exec(value);
    if (idInUrl) return { type: 'id', value: idInUrl[1] };

    // Handles can contain non-Latin characters (e.g. "@サンプルチャンネル名"), so
    // match everything up to the next URL delimiter/whitespace rather than \w.
    const handleInUrl = /\/(@[^/?#\s]+)/.exec(value);
    if (handleInUrl) return { type: 'handle', value: handleInUrl[1].toLowerCase() };

    if (/^UC[\w-]{20,}$/.test(value)) return { type: 'id', value };
    if (/^@[^\s/?#]+$/.test(value)) return { type: 'handle', value: value.toLowerCase() };

    return null;
  }

  // The row (excluding the one being dragged) whose vertical midpoint sits just
  // below the cursor — i.e. the row the dragged item should be inserted before.
  // null means "past the last row" (append to the end).
  function getDragAfterElement(container, y) {
    const rows = [...container.querySelectorAll('.filter-row:not(.dragging)')];
    let closest = { offset: Number.NEGATIVE_INFINITY, element: null };
    for (const row of rows) {
      const box = row.getBoundingClientRect();
      const offset = y - box.top - box.height / 2;
      if (offset < 0 && offset > closest.offset) {
        closest = { offset, element: row };
      }
    }
    return closest.element;
  }

  // Wire native HTML5 drag-and-drop reordering on a list. Listeners live on the
  // list element (not the rows), so they survive render()'s replaceChildren.
  // `persist(orderedIds)` writes the new order to storage; the resulting
  // storage.onChanged re-render reconciles the DOM.
  function enableListDnd(listEl, persist) {
    let dragging = null;

    listEl.addEventListener('dragstart', (e) => {
      const handle = e.target.closest('.drag-handle');
      if (!handle) return;
      dragging = handle.closest('.filter-row');
      if (!dragging) return;
      dragging.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', dragging.dataset.id || '');
    });

    listEl.addEventListener('dragover', (e) => {
      if (!dragging) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const after = getDragAfterElement(listEl, e.clientY);
      if (after == null) {
        listEl.appendChild(dragging);
      } else if (after !== dragging) {
        listEl.insertBefore(dragging, after);
      }
    });

    listEl.addEventListener('drop', (e) => {
      if (dragging) e.preventDefault();
    });

    listEl.addEventListener('dragend', async () => {
      if (!dragging) return;
      dragging.classList.remove('dragging');
      dragging = null;
      const orderedIds = [...listEl.querySelectorAll('.filter-row')].map((li) => li.dataset.id);
      currentData = await persist(orderedIds);
    });
  }

  async function init() {
    currentData = await getData();
    globalToggle.checked = !!currentData.enabled;
    globalStatus.textContent = currentData.enabled ? '有効' : '無効';
    enableListDnd(channelList, (ids) => reorderFilters(KIND.CHANNEL_ID, ids));
    enableListDnd(titleList, (ids) => reorderFilters(KIND.TITLE, ids));
    enableListDnd(whitelistList, (ids) => reorderWhitelist(ids));
    render();
  }

  globalToggle.addEventListener('change', async () => {
    currentData = await setGlobalEnabled(globalToggle.checked);
    globalStatus.textContent = currentData.enabled ? '有効' : '無効';
  });

  searchInput.addEventListener('input', () => {
    currentQuery = searchInput.value.trim().toLowerCase();
    render();
  });

  // Parse + resolve a channel from raw form input, disabling the given form's
  // input/submit while the (network) resolution runs. Shared by the channel
  // filter form and the whitelist form. Returns { id, handle, name } or null
  // (a toast is shown for the failure).
  async function resolveChannelFromForm(raw, input, form) {
    const parsed = classifyChannelInput(raw);
    if (!parsed) {
      showToast('チャンネルID・@ハンドル・チャンネルURLのいずれかで入力してください', 'error');
      return null;
    }

    const submitBtn = form.querySelector('button[type="submit"]');
    input.disabled = true;
    submitBtn.disabled = true;
    showToast('チャンネル情報を解決中...', 'neutral', false);

    let id;
    let handle;
    let name;

    if (parsed.type === 'id') {
      id = parsed.value;
      const meta = await resolveChannelMetaFromId(id);
      handle = meta.handle;
      name = meta.name;
    } else {
      handle = parsed.value;
      const meta = await resolveChannelMetaFromHandle(handle);
      id = meta.id;
      name = meta.name;
    }

    input.disabled = false;
    submitBtn.disabled = false;

    if (!id) {
      showToast('チャンネルIDを取得できませんでした', 'error');
      return null;
    }

    return { id, handle, name };
  }

  channelForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const raw = channelValue.value.trim();
    if (!raw) return;

    const resolved = await resolveChannelFromForm(raw, channelValue, channelForm);
    if (!resolved) return;

    const { id, handle, name } = resolved;
    const movedFromWhitelist = (currentData.whitelist || []).some(
      (w) => w.value.toLowerCase() === id.toLowerCase()
    );
    currentData = await addFilter(KIND.CHANNEL_ID, id, { handle, name });
    channelValue.value = '';
    render();
    showToast(
      movedFromWhitelist
        ? 'ホワイトリストから削除してチャンネルのフィルターに登録しました'
        : `追加しました (${name || handle || id})`
    );
  });

  whitelistForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const raw = whitelistValue.value.trim();
    if (!raw) return;

    const resolved = await resolveChannelFromForm(raw, whitelistValue, whitelistForm);
    if (!resolved) return;

    const { id, handle, name } = resolved;
    const movedFromFilter = (currentData.filters || []).some(
      (f) => f.kind === KIND.CHANNEL_ID && f.value.toLowerCase() === id.toLowerCase()
    );
    currentData = await addWhitelist(id, { handle, name });
    whitelistValue.value = '';
    render();
    showToast(
      movedFromFilter
        ? 'チャンネルのフィルターから削除してホワイトリストに登録しました'
        : `ホワイトリストに追加しました (${name || handle || id})`
    );
  });

  titleForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const value = titleValue.value.trim();
    if (!value) return;
    currentData = await addFilter(KIND.TITLE, value);
    titleValue.value = '';
    render();
  });

  exportBtn.addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(currentData, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'yt-quick-filter-backup.json';
    a.click();
    URL.revokeObjectURL(url);
    showToast('エクスポートしました');
  });

  importBtn.addEventListener('click', () => importFile.click());

  importFile.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (ev) => {
      try {
        const json = JSON.parse(ev.target.result);
        if (!Array.isArray(json.filters)) throw new Error('invalid');
        await setData(json);
        currentData = json;
        globalToggle.checked = !!currentData.enabled;
        globalStatus.textContent = currentData.enabled ? '有効' : '無効';
        render();
        showToast('インポートしました');
      } catch (err) {
        showToast('無効なバックアップファイルです', 'error');
      }
      importFile.value = '';
    };
    reader.readAsText(file);
  });

  chrome.storage.onChanged.addListener((changes) => {
    if (Object.hasOwn(changes, FilterStore.STORAGE_KEY)) {
      currentData = changes[FilterStore.STORAGE_KEY].newValue;
      globalToggle.checked = !!currentData.enabled;
      globalStatus.textContent = currentData.enabled ? '有効' : '無効';
      render();
    }
  });

  document.addEventListener('DOMContentLoaded', init);
})();
