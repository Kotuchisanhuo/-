# GengoQA

A local LQA (linguistic quality assurance) tool for reviewing bilingual files, modelled on Memsource (review editor) and memoQ (dashboard, project home, import). The user writes in Chinese; the UI is Japanese.

## Hard constraints

- **Review only — translations are never edited.** The tool exists to check whether a translation has errors and to score it. Do not add any way to change target text (a target-editing feature was built once and removed at the user's request). Review status is changed from the keyboard (keys without Ctrl/Alt work whenever the cursor is not in a text field). Default keys: 1 = OK, 2 = NG, 3 = 要確認, 4 = 対象外 (each moves to the next segment), 0 = 未確認; also Ctrl+Enter = OK, Shift+Enter = NG, Ctrl+Shift+Enter = 未確認. The user can rebind every editor command (⌨ in the top bar); the commands and defaults are `KEY_ACTS` in `js/app.js` — add new editor shortcuts there, never as a hard-coded key.
- **Statuses, severities and error categories follow FlowDesk**, the user’s progress-management tool that GengoQA feeds (see below): statuses 未確認 / OK / NG / 要確認 / 対象外 (stored as 0, 1, 2, 4, 5; keys 0, 1, 2, 3, 4), severities S / A / B / Q / V / 意見, and the default model’s categories 誤訳 / 誤字脱字 / 不統一 / 仕様確認 / 作成基準. The default penalty points (S 10, A 5, B 1, others 0) were a guess by Claude; FlowDesk itself only uses counts.
- **Plain HTML + CSS + JavaScript only**, opened by double-clicking `index.html` in Edge/Chrome from `file://`. No build step, no npm packages, no CDN links, no exe, no server. The tool must run on a locked-down company PC with nothing installed.
- **No network access.** `index.html` carries a CSP with `connect-src 'none'`. Never add `fetch`, XHR, WebSocket, external fonts or images.
- **`file://` rules:** scripts are classic `<script src>` tags in dependency order (no ES modules, no `import`). Web Workers must be created from a Blob URL — that is why the whole worker lives in one self-contained function (`GQ.workerBody` in `js/worker.js`) that references nothing outside itself.
- **Must stay fast with ~200,000 segments.** Never render all rows, never loop over all segments on a per-keystroke or per-scroll path, keep per-segment data in typed arrays, and keep `review.json` small because it is rewritten on every autosave (large static data belongs in the `seg_*.json` files).
- **All UI text goes through i18n** (`GQ.t('key')` or `data-i18n` attributes) with entries in both `js/i18n/ja.js` and `js/i18n/en.js`. Japanese wording follows memoQ for management screens and Memsource for the editor; QA warning names and descriptions follow Memsource’s QA panel (worded in `qaMsg` in `js/app.js` — the text the check itself stores is data and is what “ignore” remembers, so do not reword it there).

## Layout

| File | Role |
|---|---|
| `index.html` | Static shell of all views, CSP, script order |
| `js/core.js` | `GQ` namespace, event bus, i18n engine, text rendering (tags / highlights / marks), diff |
| `js/models.js` | Built-in LQA models and scoring helpers |
| `js/worker.js` | Parsers (XLIFF 1.2/2.0, mxliff, mqxliff, sdlxliff, TMX, CSV/TSV, XLSX) and QA checks; also runnable on the main thread |
| `js/store.js` | Storage backends (folder / IndexedDB), in-memory project `GQ.P`, autosave, re-import, statistics |
| `js/grid.js` | Virtual-scrolling grid with variable row heights |
| `js/app.js` | All screens and interaction |
| `js/plugins.js` | Plugin host: loads `plugins/plugins.js`, `GQ.plugin.register`, the `api` object plugins get, plugin checks/tasks for the worker |
| `plugins/plugins.js` | The list of plugins to load (the user edits it) |
| `plugins/README.md` | The plugin rules and API (apiVersion 1) — the contract with plugin authors; keep it in step with `js/plugins.js` |
| `plugins/flowdesk/` | FlowDesk integration, as a plugin: connection, choosing a language row, building and writing the daily file |
| `plugins/_template/`, `plugins/_examples/` | Template and example plugins (not loaded unless listed) |
| `css/app.css` | Styling, light + dark |

Editor columns: built-in ones are `COLS` in `js/app.js`; on top of those come columns read from the files (`P.extNames` / `P.ext`, from `seg_*.json` `ext`) and custom columns the reviewer fills in (`meta.customCols`, values in `P.cx` / `review.json` `cx`). Custom columns hold reviewer data only — they are never a way to change the translation.
| `docs/DATA_FORMAT.md` | On-disk data format — update it whenever a stored field changes |

## FlowDesk integration

FlowDesk lives in its own folder `flowdesk-local-web` on the user’s PC (the exact path is in Claude’s project memory; in the GitHub repo it sits next to GengoQA) (the user’s own tool, a local web app with a PowerShell server). Read its `docs\exchange\` before changing anything in `plugins/flowdesk/plugin.js`: that guide is the contract. The plugin uses only the plugin `api` (it is the reference plugin for other authors), so anything it needs from GengoQA goes into `js/plugins.js` and `plugins/README.md` first.

- Files only: GengoQA reads `<data folder>\_Export\structure.json` and writes one `*.json` per day into the folder that file names (`importFolders.daily`). It never creates folders there and touches nothing else.
- One GengoQA project = one FlowDesk language row (`meta.plugins.flowdesk.rowId`); rows are identified by id, never by name.
- Only base values are written (progress, counts). Every count key must be a `Count` field of FlowDesk’s `LanguageRow`; the six of `bugS bugA bugB bugQ bugV opinionCount` go together or not at all.
- To validate a change, let FlowDesk’s own importer read a file GengoQA produced: dot-source FlowDesk’s `lib/store.ps1`, `Initialize-Store` a throw-away folder (as its `tests/store.ps1` does), then `Invoke-ExchangeImport`. Never point it at the user’s real data folder.

## Plugins

- Plugins are classic scripts in `plugins/<id>/plugin.js`, listed in `plugins/plugins.js`; they call `GQ.plugin.register({...})` once. The rules for authors are in `plugins/README.md`; when the API changes, update it and keep `apiVersion` 1 unless something is removed or changes meaning.
- Plugins never get a way to change a translation (the review-only rule applies to them too) and never get network access.
- Plugin `checks`/`workers` functions are appended to the Blob worker as source text (`GQ.plugin.workerSource()`), so they must be self-contained; the main-thread fallback gets the real functions.
- Built-in screens must not call a plugin directly: plugins come in only through the `ui` slots (`homeRibbon`, `overviewRibbon`, `overviewInfo`, `settingsTab`, `editorPane`) and `hooks`.

## Checking changes

Node and Python exist on this dev machine and may be used for checks only, never by the tool itself.

- `node dev/check.js` — every script parses, every i18n key used in the code exists in both locales, and every plugin under `plugins/` follows `plugins/README.md` as far as a machine can tell (checks are run on sample text in an empty context). `dev/` is for development only and is not needed to run the tool.
- The Browser pane shows `file://` pages as static snapshots, so preview through the dev server in `.claude/launch.json` (`gengoqa-dev`, port 8765, sends `Cache-Control: no-store`).
- File pickers cannot be automated. Drive imports from page JavaScript instead: `GQ.app.importFiles([new File([...], 'x.xlf')])`, then click `#impOk`; re-import with `GQ.app.reimportFile(docIndex, file)`, then click `#riOk`.
- After touching the grid, filters, import, save or re-import paths, re-test with a generated 200,000-segment XLIFF and look at timings.
- After touching anything that could behave differently on `file://` (CSP, workers, storage), re-test the real `index.html` in Edge from a `file://` URL.
