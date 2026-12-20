/* Local persistence and the in-memory project.
   A project is a handful of files:
     project.json     meta: name, languages, LQA model copy, file list, QA settings, glossary
     seg_<id>.json    one per imported file: columnar segment data, written once at import
     review.json      everything the reviewer produces (status, LQA errors, comments) — small, autosaved
     qa.json          last automatic QA result
   Two interchangeable backends hold those files: a real folder on disk (File System Access API)
   or the browser's IndexedDB. Nothing ever leaves the machine. */
(function (GQ) {
  'use strict';

  // ---------- IndexedDB ----------
  var dbp = null;
  function db() {
    if (!dbp) {
      dbp = new Promise(function (res, rej) {
        var r = indexedDB.open('gengoqa', 2);
        r.onupgradeneeded = function () {
          var d = r.result, have = d.objectStoreNames;
          if (!have.contains('projects')) d.createObjectStore('projects', { keyPath: 'id' });
          if (!have.contains('files')) d.createObjectStore('files');
          if (!have.contains('settings')) d.createObjectStore('settings');      // v2: app-wide settings (FlowDesk connection)
        };
        r.onsuccess = function () { res(r.result); };
        r.onerror = function () { rej(r.error); };
      });
    }
    return dbp;
  }
  function tx(store, mode, fn) {
    return db().then(function (d) {
      return new Promise(function (res, rej) {
        var t = d.transaction(store, mode), req = fn(t.objectStore(store));
        t.oncomplete = function () { res(req ? req.result : undefined); };
        t.onerror = t.onabort = function () { rej(t.error); };
      });
    });
  }

  function IdbStore(pid) { this.pid = pid; this.kind = 'idb'; }
  IdbStore.prototype.read = function (name) {
    return tx('files', 'readonly', function (s) { return s.get(this.pid + '/' + name); }.bind(this))
      .then(function (v) { return v == null ? null : v; });
  };
  IdbStore.prototype.write = function (name, text) {
    return tx('files', 'readwrite', function (s) { return s.put(text, this.pid + '/' + name); }.bind(this));
  };
  IdbStore.prototype.remove = function (name) {
    return tx('files', 'readwrite', function (s) { return s.delete(this.pid + '/' + name); }.bind(this));
  };
  IdbStore.prototype.removeAll = function () {
    var pid = this.pid;
    return tx('files', 'readwrite', function (s) { return s.delete(IDBKeyRange.bound(pid + '/', pid + '/￿')); });
  };

  function DirStore(handle) { this.h = handle; this.kind = 'dir'; }
  DirStore.prototype.read = function (name) {
    return this.h.getFileHandle(name).then(function (fh) { return fh.getFile(); })
      .then(function (f) { return f.text(); }, function (e) { if (e && e.name === 'NotFoundError') return null; throw e; });
  };
  DirStore.prototype.write = function (name, text) {
    return this.h.getFileHandle(name, { create: true }).then(function (fh) { return fh.createWritable(); })
      .then(function (w) { return w.write(text).then(function () { return w.close(); }); });
  };
  DirStore.prototype.remove = function (name) {
    return this.h.removeEntry(name).catch(function () { /* already gone */ });
  };
  DirStore.prototype.removeAll = function () { return Promise.resolve(); };   // never delete the user's folder

  var S = GQ.store = {};
  S.canUseFolders = function () { return typeof window.showDirectoryPicker === 'function'; };
  S.getSetting = function (key) {
    return tx('settings', 'readonly', function (s) { return s.get(key); }).then(function (v) { return v == null ? null : v; }, function () { return null; });
  };
  S.setSetting = function (key, value) {
    return tx('settings', 'readwrite', function (s) { return value == null ? s.delete(key) : s.put(value, key); });
  };

  S.list = function () {
    return tx('projects', 'readonly', function (s) { return s.getAll(); })
      .then(function (l) { return (l || []).sort(function (a, b) { return (b.updated || '').localeCompare(a.updated || ''); }); })
      .catch(function () { return []; });
  };
  function putRec(rec) { return tx('projects', 'readwrite', function (s) { return s.put(rec); }).catch(function () { /* list is best-effort */ }); }
  function delRec(id) { return tx('projects', 'readwrite', function (s) { return s.delete(id); }); }

  function touchRec(P) {
    var st = GQ.proj.stats();
    return putRec({
      id: P.meta.id, name: P.meta.name, kind: P.st.kind, handle: P.st.h || null,
      srcLang: P.meta.srcLang, tgtLang: P.meta.tgtLang, updated: new Date().toISOString(),
      segs: P.n, issues: st.issueCount, reviewed: st.done
    });
  }

  // ---------- project runtime ----------
  GQ.P = null;
  var proj = GQ.proj = {};

  function defaultQa() {
    var qa = { empty: true, same: true, tags: true, tagOrder: false, tagNest: true, tagSpace: true, numbers: true, leadSpace: true, trailSpace: true,
      doubleSpace: true, endPunct: true, brackets: true, doubleWord: true, inconsTgt: true, inconsSrc: false,
      term: true, termForbidden: true, hankana: true, zenalnum: false };
    if (GQ.plugin) GQ.plugin.fillQaDefaults(qa);          // plugin checks: "p:<plugin>.<check>"
    return qa;
  }
  proj.defaultQa = defaultQa;

  function runtime(meta, st) {
    return {
      meta: meta, st: st, n: 0, src: [], tgt: [], key: [], note: [],
      words: new Uint32Array(0), fileOf: new Uint16Array(0), status: new Uint8Array(0), sample: new Uint8Array(0),
      upd: new Uint8Array(0), prev: new Map(),      // set by re-import: what changed since the previous version of the file
      fileStart: [], issues: new Map(), comments: new Map(),
      extNames: [], ext: {},            // columns read from the files: name -> one value per segment ('' where a file has none)
      cx: new Map(),                    // custom columns the reviewer fills in: column id -> Map(segment -> value)
      qa: null, qaBySeg: new Map(), qaIgnored: new Set(), qaRules: new Set(), qaKeep: new Set(), ix: GQ.modelIndex(meta.model), issueCount: 0
    };
  }
  function syncFileWords(P, always) {     // per-document word totals as counted with the project's own tag patterns
    if (!always && !(P.meta.tagPatterns && P.meta.tagPatterns.length)) return;
    P.meta.files.forEach(function (f, k) {
      var a = P.fileStart[k], w = 0;
      for (var i = a; i < a + f.count; i++) w += P.words[i];
      f.words = w;
    });
  }
  function appendFile(P, fileIdx, d) {
    var old = P.n, n = old + d.src.length, i;
    P.fileStart[fileIdx] = old;
    P.src = old ? P.src.concat(d.src) : d.src;
    P.tgt = old ? P.tgt.concat(d.tgt) : d.tgt;
    P.key = old ? P.key.concat(d.key) : d.key;
    P.note = old ? P.note.concat(d.note || new Array(d.src.length).fill('')) : (d.note || new Array(d.src.length).fill(''));
    var ex = d.ext || {}, cnt = d.src.length;
    P.extNames.forEach(function (nm) { P.ext[nm] = P.ext[nm].concat(ex[nm] || new Array(cnt).fill('')); });
    for (var nm in ex) {
      if (P.ext[nm] || !Array.isArray(ex[nm])) continue;
      P.extNames.push(nm);
      P.ext[nm] = new Array(old).fill('').concat(ex[nm]);
    }
    function grow(Type, a) { var b = new Type(n); b.set(a); return b; }
    P.words = grow(Uint32Array, P.words);
    // the counts kept in the seg file know the built-in tags only; with patterns of its own the project counts again
    var own = P.meta.tagPatterns && P.meta.tagPatterns.length ? GQ.tagRe() : null;
    if (d.words && !own) P.words.set(d.words, old);
    else for (i = old; i < n; i++) P.words[i] = GQ.wk.countWords(P.src[i], own);
    P.fileOf = grow(Uint16Array, P.fileOf);
    for (i = old; i < n; i++) P.fileOf[i] = fileIdx;
    P.status = grow(Uint8Array, P.status);
    P.sample = grow(Uint8Array, P.sample);
    P.upd = grow(Uint8Array, P.upd);
    if (d.upd) for (i = 0; i < d.upd.length && old + i < n; i++) P.upd[old + i] = d.upd.charCodeAt(i) - 48;
    if (d.prev) for (var pk in d.prev) P.prev.set(old + (+pk), d.prev[pk]);
    P.n = n;
  }

  proj.create = function (o) {
    var id = GQ.uid();
    var meta = {
      v: 1, id: id, name: o.name, srcLang: o.srcLang, tgtLang: o.tgtLang, created: new Date().toISOString(),
      model: GQ.cloneModel(GQ.modelById(o.modelId)), files: [], qa: defaultQa(), glossary: [], scoreBasis: 'reviewed',
      plugins: o.plugins || {}, customCols: []
    };
    var st = o.handle ? new DirStore(o.handle) : new IdbStore(id);
    var P = runtime(meta, st);
    GQ.setTagPatterns(null);
    return st.write('project.json', JSON.stringify(meta, null, 1)).then(function () {
      GQ.P = P;
      return touchRec(P);
    }).then(function () { GQ.emit('open'); return P; });
  };

  // rec: entry from store.list(), or {handle} for a folder picked by the user
  proj.open = function (rec, onStep) {
    var st = rec.handle ? new DirStore(rec.handle) : new IdbStore(rec.id), P;
    return st.read('project.json').then(function (txt) {
      if (!txt) throw new Error('project.json not found');
      var meta = JSON.parse(txt);
      if (!meta.qa) meta.qa = defaultQa();
      var dq = defaultQa();
      for (var qk in dq) if (meta.qa[qk] === undefined) meta.qa[qk] = dq[qk];      // checks added since the project was made
      if (!meta.glossary) meta.glossary = [];
      if (!meta.plugins) meta.plugins = {};
      if (!meta.customCols) meta.customCols = [];
      // the FlowDesk link was meta.flowdesk before FlowDesk became a plugin
      if (meta.flowdesk !== undefined) { if (meta.flowdesk && !meta.plugins.flowdesk) meta.plugins.flowdesk = meta.flowdesk; delete meta.flowdesk; }
      P = runtime(meta, st);
      GQ.setTagPatterns(meta.tagPatterns);
      var chain = Promise.resolve();
      meta.files.forEach(function (f, idx) {
        chain = chain.then(function () {
          if (onStep) onStep(f.name);
          return st.read('seg_' + f.id + '.json');
        }).then(function (t) {
          var d = t ? JSON.parse(t) : { src: [], tgt: [], key: [], note: [] };
          if (d.words) d.words = Uint32Array.from(d.words);
          appendFile(P, idx, d);
        });
      });
      return chain;
    }).then(function () { syncFileWords(P); return st.read('review.json'); }).then(function (txt) {
      if (txt) applyReview(P, JSON.parse(txt));
      return st.read('qa.json');
    }).then(function (txt) {
      if (txt) {
        try {
          var q = JSON.parse(txt);
          if (q.sig === qaSig(P)) { q.seg = Int32Array.from(q.seg); setQa(P, q); }
        } catch (e) { /* stale or damaged QA cache: ignore */ }
      }
      GQ.P = P;
      dirty = false;
      touchRec(P);
      GQ.emit('open');
      return P;
    });
  };

  proj.close = function () {
    return proj.flush().then(function () { GQ.P = null; GQ.setTagPatterns(null); GQ.emit('close'); });
  };

  proj.remove = function (rec) {
    var st = rec.handle ? new DirStore(rec.handle) : new IdbStore(rec.id);
    return st.removeAll().then(function () { return delRec(rec.id); });
  };

  // ---------- review.json ----------
  function fileLocal(P, i) { var f = P.fileOf[i]; return [P.meta.files[f].id, i - P.fileStart[f]]; }

  function buildReview(P) {
    var files = {}, issues = [], qi = [];
    P.meta.files.forEach(function (f, idx) {
      var a = P.fileStart[idx], b = a + f.count, chars = new Array(f.count), any = false, sm = [];
      for (var i = a; i < b; i++) {
        chars[i - a] = P.status[i];
        if (P.status[i]) any = true;
        if (P.sample[i]) sm.push(i - a);
      }
      files[f.id] = { st: any ? chars.join('') : '', cm: {}, sm: sm };
    });
    P.comments.forEach(function (v, i) { var fl = fileLocal(P, i); files[fl[0]].cm[fl[1]] = v; });
    P.cx.forEach(function (m, col) {
      m.forEach(function (v, i) {
        var fl = fileLocal(P, i), fo = files[fl[0]];
        ((fo.cx || (fo.cx = {}))[col] || (fo.cx[col] = {}))[fl[1]] = v;
      });
    });
    P.issues.forEach(function (list, i) {
      var fl = fileLocal(P, i);
      list.forEach(function (is) {
        issues.push({ id: is.id, f: fl[0], i: fl[1], cat: is.cat, sub: is.sub, sev: is.sev, side: is.side,
          s: is.s, e: is.e, q: is.q, c: is.c, at: is.at, r: is.r ? 1 : 0, hp: is.hp || 0 });
      });
    });
    P.qaIgnored.forEach(function (k) { qi.push(k); });
    return { v: 1, saved: new Date().toISOString(), files: files, issues: issues, qaIgnored: qi,
      qaRules: Array.from(P.qaRules), qaKeep: Array.from(P.qaKeep) };
  }

  function applyReview(P, r) {
    var start = {};
    P.meta.files.forEach(function (f, idx) {
      start[f.id] = P.fileStart[idx];
      var fr = r.files && r.files[f.id], a = P.fileStart[idx], k;
      if (!fr) return;
      if (fr.st) for (k = 0; k < fr.st.length && k < f.count; k++) {
        var code = fr.st.charCodeAt(k) - 48;
        P.status[a + k] = code === 3 ? 4 : code;          // 3 was "保留" for a short while: now shown as 要確認
      }
      for (k in fr.cm || {}) P.comments.set(a + (+k), fr.cm[k]);
      for (var col in fr.cx || {}) {
        var cm = P.cx.get(col);
        if (!cm) P.cx.set(col, cm = new Map());
        for (k in fr.cx[col]) if (+k < f.count) cm.set(a + (+k), fr.cx[col][k]);
      }
      (fr.sm || []).forEach(function (x) { if (x < f.count) P.sample[a + x] = 1; });
    });
    (r.issues || []).forEach(function (is) {
      if (start[is.f] == null) return;
      var i = start[is.f] + is.i, l = P.issues.get(i);
      if (!l) P.issues.set(i, l = []);
      l.push({ id: is.id, cat: is.cat, sub: is.sub, sev: is.sev, side: is.side, s: is.s, e: is.e, q: is.q, c: is.c, at: is.at, r: is.r ? 1 : 0, hp: is.hp || 0 });
      if (!is.r) P.issueCount++;
    });
    (r.qaIgnored || []).forEach(function (k) { P.qaIgnored.add(k); });
    (r.qaRules || []).forEach(function (k) { P.qaRules.add(k); });
    (r.qaKeep || []).forEach(function (k) { P.qaKeep.add(k); });
  }

  // ---------- saving ----------
  var dirty = false, saving = null, timer = 0;
  proj.isDirty = function () { return dirty || !!saving; };
  proj.touch = function () {          // call after any reviewer change
    dirty = true;
    GQ.emit('saveState', 'dirty');
    clearTimeout(timer);
    timer = setTimeout(function () { proj.flush(); }, 1200);
  };
  proj.flush = function () {
    clearTimeout(timer);
    var P = GQ.P;
    if (!P || !dirty) return saving || Promise.resolve();
    if (saving) return saving.then(proj.flush);
    dirty = false;
    GQ.emit('saveState', 'saving');
    saving = P.st.write('review.json', JSON.stringify(buildReview(P))).then(function () {
      saving = null;
      GQ.emit('saveState', dirty ? 'dirty' : 'saved');
      touchRec(P);
    }, function (e) {
      saving = null; dirty = true;
      GQ.emit('saveState', 'error', e);
    });
    return saving;
  };
  proj.saveMeta = function () {
    var P = GQ.P;
    P.ix = GQ.modelIndex(P.meta.model);
    return P.st.write('project.json', JSON.stringify(P.meta, null, 1)).then(function () { return touchRec(P); });
  };

  // ---------- files ----------
  proj.addFile = function (name, format, d) {
    var P = GQ.P, id = GQ.uid(), words = 0, i;
    for (i = 0; i < d.words.length; i++) words += d.words[i];
    var seg = { v: 1, src: d.src, tgt: d.tgt, key: d.key, note: d.note, words: Array.from(d.words) };
    if (d.ext) seg.ext = d.ext;
    var payload = JSON.stringify(seg);
    return P.st.write('seg_' + id + '.json', payload).then(function () {
      P.meta.files.push({ id: id, name: name, format: format, count: d.src.length, words: words, importedAt: new Date().toISOString() });
      appendFile(P, P.meta.files.length - 1, d);
      syncFileWords(P);
      clearQa(P);
      return proj.saveMeta();
    }).then(function () { GQ.emit('data'); });
  };

  proj.removeFile = function (fileIdx) {
    var P = GQ.P, f = P.meta.files[fileIdx], rec = { id: P.meta.id, handle: P.st.h || null };
    return proj.flush().then(function () { return P.st.read('review.json'); }).then(function (txt) {
      var r = txt ? JSON.parse(txt) : null;
      if (r) {
        delete r.files[f.id];
        r.issues = r.issues.filter(function (is) { return is.f !== f.id; });
        r.qaIgnored = (r.qaIgnored || []).filter(function (k) { return k.indexOf(f.id + ':') !== 0; });
        r.qaKeep = (r.qaKeep || []).filter(function (k) { return k.indexOf(f.id + ':') !== 0; });
        return P.st.write('review.json', JSON.stringify(r));
      }
    }).then(function () {
      P.meta.files.splice(fileIdx, 1);
      return P.st.write('project.json', JSON.stringify(P.meta, null, 1));
    }).then(function () { return P.st.remove('seg_' + f.id + '.json'); })
      .then(function () { return P.st.remove('qa.json'); })
      .then(function () { return proj.open(rec); });
  };

  // ---------- re-import (a new version of a file) ----------
  // Aligns the new segments with the old ones: first by ID + source, then by source text alone (IDs are often
  // just running numbers that shift when a segment is inserted), then by ID alone (the source was edited).
  // kind per new segment: 0 unchanged, 1 target changed, 2 source changed, 3 new.
  proj.planReimport = function (fileIdx, d) {
    var P = GQ.P, f = P.meta.files[fileIdx], a = P.fileStart[fileIdx], cnt = f.count, n = d.src.length, i, j, o;
    var byBoth = new Map(), bySrc = new Map(), byKey = new Map(), used = new Uint8Array(cnt);
    function put(m, k, v) { var e = m.get(k); if (e) e.l.push(v); else m.set(k, { l: [v], p: 0 }); }
    function take(m, k) {
      var e = m.get(k);
      if (!e) return -1;
      while (e.p < e.l.length) { var x = e.l[e.p++]; if (!used[x]) return x; }
      return -1;
    }
    for (i = 0; i < cnt; i++) {
      var k = P.key[a + i], s = P.src[a + i];
      if (k) { put(byBoth, k + '\u0001' + s, i); put(byKey, k, i); }
      put(bySrc, s, i);
    }
    var map = new Int32Array(n).fill(-1), kind = new Uint8Array(n).fill(3);
    var c = { same: 0, tgt: 0, src: 0, added: 0, removed: 0, removedIssues: 0, openIssues: 0 };
    function hit(jj, oo, srcChanged) {
      used[oo] = 1; map[jj] = oo;
      kind[jj] = srcChanged ? 2 : (P.tgt[a + oo] === d.tgt[jj] ? 0 : 1);
    }
    for (j = 0; j < n; j++) if (d.key[j]) { o = take(byBoth, d.key[j] + '\u0001' + d.src[j]); if (o >= 0) hit(j, o, false); }
    for (j = 0; j < n; j++) if (map[j] < 0) { o = take(bySrc, d.src[j]); if (o >= 0) hit(j, o, false); }
    // Same ID but different source: accept only if the two sources still resemble each other, so that
    // renumbered IDs do not pair unrelated segments (character-bigram Dice coefficient).
    function similar(x, y) {
      x = x.slice(0, 300); y = y.slice(0, 300);
      if (x.length < 2 || y.length < 2) return x === y;
      var set = new Set(), q, both = 0;
      for (q = 0; q < x.length - 1; q++) set.add(x.substr(q, 2));
      for (q = 0; q < y.length - 1; q++) if (set.has(y.substr(q, 2))) both++;
      return 2 * both / (x.length - 1 + y.length - 1) >= 0.4;
    }
    for (j = 0; j < n; j++) {
      if (map[j] >= 0 || !d.key[j]) continue;
      var e2 = byKey.get(d.key[j]);
      if (!e2) continue;
      for (var q2 = 0; q2 < e2.l.length; q2++) {
        o = e2.l[q2];
        if (!used[o] && similar(P.src[a + o], d.src[j])) { hit(j, o, true); break; }
      }
    }
    for (j = 0; j < n; j++) {
      if (kind[j] === 0) c.same++; else if (kind[j] === 1) c.tgt++; else if (kind[j] === 2) c.src++; else c.added++;
      if ((kind[j] === 1 || kind[j] === 2) && P.issues.has(a + map[j])) c.openIssues += proj.activeCount(a + map[j]);
    }
    for (i = 0; i < cnt; i++) if (!used[i]) { c.removed++; if (P.issues.has(a + i)) c.removedIssues++; }
    return { map: map, kind: kind, counts: c };
  };

  // Replaces the segments of a file with the new version and carries the review data over according to the plan.
  // Written so that a failure half-way leaves the old version intact: project.json is switched last.
  proj.applyReimport = function (fileIdx, name, format, d, plan, opts) {
    var P = GQ.P, f = P.meta.files[fileIdx], a = P.fileStart[fileIdx], newId = GQ.uid(), n = d.src.length;
    var rec = { id: P.meta.id, handle: P.st.h || null };
    return proj.flush().then(function () {
      var r = buildReview(P), st = new Array(n), cm = {}, sm = [], prev = {}, upd = new Array(n), issues = [], byOld = {}, j, words = 0, cx = {}, anyCx = false;
      r.issues.forEach(function (is) { if (is.f === f.id) (byOld[is.i] || (byOld[is.i] = [])).push(is); });
      for (j = 0; j < n; j++) {
        var o = plan.map[j], k = plan.kind[j];
        upd[j] = k; st[j] = 0;
        words += d.words[j];
        if (o < 0) continue;
        var g = a + o;
        if (k === 0) st[j] = P.status[g];
        else prev[j] = [P.tgt[g], null, k === 2 ? P.src[g] : null];     // [old target, (unused), old source]
        if (P.comments.has(g)) cm[j] = P.comments.get(g);
        P.cx.forEach(function (m, col) { if (m.has(g)) { (cx[col] || (cx[col] = {}))[j] = m.get(g); anyCx = true; } });
        if (P.sample[g]) sm.push(j);
        (byOld[o] || []).forEach(function (is) {
          var c = {};
          for (var key in is) c[key] = is[key];
          c.f = newId; c.i = j;
          if (k !== 0 && opts && opts.resolve) c.r = 1;
          issues.push(c);
        });
      }
      r.files[newId] = { st: st.join(''), cm: cm, sm: sm };
      if (anyCx) r.files[newId].cx = cx;
      r.issues = r.issues.concat(issues);        // entries of the old version stay until project.json points at the new data
      var seg = { v: 1, src: d.src, tgt: d.tgt, key: d.key, note: d.note, words: Array.from(d.words), upd: upd.join(''), prev: prev };
      if (d.ext) seg.ext = d.ext;
      var payload = JSON.stringify(seg);
      var oldId = f.id;
      return P.st.write('seg_' + newId + '.json', payload)
        .then(function () { return P.st.write('review.json', JSON.stringify(r)); })
        .then(function () {
          P.meta.files[fileIdx] = { id: newId, name: name, format: format, count: n, words: words,
            importedAt: new Date().toISOString(), version: (f.version || 1) + 1 };
          return P.st.write('project.json', JSON.stringify(P.meta, null, 1));
        })
        .then(function () { return P.st.remove('seg_' + oldId + '.json'); })
        .then(function () { return P.st.remove('qa.json'); })
        .then(function () { return proj.open(rec); });
    });
  };

  // ---------- reviewer operations ----------

  proj.setStatus = function (i, s) {
    var P = GQ.P;
    if (P.status[i] === s) return;
    P.status[i] = s;
    proj.touch();
    GQ.emit('seg', i);
    GQ.emit('status', i, s);
  };
  proj.addIssue = function (i, is) {
    var P = GQ.P, l = P.issues.get(i);
    if (!l) P.issues.set(i, l = []);
    is.id = GQ.uid();
    is.at = new Date().toISOString();
    is.r = 0;
    is.hp = 0;
    l.push(is);
    P.issueCount++;
    // an error that costs points makes the segment NG; zero-point remarks (questions, opinions) leave the status alone
    if (P.status[i] < 2 && GQ.issueWeight(P.ix, is) > 0) P.status[i] = 2;
    proj.touch();
    GQ.emit('seg', i);
    GQ.emit('issues', i);
  };
  proj.updateIssue = function (i, id, patch) {
    var l = GQ.P.issues.get(i) || [];
    l.forEach(function (is) { if (is.id === id) for (var k in patch) is[k] = patch[k]; });
    proj.touch();
    GQ.emit('seg', i);
    GQ.emit('issues', i);
  };
  proj.removeIssue = function (i, id) {
    var P = GQ.P, l = P.issues.get(i);
    if (!l) return;
    var k = l.findIndex(function (x) { return x.id === id; });
    if (k < 0) return;
    if (!l[k].r) P.issueCount--;
    l.splice(k, 1);
    if (!l.length) P.issues.delete(i);
    proj.touch();
    GQ.emit('seg', i);
    GQ.emit('issues', i);
  };
  // HP record of an error: 0 none, 1 submitted (HP提出), 2 fixed (HP修正, which implies submitted).
  proj.setIssueHp = function (i, id, hp) {
    (GQ.P.issues.get(i) || []).forEach(function (is) { if (is.id === id) is.hp = hp; });
    proj.touch();
    GQ.emit('seg', i);
    GQ.emit('issues', i);
  };
  // Resolved errors stay on record but no longer count towards the score.
  proj.resolveIssue = function (i, id, on) {
    var P = GQ.P;
    (P.issues.get(i) || []).forEach(function (is) {
      if (is.id !== id || !!is.r === !!on) return;
      is.r = on ? 1 : 0;
      P.issueCount += on ? -1 : 1;
    });
    proj.touch();
    GQ.emit('seg', i);
    GQ.emit('issues', i);
  };
  // open errors that carry penalty points: a segment that has any cannot be marked OK
  proj.blockingCount = function (i) {
    var P = GQ.P, l = P.issues.get(i), n = 0;
    if (l) for (var k = 0; k < l.length; k++) if (!l[k].r && GQ.issueWeight(P.ix, l[k]) > 0) n++;
    return n;
  };
  proj.activeCount = function (i) {
    var l = GQ.P.issues.get(i), n = 0;
    if (l) for (var k = 0; k < l.length; k++) if (!l[k].r) n++;
    return n;
  };
  // custom columns (meta.customCols: [{ id, name, type: 'text' | 'select' | 'check', opts: [...] }]); value '' / null clears
  proj.setCustom = function (i, col, v) {
    var P = GQ.P, m = P.cx.get(col);
    if (v == null || v === '' || v === 0) { if (!m || !m.has(i)) return; m.delete(i); }
    else { if (!m) P.cx.set(col, m = new Map()); if (m.get(i) === v) return; m.set(i, v); }
    proj.touch();
    GQ.emit('seg', i);
  };
  proj.setCustomCols = function (cols) {
    var P = GQ.P, keep = {};
    cols.forEach(function (c) { keep[c.id] = 1; });
    P.cx.forEach(function (m, id) { if (!keep[id]) P.cx.delete(id); });     // a deleted column takes its values with it
    P.meta.customCols = cols;
    proj.touch();
    return proj.saveMeta();
  };
  proj.setComment = function (i, text) {
    var P = GQ.P;
    if (text) P.comments.set(i, text); else P.comments.delete(i);
    proj.touch();
  };

  // ---------- QA results ----------
  function qaSig(P) { return P.meta.files.map(function (f) { return f.id + ':' + f.count; }).join('|'); }
  function clearQa(P) { P.qa = null; P.qaBySeg = new Map(); }
  function setQa(P, q) {
    P.qa = q;
    P.qaBySeg = new Map();
    for (var k = 0; k < q.seg.length; k++) {
      var l = P.qaBySeg.get(q.seg[k]);
      if (l) l.push(k); else P.qaBySeg.set(q.seg[k], [k]);
    }
  }
  // ---------- ignoring QA warnings ----------
  // A warning is a segment + a check + a description. Whether it is ignored is decided by three sets:
  //   qaIgnored  single warnings the reviewer ignored (projects from before: segment + check, without the description)
  //   qaRules    "check" = every warning of that check, "check\u0001description" = every warning with that description
  //   qaKeep     single warnings taken back out of a rule
  // Rules keep review.json small however many warnings a bulk "ignore" covers.
  proj.qaKey = function (i, type, msg) {
    var fl = fileLocal(GQ.P, i);
    return fl[0] + ':' + fl[1] + ':' + type + (msg == null ? '' : '\u0001' + msg);
  };
  // '' (not ignored) | 'one' | 'desc' | 'type'
  proj.qaIgnoredBy = function (i, type, msg) {
    var P = GQ.P;
    if (!P.qaIgnored.size && !P.qaRules.size) return '';
    var key = proj.qaKey(i, type, msg);
    if (P.qaIgnored.has(key) || P.qaIgnored.has(proj.qaKey(i, type))) return 'one';
    if (!P.qaRules.size || P.qaKeep.has(key)) return '';
    if (P.qaRules.has(type + '\u0001' + msg)) return 'desc';
    return P.qaRules.has(type) ? 'type' : '';
  };
  // Without a full run the QA panel still works: the checks that need one segment only are run on the spot.
  function instantQa(i) {
    var P = GQ.P, out = [];
    var r = GQ.wk.runQa({ src: [P.src[i]], tgt: [P.tgt[i]],
      opts: { checks: P.meta.qa, glossary: P.meta.glossary, termOpts: P.meta.termOpts, tagPatterns: P.meta.tagPatterns, srcLang: P.meta.srcLang, tgtLang: P.meta.tgtLang } }, function () {}).result;
    for (var k = 0; k < r.type.length; k++) out.push({ k: -1, type: r.type[k], msg: r.msg[k] });
    return out;
  }
  // QA warnings of a segment: [{k, type, msg, ignored}] — the open ones, or with all = true the ignored ones as well
  proj.qaOf = function (i, all) {
    var P = GQ.P, out = [], raw, x;
    if (P.qa) {
      var l = P.qaBySeg.get(i);
      if (!l) return out;
      raw = l.map(function (k) { return { k: k, type: P.qa.type[k], msg: P.qa.msg[k] }; });
    } else raw = instantQa(i);
    for (x = 0; x < raw.length; x++) {
      raw[x].ignored = proj.qaIgnoredBy(i, raw[x].type, raw[x].msg);
      if (all || !raw[x].ignored) out.push(raw[x]);
    }
    return out;
  };
  proj.ignoreQa = function (i, type, msg, quiet) {
    var P = GQ.P, key = proj.qaKey(i, type, msg);
    P.qaKeep.delete(key);
    if (!proj.qaIgnoredBy(i, type, msg)) P.qaIgnored.add(key);
    proj.touch();
    if (!quiet) GQ.emit('seg', i);
  };
  proj.unignoreQa = function (i, type, msg) {
    var P = GQ.P, key = proj.qaKey(i, type, msg);
    P.qaIgnored.delete(key);
    P.qaIgnored.delete(proj.qaKey(i, type));
    if (proj.qaIgnoredBy(i, type, msg)) P.qaKeep.add(key);        // still covered by a rule: except this one
    proj.touch();
    GQ.emit('seg', i);
  };
  // msg == null: the whole check; otherwise every warning of that check with that description
  proj.setQaRule = function (type, msg, on) {
    var P = GQ.P, rule = msg == null ? type : type + '\u0001' + msg;
    if (on) P.qaRules.add(rule); else P.qaRules.delete(rule);
    proj.touch();
    GQ.emit('qa');
  };
  proj.hasQaRule = function (type, msg) { return GQ.P.qaRules.has(msg == null ? type : type + '\u0001' + msg); };
  // The project's own tag patterns: shown, checked and left out of the word count like the built-in tags.
  proj.setTagPatterns = function (list) {
    var P = GQ.P;
    P.meta.tagPatterns = list;
    GQ.setTagPatterns(list);
    var own = list.length ? GQ.tagRe() : null;
    for (var i = 0; i < P.n; i++) P.words[i] = GQ.wk.countWords(P.src[i], own);
    syncFileWords(P, true);
    clearQa(P);                     // found with the old patterns
    GQ.emit('qa');
    return P.st.remove('qa.json').catch(function () { /* no cache */ }).then(function () { return proj.saveMeta(); });
  };
  proj.runQa = function (onProgress) {
    var P = GQ.P;
    var plug = GQ.plugin ? GQ.plugin.qaTypes(P.meta) : [];
    // segment ids and notes only travel to the worker when a plugin check may look at them
    return GQ.work({ op: 'qa', src: P.src, tgt: P.tgt, key: plug.length ? P.key : null, note: plug.length ? P.note : null,
      opts: { checks: P.meta.qa, glossary: P.meta.glossary, termOpts: P.meta.termOpts, tagPatterns: P.meta.tagPatterns, srcLang: P.meta.srcLang, tgtLang: P.meta.tgtLang, plug: plug } }, null, onProgress)
      .then(function (q) {
        if (GQ.plugin) GQ.plugin.noteQa(q.plug);
        q.sig = qaSig(P);
        q.ranAt = new Date().toISOString();
        setQa(P, q);
        GQ.emit('qa');
        P.st.write('qa.json', JSON.stringify({ sig: q.sig, ranAt: q.ranAt, ms: q.ms, seg: Array.from(q.seg), type: q.type, msg: q.msg, x: q.x }))
          .catch(function () { /* cache only */ });
        return q;
      });
  };

  // ---------- statistics / score ----------
  proj.stats = function () {
    var P = GQ.P, n = P.n, i, nf = P.meta.files.length;
    var s = { segs: n, words: 0, done: 0, reviewedSegs: 0, reviewedWords: 0, ok: 0, ng: 0, ask: 0, excluded: 0, issueCount: 0, penalty: 0,
      bySev: {}, byCat: {}, matrix: {}, files: [], resolved: 0 };
    for (i = 0; i < nf; i++) s.files.push({ segs: 0, words: 0, done: 0, reviewedSegs: 0, reviewedWords: 0, issues: 0, penalty: 0 });
    for (i = 0; i < n; i++) {
      var w = P.words[i], f = s.files[P.fileOf[i]], st = P.status[i];
      s.words += w; f.segs++; f.words += w;
      if (st) {              // done = no longer 未確認; 対象外 is done but was not reviewed, so it stays out of the score basis
        s.done++; f.done++;
        if (st === 5) s.excluded++;
        else { s.reviewedSegs++; s.reviewedWords += w; f.reviewedSegs++; f.reviewedWords += w; if (st === 1) s.ok++; else if (st === 2) s.ng++; else s.ask++; }
      }
    }
    P.issues.forEach(function (list, idx) {
      var f = s.files[P.fileOf[idx]];
      list.forEach(function (is) {
        if (is.r) { s.resolved++; return; }
        var wt = GQ.issueWeight(P.ix, is);
        s.issueCount++; s.penalty += wt; f.issues++; f.penalty += wt;
        s.bySev[is.sev] = (s.bySev[is.sev] || 0) + 1;
        s.byCat[is.cat] = (s.byCat[is.cat] || 0) + 1;
        var m = s.matrix[is.cat] || (s.matrix[is.cat] = {});
        m[is.sev] = (m[is.sev] || 0) + 1;
      });
    });
    var basis = P.meta.scoreBasis === 'all' ? 'all' : 'reviewed';
    function score(pen, words) { return words ? Math.max(0, 100 - pen / words * 100) : null; }
    s.basis = basis;
    s.basisWords = basis === 'all' ? s.words : s.reviewedWords;
    s.score = score(s.penalty, s.basisWords);
    s.per1000 = s.basisWords ? s.penalty / s.basisWords * 1000 : null;
    s.pass = s.score == null ? null : s.score >= (Number(P.meta.model.passScore) || 0);
    s.files.forEach(function (f) { f.score = score(f.penalty, basis === 'all' ? f.words : f.reviewedWords); });
    return s;
  };

  // ---------- whole-project backup (single file) ----------
  proj.exportBlob = function () {
    var P = GQ.P;
    return proj.flush().then(function () {
      var parts = ['{"gengoqa":1,"project":', JSON.stringify(P.meta), ',"review":', JSON.stringify(buildReview(P)), ',"segs":{'];
      var chain = Promise.resolve();
      P.meta.files.forEach(function (f, k) {
        chain = chain.then(function () { return P.st.read('seg_' + f.id + '.json'); }).then(function (t) {
          parts.push((k ? ',' : '') + JSON.stringify(f.id) + ':', t || 'null');
        });
      });
      return chain.then(function () { parts.push('}}'); return new Blob(parts, { type: 'application/json' }); });
    });
  };
  proj.importBackup = function (text, handle) {
    var d = JSON.parse(text);
    if (!d || !d.gengoqa || !d.project) throw new Error('not a GengoQA backup');
    var meta = d.project, oldIds = {};
    meta.id = GQ.uid();
    var st = handle ? new DirStore(handle) : new IdbStore(meta.id), chain = Promise.resolve();
    meta.files.forEach(function (f) { oldIds[f.id] = 1; });
    Object.keys(d.segs || {}).forEach(function (fid) {
      if (!oldIds[fid] || !d.segs[fid]) return;
      chain = chain.then(function () { return st.write('seg_' + fid + '.json', JSON.stringify(d.segs[fid])); });
    });
    return chain.then(function () { return st.write('review.json', JSON.stringify(d.review || { v: 1, files: {}, issues: [] })); })
      .then(function () { return st.write('project.json', JSON.stringify(meta, null, 1)); })
      .then(function () { return proj.open({ id: meta.id, handle: handle || null }); });
  };
})(window.GQ);
