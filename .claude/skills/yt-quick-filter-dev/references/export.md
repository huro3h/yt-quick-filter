# Export to a fixed file

When touching the export to a fixed file.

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
