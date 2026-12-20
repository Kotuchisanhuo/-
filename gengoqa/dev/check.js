// Development check only — the tool itself never uses Node. Usage: node dev/check.js
// 1. every script parses, 2. every i18n key used in the code exists in both locales, 3. the locales have the same keys,
// 4. every plugin under plugins/ follows plugins/README.md as far as a machine can tell (see checkPlugins below).
const fs = require('fs'), path = require('path'), cp = require('child_process'), vm = require('vm');
const root = path.join(__dirname, '..');
let bad = 0;
function syntax(file) {
  const r = cp.spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (r.status !== 0) { bad++; console.log('SYNTAX', path.relative(root, file), r.stderr); return false; }
  return true;
}
for (const f of ['core', 'models', 'worker', 'store', 'plugins', 'grid', 'app', 'i18n/ja', 'i18n/en']) syntax(path.join(root, 'js', f + '.js'));
const dict = {};
global.GQ = { i18n: { register: (code, name, d) => { dict[code] = d; } } };
require(path.join(root, 'js/i18n/ja.js'));
require(path.join(root, 'js/i18n/en.js'));
const src = ['js/app.js', 'js/plugins.js', 'index.html'].map(f => fs.readFileSync(path.join(root, f), 'utf8')).join('\n');
const used = new Set();
// any quoted string shaped like a key whose prefix is a known key group counts as "used"
const groups = new Set(Object.keys(dict.ja).map(k => k.split('.')[0]));
for (const m of src.matchAll(/['"]([a-z]+(?:\.[A-Za-z0-9]+)+)['"]/g)) if (groups.has(m[1].split('.')[0]) && !/\.(json|js|css|html|xlf|csv)$/.test(m[1])) used.add(m[1]);
for (const k of ['status.0', 'status.1', 'status.2', 'status.4', 'status.5', 'hp.0', 'hp.1', 'hp.2', 'save.dirty', 'save.saving', 'save.saved', 'save.error', 'upd.1', 'upd.2', 'upd.3']) used.add(k);   // built as 'prefix.' + value
for (const m of src.matchAll(/QA_TYPES = \[([^\]]+)\]/g)) for (const q of m[1].matchAll(/'(\w+)'/g)) used.add('qa.t.' + q[1]);
// keys plugins take from the host's own dictionary (api.t falls back to it)
const pluginUsed = new Set();
checkPlugins();
for (const k of pluginUsed) used.add(k);
for (const k of used) for (const l of ['ja', 'en']) if (dict[l][k] == null) { bad++; console.log('MISSING in ' + l + ':', k); }
for (const k of Object.keys(dict.ja)) if (dict.en[k] == null) { bad++; console.log('en lacks', k); }
for (const k of Object.keys(dict.en)) if (dict.ja[k] == null) { bad++; console.log('ja lacks', k); }
const unused = Object.keys(dict.ja).filter(k => !used.has(k));
console.log('keys: ' + Object.keys(dict.ja).length + ', unused: ' + (unused.join(', ') || 'none'));
console.log(bad ? 'FAILED (' + bad + ')' : 'OK');
process.exit(bad ? 1 : 0);

// ---------------------------------------------------------------- plugins
// What is checked: files parse; plugins/plugins.js names files that exist; register() gets a valid definition
// (id = folder name, apiVersion 1, ja + en for every name and for i18n); no internal GQ objects, eval, modules,
// network, own storage or writes to translations in the source; every check's setup/run, run on sample text in an
// empty context, neither throws nor reaches for anything outside itself. Worker tasks are only compiled: what they
// touch outside themselves shows when they run.
function checkPlugins() {
  const pdir = path.join(root, 'plugins');
  if (!fs.existsSync(pdir)) return;
  const files = [];
  (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.js$/.test(e.name)) files.push(p); } })(pdir);
  files.forEach(syntax);
  function fail(where, msg) { bad++; console.log('PLUGIN ' + where + ': ' + msg); }

  // the list
  const listFile = path.join(pdir, 'plugins.js');
  if (fs.existsSync(listFile)) {
    let paths = null;
    try { vm.runInNewContext(fs.readFileSync(listFile, 'utf8'), { GQ: { plugin: { load: (p) => { paths = p; } } } }); } catch (e) { fail('plugins.js', e.message); }
    if (!Array.isArray(paths)) fail('plugins.js', 'does not call GQ.plugin.load([...])');
    else for (const p of paths) if (!fs.existsSync(path.join(pdir, p))) fail('plugins.js', 'listed file not found: ' + p);
  }

  // the tag pattern the worker gives setup()
  const wsb = { window: { GQ: {} } };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'js/worker.js'), 'utf8'), wsb);
  const TAG_SRC = wsb.window.GQ.wk.TAG_SRC;
  const SAMPLES = [['Hello (world) 1, 2.5 <b>bold</b> {0}', 'こんにちは（世界）1、2.5 <b>太字</b> {0}'], ['Click OK.', 'OK をクリック。'],
    ['', 'x'], ['Text', ''], ['A  B\n', 'A  B\n']];
  const FORBID = [[/\bGQ\.(?!plugin\.register\b)[A-Za-z_$]/, 'uses GengoQA internals (only GQ.plugin.register and api are allowed)'],
    [/\beval\s*\(|\bnew\s+Function\b/, 'eval / new Function'], [/^\s*(?:import|export)\s/m, 'ES module syntax'], [/\bimport\s*\(/, 'dynamic import'],
    [/\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon/, 'network access'], [/\blocalStorage\b|\bindexedDB\b|\bsessionStorage\b/, 'own storage (use api.settings / api.projectData)'],
    [/\.tgt\s*(?:\[[^\]]*\])?\s*=(?!=)/, 'writes a translation']];
  const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
  function names(where, v) { if (!v || typeof v !== 'object' || !v.ja || !v.en) fail(where, 'needs { ja, en }'); }
  function fnSource(fn) {
    const s = Function.prototype.toString.call(fn);
    return /^(?:function\b|async\b|\(|[A-Za-z_$][\w$]*\s*=>)/.test(s) ? s : 'function ' + s.replace(/^[A-Za-z_$][\w$]*\s*/, '');
  }

  for (const file of files) {
    const rel = path.relative(pdir, file).replace(/\\/g, '/');
    if (rel === 'plugins.js' || !/(^|\/)plugin\.js$/.test(rel)) continue;
    const text = fs.readFileSync(file, 'utf8');
    for (const [re, msg] of FORBID) if (re.test(text)) fail(rel, msg);
    const defs = [];
    try {
      vm.runInNewContext(text, { GQ: { plugin: { register: (d) => defs.push(d) } }, console });
    } catch (e) { fail(rel, 'throws while loading: ' + e.message); continue; }
    if (defs.length !== 1) { fail(rel, 'calls GQ.plugin.register ' + defs.length + ' times (must be once)'); continue; }
    const d = defs[0], folder = rel.split('/').slice(-2, -1)[0];
    if (!ID_RE.test(d.id || '')) fail(rel, 'invalid id ' + d.id);
    if (folder !== '_template' && folder !== d.id) fail(rel, 'id "' + d.id + '" differs from the folder name "' + folder + '"');
    if (d.apiVersion !== 1) fail(rel, 'apiVersion must be 1');
    names(rel + ' name', d.name);
    if (d.description) names(rel + ' description', d.description);
    const pd = d.i18n || {};
    if (d.i18n) {
      if (!pd.ja || !pd.en) fail(rel, 'i18n needs ja and en');
      else {
        for (const k of Object.keys(pd.ja)) if (pd.en[k] == null) fail(rel, 'i18n en lacks ' + k);
        for (const k of Object.keys(pd.en)) if (pd.ja[k] == null) fail(rel, 'i18n ja lacks ' + k);
      }
    }
    // api.t('key') / t('key') with a literal key: the plugin's own words or the host's
    for (const m of text.matchAll(/\bt\(\s*'([A-Za-z0-9_.]+)'/g)) {
      const k = m[1];
      if (pd.ja && pd.ja[k] != null) continue;
      if (dict.ja[k] != null) { pluginUsed.add(k); continue; }
      fail(rel, 'text key not found in the plugin or in GengoQA: ' + k);
    }
    const u = d.ui || {};
    for (const slot of ['homeRibbon', 'overviewRibbon']) (u[slot] || []).forEach((b, k) => { names(rel + ' ui.' + slot + '[' + k + '].name', b.name); if (typeof b.onClick !== 'function') fail(rel, 'ui.' + slot + '[' + k + '] has no onClick'); });
    if (u.settingsTab && typeof u.settingsTab.render !== 'function') fail(rel, 'ui.settingsTab has no render');
    if (u.editorPane) { names(rel + ' ui.editorPane.name', u.editorPane.name); if (typeof u.editorPane.render !== 'function') fail(rel, 'ui.editorPane has no render'); }
    for (const h of Object.keys(d.hooks || {})) if (['project:open', 'project:close', 'qa:done', 'segment:activate', 'review:status', 'issue:change'].indexOf(h) < 0) fail(rel, 'unknown hook ' + h);

    // checks: run on samples in an empty context, as the worker would
    for (const c of d.checks || []) {
      const where = rel + ' check ' + c.id;
      names(where + ' name', c.name);
      const box = vm.createContext({});
      let setup = null, run = null;
      try {
        if (c.setup) setup = vm.runInContext('(' + fnSource(c.setup) + ')', box);
        run = vm.runInContext('(' + fnSource(c.run) + ')', box);
      } catch (e) { fail(where, 'does not compile on its own: ' + e.message); continue; }
      try {
        const ctx = setup ? setup({ srcLang: 'en', tgtLang: 'ja', glossary: [{ s: 'OK', t: 'OK' }], tagPattern: TAG_SRC }) || {} : {};
        SAMPLES.forEach(([s, t], i) => {
          const v = run(s, t, ctx, { index: i, key: 'k' + i, note: '' });
          const list = v == null || v === false ? [] : Array.isArray(v) ? v : [v];
          for (const x of list) if (x != null && typeof x !== 'string' && x !== true && x !== false) fail(where, 'returns ' + typeof x + ' (must be a string, an array of strings or null)');
        });
      } catch (e) { fail(where, (e instanceof ReferenceError || /is not defined/.test(e.message) ? 'uses something outside itself: ' : 'throws on sample text: ') + e.message); }
    }
    for (const k of Object.keys(d.workers || {})) {
      try { vm.runInContext('(' + fnSource(d.workers[k]) + ')', vm.createContext({})); } catch (e) { fail(rel + ' worker ' + k, 'does not compile on its own: ' + e.message); }
    }
  }
}
