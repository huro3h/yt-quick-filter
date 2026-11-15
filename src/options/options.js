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
  const exportDir = $('export-dir');
  const exportName = $('export-name');
  const exportChange = $('export-change');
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

  // The row whose vertical midpoint sits just below the cursor — i.e. the row
  // the dragged item should be inserted before. null means "past the last row"
  // (append to the end). The dragged row itself is a candidate too, so dropping
  // it back on itself draws the line at its own top or bottom edge.
  function getDragAfterElement(container, y) {
    const rows = [...container.querySelectorAll('.filter-row')];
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

  // Draw the drop indicator just before `after` (or after the last row when
  // null). It's absolutely positioned inside the list, and prepended rather
  // than appended so `.filter-row:last-child` keeps matching the real last row.
  function showDropLine(container, line, after) {
    const rows = [...container.querySelectorAll('.filter-row')];
    if (!rows.length) return;
    const last = rows[rows.length - 1];
    const y = after ? after.offsetTop : last.offsetTop + last.offsetHeight;
    line.style.top = `${y}px`;
    if (!line.isConnected) container.prepend(line);
  }

  // Auto-scroll while dragging near an edge. The browser's own drag autoscroll
  // only kicks in within a few pixels of the edge and is slow, so use a wider
  // band that speeds up the closer the cursor gets to the edge.
  const AUTO_SCROLL_ZONE = 64; // px from the edge where scrolling starts
  const AUTO_SCROLL_MAX_SPEED = 18; // px per frame at the very edge

  function autoScrollSpeed(y, top, bottom) {
    if (y < top + AUTO_SCROLL_ZONE) {
      return -AUTO_SCROLL_MAX_SPEED * Math.min(1, (top + AUTO_SCROLL_ZONE - y) / AUTO_SCROLL_ZONE);
    }
    if (y > bottom - AUTO_SCROLL_ZONE) {
      return AUTO_SCROLL_MAX_SPEED * Math.min(1, (y - (bottom - AUTO_SCROLL_ZONE)) / AUTO_SCROLL_ZONE);
    }
    return 0;
  }

  // Wire native HTML5 drag-and-drop reordering on a list. Listeners live on the
  // list element (not the rows), so they survive render()'s replaceChildren.
  // Rows stay put while dragging; a line shows where the row will land, and
  // the order only changes on drop. `persist(orderedIds)` writes the new order
  // to storage; the resulting storage.onChanged re-render reconciles the DOM.
  function enableListDnd(listEl, persist) {
    let dragging = null;
    let dropBefore = null; // the line sits before this row; null = at the end
    let dropped = false;
    // For auto-scroll. Tracked on the whole document so it keeps working while
    // the cursor is outside the list (e.g. over a heading).
    let pointerY = null;
    let lastDragoverAt = 0;
    let scrollFrame = 0;

    const line = document.createElement('li');
    line.className = 'drop-line';
    line.setAttribute('aria-hidden', 'true');

    function autoScrollStep() {
      scrollFrame = 0;
      if (!dragging) return;
      // dragover keeps firing every few tens of ms even when the cursor is
      // still; if it stops, the cursor has left the window.
      if (pointerY != null && performance.now() - lastDragoverAt < 200) {
        // The column lists scroll on their own; the page scrolls as a whole.
        // Scroll the list first when it can, then the page.
        const page = document.scrollingElement;
        const box = listEl.getBoundingClientRect();
        const targets = [
          [listEl, autoScrollSpeed(pointerY, box.top, box.bottom)],
          [page, autoScrollSpeed(pointerY, 0, window.innerHeight)],
        ];
        for (const [scroller, speed] of targets) {
          if (speed === 0) continue;
          const before = scroller.scrollTop;
          scroller.scrollTop += speed;
          if (scroller.scrollTop === before) continue;
          // Rows slide under the cursor, so redraw the line to follow them.
          if (line.isConnected) {
            dropBefore = getDragAfterElement(listEl, pointerY);
            showDropLine(listEl, line, dropBefore);
          }
          break;
        }
      }
      scrollFrame = requestAnimationFrame(autoScrollStep);
    }

    document.addEventListener('dragover', (e) => {
      if (!dragging) return;
      pointerY = e.clientY;
      lastDragoverAt = performance.now();
    });

    listEl.addEventListener('dragstart', (e) => {
      const handle = e.target.closest('.drag-handle');
      if (!handle) return;
      dragging = handle.closest('.filter-row');
      if (!dragging) return;
      dropBefore = dragging.nextElementSibling;
      dropped = false;
      pointerY = null;
      dragging.classList.add('dragging');
      if (!scrollFrame) scrollFrame = requestAnimationFrame(autoScrollStep);
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', dragging.dataset.id || '');
    });

    listEl.addEventListener('dragover', (e) => {
      if (!dragging) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      dropBefore = getDragAfterElement(listEl, e.clientY);
      showDropLine(listEl, line, dropBefore);
    });

    // Hide the line once the cursor leaves the list (dropping there is a
    // no-op). dragleave also fires when crossing child elements, so ignore it
    // while the cursor is still inside the list.
    listEl.addEventListener('dragleave', (e) => {
      if (!dragging || listEl.contains(e.relatedTarget)) return;
      line.remove();
    });

    listEl.addEventListener('drop', (e) => {
      if (!dragging) return;
      e.preventDefault();
      dropped = true;
    });

    // Releasing outside the list or cancelling with Esc never fires drop, so
    // the order stays as it was.
    listEl.addEventListener('dragend', async () => {
      if (!dragging) return;
      cancelAnimationFrame(scrollFrame);
      scrollFrame = 0;
      line.remove();
      dragging.classList.remove('dragging');
      const moved = dragging;
      dragging = null;
      if (!dropped || dropBefore === moved || dropBefore === moved.nextElementSibling) return;
      if (dropBefore == null) listEl.appendChild(moved);
      else listEl.insertBefore(moved, dropBefore);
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

  // 書き出し先は、初回に選んだフォルダの中の、欄で決めたファイル名のファイル(exportFile.js)。
  // フォルダは名前しか分からない(フルパスは拡張機能から見えない)
  async function showExportTarget() {
    exportName.value = await ExportFile.loadFileName();
    if (!ExportFile.canPickFolder) {
      exportDir.textContent = 'ダウンロードフォルダ(このブラウザはフォルダを選べません)';
      exportChange.hidden = true;
      return;
    }
    const dir = await ExportFile.loadExportDir();
    exportDir.textContent = dir ? dir.name : '(フォルダは初回に選びます)';
  }

  // オブジェクトのキーを名前順に並べ直す(配列の並びはそのまま)。storage から読み直した値はキーが名前順、
  // この画面で足したばかりの値は足した順になるので、そろえないと同じ設定でも書き出すたびに差分が出る
  function sortKeys(value) {
    if (Array.isArray(value)) return value.map(sortKeys);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, sortKeys(value[k])]));
  }

  async function exportData(chooseDir) {
    // 欄を書き換えたままボタンを押したときも、その名前で書き出す
    try {
      exportName.value = await ExportFile.saveFileName(exportName.value);
    } catch (e) {
      showToast(e.message, 'error');
      return;
    }
    let result;
    try {
      result = await ExportFile.exportToFile(`${JSON.stringify(sortKeys(currentData), null, 2)}\n`, { chooseDir });
    } catch (e) {
      showToast('エクスポートできませんでした。「フォルダを変更」から書き出し先を選び直してください', 'error');
      return;
    }
    if (!result) return; // ダイアログを閉じた
    await showExportTarget();
    showToast(`${result.path} にエクスポートしました`);
  }

  // ファイル名は欄から離れたとき・Enter で覚える。使えない名前なら覚えている名前に戻す
  exportName.addEventListener('change', async () => {
    try {
      exportName.value = await ExportFile.saveFileName(exportName.value);
    } catch (e) {
      showToast(e.message, 'error');
      exportName.value = await ExportFile.loadFileName();
    }
  });
  exportName.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) exportName.blur();
  });

  exportBtn.addEventListener('click', () => exportData(false));
  exportChange.addEventListener('click', () => exportData(true));
  showExportTarget();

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
