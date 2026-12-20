/* GengoQA plugin host.
   A plugin is a classic script in plugins/<id>/ that calls GQ.plugin.register({...}) once. plugins/plugins.js
   (the list the user edits) calls GQ.plugin.load([...]) with the files to load, in order. file:// cannot list a
   folder and the CSP forbids eval and blob scripts, so this list is the only way plugins get in.
   The rules for plugin authors are in plugins/README.md; this file is what enforces and serves them:
     - plugins see GengoQA only through the api object made here (read-only views, no way to change a translation)
     - check / importer / worker functions are copied into the Blob worker as source text (workerSource), so they
       must not use anything outside themselves
     - everything a plugin runs is wrapped: an error is recorded on the plugin and shown in the plugin list. */
(function (GQ) {
  'use strict';
  var API_VERSION = 1, LOAD_TIMEOUT = 5000, DATA_MAX = 65536;
  var ID_RE = /^[a-z0-9][a-z0-9-]*$/, SUB_RE = /^[A-Za-z0-9_-]+$/;
  var recs = [], byId = {}, loadErrors = [], current = null, loadCalled = false, resolveReady;
  var plugin = GQ.plugin = { apiVersion: API_VERSION };
  plugin.ready = new Promise(function (res) { resolveReady = res; });

  // ---------- enabled / disabled (per PC) ----------
  var OFF_KEY = 'gq.plugins.off';
  function offSet() {
    try { return JSON.parse(localStorage.getItem(OFF_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  plugin.isEnabled = function (id) { return !offSet()[id]; };
  plugin.setEnabled = function (id, on) {
    var o = offSet();
    if (on) delete o[id]; else o[id] = 1;
    try { localStorage.setItem(OFF_KEY, JSON.stringify(o)); } catch (e) { /* storage disabled: lasts for this session only */ }
  };

  // ---------- loading ----------
  // paths are relative to plugins/, e.g. 'flowdesk/plugin.js'
  plugin.load = function (paths) {
    loadCalled = true;
    var chain = Promise.resolve();
    (paths || []).forEach(function (p) {
      chain = chain.then(function () { return loadOne(String(p)); });
    });
    chain.then(finishLoading, finishLoading);
  };
  function loadOne(path) {
    return new Promise(function (res) {
      if (!/^[\w.\/-]+\.js$/.test(path) || /\.\./.test(path)) { loadErrors.push({ path: path, error: 'invalid path' }); res(); return; }
      var s = document.createElement('script'), done = false;
      function end(err) {
        if (done) return;
        done = true; clearTimeout(timer); current = null;
        if (err) loadErrors.push({ path: path, error: err });
        res();
      }
      var timer = setTimeout(function () { end('timeout'); }, LOAD_TIMEOUT);
      current = path;
      s.src = 'plugins/' + path;
      s.onload = function () { end(null); };
      s.onerror = function () { end('file not found'); };
      document.head.appendChild(s);
    });
  }
  // a plugin file that throws while it runs still "loads"; the error event says which file it was
  window.addEventListener('error', function (e) {
    if (!current || !e.filename || e.filename.indexOf('plugins/' + current) < 0) return;
    var r = recs.filter(function (x) { return x.path === current; })[0];
    var msg = (e.message || 'error') + (e.lineno ? ' (line ' + e.lineno + ')' : '');
    if (r) fault(r, msg); else loadErrors.push({ path: current, error: msg });
  });
  function finishLoading() {
    recs.forEach(function (r) { if (r.on) wireHooks(r); });
    migrateSettings().then(function () { resolveReady(); }, function () { resolveReady(); });
  }
  // plugins/plugins.js missing, or it never called load(): no plugins
  document.addEventListener('DOMContentLoaded', function () { if (!loadCalled) finishLoading(); });

  // ---------- registration ----------
  function L(v) { return GQ.L(v); }
  function hasName(v) { return !!v && (typeof v === 'string' || !!(v.ja || v.en)); }
  function verLess(a, b) {           // 'x.y.z' < 'x.y.z'
    var x = String(a).split('.'), y = String(b).split('.');
    for (var i = 0; i < 3; i++) { var d = (parseInt(x[i], 10) || 0) - (parseInt(y[i], 10) || 0); if (d) return d < 0; }
    return false;
  }
  function fault(r, msg) {
    if (r.errors.length < 20) r.errors.push(String(msg));
    if (r.status === 'ok') r.status = 'error';
    console.warn('[plugin ' + r.id + ']', msg);
  }
  function fnSource(fn) {
    // method shorthand ("run(a) {…}") is not an expression: make it one
    var s = Function.prototype.toString.call(fn);
    if (/^(?:function\b|async\b|\(|[A-Za-z_$][\w$]*\s*=>)/.test(s)) return s;
    return 'function ' + s.replace(/^[A-Za-z_$][\w$]*\s*/, '');
  }
  plugin.register = function (def) {
    var path = current || '', r;
    function reject(msg) {
      loadErrors.push({ path: path, id: def && def.id, error: msg });
      console.warn('[plugin ' + ((def && def.id) || path) + ']', msg);
    }
    if (!def || typeof def !== 'object') return reject('register() needs an object');
    if (!ID_RE.test(def.id || '')) return reject('invalid id: ' + def.id);
    if (byId[def.id]) return reject('duplicate id: ' + def.id);
    if (def.apiVersion !== API_VERSION) return reject('unsupported apiVersion: ' + def.apiVersion + ' (this GengoQA: ' + API_VERSION + ')');
    if (!hasName(def.name)) return reject('name is missing');
    if (def.minHost && verLess(GQ.version, def.minHost)) return reject('needs GengoQA ' + def.minHost + ' or later (this: ' + GQ.version + ')');
    r = { id: def.id, def: def, path: path, on: plugin.isEnabled(def.id), status: 'ok', errors: [], checks: [], workers: {}, qaStats: null };
    if (!r.on) r.status = 'off';
    try {
      (def.checks || []).forEach(function (c) {
        if (!c || !SUB_RE.test(c.id || '')) throw new Error('check with an invalid id: ' + (c && c.id));
        if (typeof c.run !== 'function') throw new Error('check ' + c.id + ': run is not a function');
        if (c.setup != null && typeof c.setup !== 'function') throw new Error('check ' + c.id + ': setup is not a function');
        if (!hasName(c.name)) throw new Error('check ' + c.id + ': name is missing');
        r.checks.push({ type: 'p:' + def.id + '.' + c.id, def: c, plugin: r });
      });
      Object.keys(def.workers || {}).forEach(function (k) {
        if (!SUB_RE.test(k) || typeof def.workers[k] !== 'function') throw new Error('invalid worker: ' + k);
        r.workers[k] = 'p:' + def.id + '.' + k;
      });
      if (def.css != null && typeof def.css !== 'string') throw new Error('css must be a string');
    } catch (e) { return reject(e.message); }
    recs.push(r); byId[r.id] = r;
    if (!r.on) return;
    // the main-thread copy of the worker (used when Workers are unavailable) gets the real functions
    r.checks.forEach(function (c) { GQ.wk.plug.push({ type: c.type, setup: c.def.setup || null, run: c.def.run }); });
    Object.keys(r.workers).forEach(function (k) { GQ.wk.ptask[r.workers[k]] = def.workers[k]; });
    if (def.css) {
      var st = document.createElement('style');
      st.setAttribute('data-plugin', r.id);
      st.textContent = def.css;
      document.head.appendChild(st);
    }
  };

  // ---------- queries used by the host ----------
  plugin.list = function () { return recs.slice(); };
  plugin.loadErrors = function () { return loadErrors.slice(); };
  plugin.active = function () { return recs.filter(function (r) { return r.on; }); };
  plugin.get = function (id) { return byId[id] || null; };
  function allChecks() { var out = []; plugin.active().forEach(function (r) { out = out.concat(r.checks); }); return out; }
  plugin.checks = allChecks;
  function checkByType(type) { var c = allChecks().filter(function (x) { return x.type === type; })[0]; return c || null; }
  plugin.checkName = function (type) { var c = checkByType(type); return c ? L(c.def.name) : ''; };
  plugin.checkCats = function (type) { var c = checkByType(type); return c && c.def.categories || null; };
  plugin.langOk = function (c, meta) {
    var w = c.def.when || {};
    try {
      if (w.src && !new RegExp(w.src, 'i').test(meta.srcLang || '')) return false;
      if (w.tgt && !new RegExp(w.tgt, 'i').test(meta.tgtLang || '')) return false;
    } catch (e) { return true; }
    return true;
  };
  // checks that were never switched on or off in this project take their default
  plugin.fillQaDefaults = function (qa) {
    allChecks().forEach(function (c) { if (qa[c.type] === undefined) qa[c.type] = c.def.defaultOn !== false; });
  };
  // the plugin checks to run in this project
  plugin.qaTypes = function (meta) {
    return allChecks().filter(function (c) { return meta.qa[c.type] && plugin.langOk(c, meta); }).map(function (c) { return c.type; });
  };
  // what runQa reported per plugin check: { type: { ms, n, err, capped } }
  var qaErrs = [];
  plugin.lastQaErrors = function () { return qaErrs.slice(); };
  plugin.noteQa = function (stats) {
    qaErrs = [];
    if (!stats) return;
    Object.keys(stats).forEach(function (type) {
      var c = checkByType(type);
      if (!c) return;
      var r = c.plugin;
      (r.qaStats || (r.qaStats = {}))[type] = stats[type];
      if (stats[type].err) { fault(r, L(c.def.name) + ': ' + stats[type].err); qaErrs.push(L(c.def.name)); }
    });
  };
  // source text appended to the Blob worker after GQ.workerBody
  plugin.workerSource = function () {
    var out = [];
    plugin.active().forEach(function (r) {
      r.checks.forEach(function (c) {
        out.push('S.plug.push({type:' + JSON.stringify(c.type) + ',setup:' + (c.def.setup ? '(' + fnSource(c.def.setup) + ')' : 'null') +
          ',run:(' + fnSource(c.def.run) + ')});');
      });
      Object.keys(r.workers).forEach(function (k) { out.push('S.ptask[' + JSON.stringify(r.workers[k]) + ']=(' + fnSource(r.def.workers[k]) + ');'); });
    });
    // one try per plugin would be nicer, but a syntax error stops the whole script anyway; the host then falls back to the main thread
    return out.join('\n');
  };

  // ---------- calling into plugins safely ----------
  function call(r, fn, args) {
    try {
      var v = fn.apply(null, args);
      if (v && typeof v.then === 'function') v.then(null, function (e) { fault(r, (e && e.message) || e); });
      return v;
    } catch (e) { fault(r, (e && e.message) || e); return undefined; }
  }
  plugin.call = call;
  // UI contributions: [{ plugin, item }]
  plugin.ui = function (slot) {
    var out = [];
    plugin.active().forEach(function (r) {
      var u = r.def.ui || {}, v = u[slot];
      if (!v) return;
      if (Array.isArray(v)) v.forEach(function (it) { out.push({ plugin: r, item: it }); });
      else out.push({ plugin: r, item: v });
    });
    return out;
  };

  // ---------- hooks ----------
  var HOOKS = { 'project:open': 'open', 'project:close': 'close', 'qa:done': 'qa', 'segment:activate': 'cursor', 'review:status': 'status', 'issue:change': 'issues' };
  function wireHooks(r) {
    var h = r.def.hooks || {};
    Object.keys(h).forEach(function (name) {
      var ev = HOOKS[name];
      if (!ev || typeof h[name] !== 'function') { fault(r, 'unknown hook: ' + name); return; }
      GQ.on(ev, function (a, b) {
        if (ev === 'qa' && !(GQ.P && GQ.P.qa)) return;
        if (ev !== 'close' && !GQ.P) return;
        var api = apiFor(r);
        if (ev === 'qa') call(r, h[name], [api, { count: GQ.P.qa.seg.length, ms: GQ.P.qa.ms }]);
        else if (ev === 'cursor' || ev === 'issues') call(r, h[name], [api, a]);
        else if (ev === 'status') call(r, h[name], [api, a, b]);
        else call(r, h[name], [api]);
      });
    });
  }

  // ---------- the api object ----------
  var apis = {};
  function apiFor(r) { return apis[r.id] || (apis[r.id] = makeApi(r)); }
  plugin.api = function (id) { var r = byId[id]; return r ? apiFor(r) : null; };

  function copyIssue(i, is) {
    return { seg: i, id: is.id, sev: is.sev, cat: is.cat, sub: is.sub || '', comment: is.c || '', side: is.side, quote: is.q || '',
      resolved: !!is.r, hp: is.hp || 0, at: is.at };
  }
  function makeApi(r) {
    var dict = r.def.i18n || {}, ui = function () { return GQ.ui; }, proj = GQ.proj;
    function need() { if (!GQ.P) throw new Error('no project is open'); return GQ.P; }
    function setKey(k) { return 'pl.' + r.id + '.' + k; }
    var api = {
      id: r.id,
      hostVersion: GQ.version,
      // ---- text
      t: function (key, p) {
        var lang = GQ.i18n.lang(), d = dict[lang] && dict[lang][key] != null ? dict[lang] : dict.en && dict.en[key] != null ? dict.en : null;
        if (!d) return GQ.t(key, p);          // the host's own common words (common.*, status.* …)
        var s = String(d[key]);
        return p ? s.replace(/\{(\w+)\}/g, function (m, k) { return p[k] != null ? p[k] : m; }) : s;
      },
      lang: function () { return GQ.i18n.lang(); },
      L: L, esc: GQ.esc, fmt: GQ.fmt, fmtDate: GQ.fmtDate,
      // ---- the open project (read only)
      project: function () {
        var P = GQ.P;
        return P ? { id: P.meta.id, name: P.meta.name, srcLang: P.meta.srcLang, tgtLang: P.meta.tgtLang, created: P.meta.created, segments: P.n,
          files: P.meta.files.map(function (f) { return { id: f.id, name: f.name, count: f.count }; }) } : null;
      },
      count: function () { return GQ.P ? GQ.P.n : 0; },
      segment: function (i) {
        var P = need();
        if (!(i >= 0 && i < P.n)) return null;
        return { index: i, src: P.src[i], tgt: P.tgt[i], key: P.key[i] || '', note: P.note[i] || '', status: P.status[i], file: P.fileOf[i],
          comment: P.comments.get(i) || '', issues: (P.issues.get(i) || []).map(function (is) { return copyIssue(i, is); }), qa: proj.qaOf(i).map(function (w) { return { type: w.type, msg: w.msg, ignored: !!w.ignored }; }) };
      },
      issues: function () {
        var P = need(), out = [];
        P.issues.forEach(function (list, i) { list.forEach(function (is) { out.push(copyIssue(i, is)); }); });
        out.sort(function (a, b) { return a.seg - b.seg; });
        return out;
      },
      qa: function () {
        var P = need(), q = P.qa;
        if (!q) return null;
        var out = [];
        for (var k = 0; k < q.seg.length; k++) out.push({ seg: q.seg[k], type: q.type[k], msg: q.msg[k], ignored: !!proj.qaIgnoredBy(q.seg[k], q.type[k], q.msg[k]) });
        return { ranAt: q.ranAt, ms: q.ms, warnings: out };
      },
      stats: function () { need(); return JSON.parse(JSON.stringify(proj.stats())); },
      model: function () { return GQ.cloneModel(need().meta.model); },
      builtinModel: function (id) { var m = GQ.modelById(id); return m ? GQ.cloneModel(m) : null; },
      current: function () { return GQ.app.current(); },
      jumpTo: function (i, toMyPane) { need(); GQ.app.jumpTo(i, toMyPane ? r.id : null); },
      // an LQA error, the same way the reviewer records one; translations are never changed
      addIssue: function (i, o) {
        var P = need();
        if (!(i >= 0 && i < P.n)) throw new Error('no such segment: ' + i);
        o = o || {};
        if (!P.ix.cat[o.category]) throw new Error('unknown category: ' + o.category);
        if (!P.ix.sev[o.severity]) throw new Error('unknown severity: ' + o.severity);
        proj.addIssue(i, { cat: o.category, sub: o.sub || '', sev: o.severity, side: o.side === 's' ? 's' : 't', s: -1, e: -1, q: o.quote || '',
          c: String(o.comment || '') });
      },
      // ---- data
      projectData: function () {
        var P = need(), v = (P.meta.plugins || {})[r.id];
        return v == null ? null : JSON.parse(JSON.stringify(v));
      },
      saveProjectData: function (v) {
        var P = need(), s = v == null ? null : JSON.stringify(v);
        if (s && s.length > DATA_MAX) return Promise.reject(new Error('plugin data over ' + DATA_MAX + ' bytes'));
        if (!P.meta.plugins) P.meta.plugins = {};
        if (s == null) delete P.meta.plugins[r.id]; else P.meta.plugins[r.id] = JSON.parse(s);
        return proj.saveMeta();
      },
      settings: {
        get: function (k) { return GQ.store.getSetting(setKey(k)); },
        set: function (k, v) { return GQ.store.setSetting(setKey(k), v); }
      },
      // ---- files and folders
      canUseFolders: function () { return GQ.store.canUseFolders(); },
      pickFolder: function (mode) { return window.showDirectoryPicker({ mode: mode === 'read' ? 'read' : 'readwrite' }); },
      ensurePermission: function (h, mode) {
        var o = { mode: mode === 'read' ? 'read' : 'readwrite' };
        return h.queryPermission(o).then(function (s) { return s === 'granted' ? s : h.requestPermission(o); })
          .then(function (s) { if (s !== 'granted') throw new Error(GQ.t('err.permission')); });
      },
      pickFiles: function (accept, multiple) { return ui().pickFiles(accept, multiple); },
      download: function (name, parts, mime) { GQ.download(name, parts, mime); },
      // ---- UI
      dialog: function (html, setup) { return ui().openDialog(html, setup); },
      confirm: function (msg, okLabel) { return ui().confirmDlg(msg, okLabel); },
      toast: function (msg, kind) { ui().toast(msg, kind); },
      fail: function (e) { ui().fail(e); },
      busy: function (msg) { ui().busy(msg); },
      idle: function () { ui().idle(); },
      refresh: function () { ui().refresh(); },
      newProject: function (pre) { ui().newProjectDlg({ name: pre && pre.name, tgtLang: pre && pre.tgtLang, srcLang: pre && pre.srcLang, modelId: pre && pre.modelId,
        info: pre && pre.info, plugins: pre && pre.data !== undefined ? (function () { var o = {}; o[r.id] = pre.data; return o; })() : null }); },
      kv: function (label, html) { return ui().kv(label, html); },
      // ---- background work in the Worker: workers: { name: function (data, S, progress) }
      work: function (name, data, onProgress) {
        if (!r.workers[name]) return Promise.reject(new Error('no such worker: ' + name));
        return GQ.work({ op: 'ptask', name: r.workers[name], data: data }, null, onProgress);
      }
    };
    return api;
  }

  // ---------- one-time moves of data that existed before FlowDesk became a plugin ----------
  function migrateSettings() {
    if (!GQ.store || !GQ.store.getSetting) return Promise.resolve();
    return GQ.store.getSetting('pl.flowdesk.conn').then(function (v) {
      if (v) return;
      return GQ.store.getSetting('flowdesk').then(function (old) { if (old) return GQ.store.setSetting('pl.flowdesk.conn', old); });
    });
  }
})(window.GQ);
