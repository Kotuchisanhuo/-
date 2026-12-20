/* GengoQA UI.
   - Dashboard and project home (overview / documents / term base / QA / LQA report / settings) follow memoQ's layout.
   - The review editor (full-text grid, per-column filters, tabbed side panel) follows the Memsource editor.
   This is a review tool: translations are checked and scored, never edited. */
(function (GQ) {
  'use strict';
  var t = GQ.t, esc = GQ.esc, $ = GQ.$, $$ = GQ.$$, proj = GQ.proj, fmt = GQ.fmt;

  var grid = null, curIdx = -1, view = 'home', page = 'overview', pane = 'lqa', setTab = 'general';
  var hlS = null, hlT = null, colW = 420, pxS = new Uint32Array(0), pxT = new Uint32Array(0), nlX = new Uint8Array(0);
  var homeList = [], selRec = null, selDoc = -1;
  var F = newFilter();
  var form = { cat: null, sub: '', sev: null, side: 't', s: -1, e: -1, q: '', editId: null, fromQa: null };
  var PAGES = ['overview', 'docs', 'terms', 'qa', 'report', 'settings'], CAP = 6000;
  var QA_TYPES = ['empty', 'same', 'tags', 'tagOrder', 'tagNest', 'tagSpace', 'numbers', 'term', 'termForbidden', 'inconsTgt', 'inconsSrc', 'endPunct', 'brackets',
    'leadSpace', 'trailSpace', 'doubleSpace', 'doubleWord', 'hankana', 'zenalnum'];
  var QA_JA_ONLY = { hankana: 1, zenalnum: 1 };
  // QA check -> candidate [category, subcategory] ids; first one present in the project's model is preselected.
  var PUNCT = [['linguistic', 'punctuation'], ['notation'], ['language', 'punctuation'], ['fluency', 'punctuation'], ['pe'], ['typo']];
  var QA_CAT = {
    empty: [['accuracy', 'untranslated'], ['omission'], ['om']], same: [['accuracy', 'untranslated'], ['omission'], ['om']],
    tags: [['design', 'markup'], ['tags'], ['formatting']], tagOrder: [['design', 'markup'], ['tags'], ['formatting']],
    tagNest: [['design', 'markup'], ['tags'], ['formatting']], tagSpace: [['design', 'markup'], ['tags'], ['formatting']],
    numbers: [['accuracy', 'mistranslation'], ['mistranslation']],
    term: [['terminology', 'term-tb'], ['terminology', 'termbase'], ['terminology', 'glossary'], ['terminology'], ['wt'], ['inconsistency']],
    termForbidden: [['terminology', 'term-wrong'], ['terminology'], ['wt'], ['inconsistency']],
    inconsTgt: [['terminology', 'term-incons'], ['consistency'], ['fluency', 'inconsistency'], ['inconsistency']],
    inconsSrc: [['accuracy', 'mistranslation'], ['consistency'], ['mistranslation']],
    endPunct: PUNCT, brackets: PUNCT, leadSpace: PUNCT, trailSpace: PUNCT, doubleSpace: PUNCT,
    doubleWord: [['linguistic', 'grammar'], ['grammar'], ['language', 'grammar'], ['fluency', 'grammar'], ['se']],
    hankana: [['style', 'style-org'], ['notation'], ['style']], zenalnum: [['style', 'style-org'], ['notation'], ['style']]
  };
  function newFilter() { return { src: '', tgt: '', regex: false, cs: false, status: '', issue: '', file: '', qaType: '', xcol: '', xmode: '', xval: '', sort: '' }; }

  // ============================================================ icons (inline SVG, no external assets)
  var IC = {
    plus: 'M12 5v14M5 12h14', open: 'M3 8h6l2 2h10v9H3zM3 8V5h6l2 2', folder: 'M3 7h6l2 2h10v10H3z',
    restore: 'M4 12a8 8 0 1 0 2.6-5.9M4 4v5h5', trash: 'M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13',
    'import': 'M12 3v12M7 10l5 5 5-5M4 20h16', editor: 'M3 5h18v14H3zM3 10h18M12 10v9', all: 'M4 5h16M4 10h16M4 15h16M4 20h16',
    play: 'M7 4l13 8-13 8z', report: 'M5 20V11M12 20V4M19 20v-6', gear: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4v6M9 14v6',
    home: 'M3 11l9-8 9 8M5 10v10h14V10', book: 'M5 4h13v16H5zM9 4v16', check: 'M4 12l5 5L20 6',
    save: 'M5 4h11l3 3v13H5zM8 4v5h7V4M8 20v-6h8v6', funnel: 'M3 5h18l-7 8v6l-4-2v-4z', doc: 'M6 3h9l4 4v14H6zM15 3v4h4M9 12h7M9 16h7', upload: 'M12 16V4M7 9l5-5 5 5M4 20h16',
    link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
    html: 'M6 3h9l4 4v14H6zM15 3v4h4', table: 'M3 5h18v14H3zM3 10h18M3 15h18M9 5v14',
    plug: 'M9 3v5M15 3v5M6 8h12v4a6 6 0 0 1-12 0zM12 18v3'
  };
  function ic(name) { return '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="' + IC[name] + '"/></svg>'; }
  function rb(id, icon, key, primary, disabled) {
    return '<button class="rb' + (primary ? ' primary' : '') + '" id="' + id + '"' + (disabled ? ' disabled' : '') + '>' + ic(icon) + '<span>' + esc(t(key)) + '</span></button>';
  }
  // a QA check's display name: built-in ones from the locale, plugin ones ("p:<plugin>.<check>") from the plugin
  function qaName(type) { return /^p:/.test(type) ? (GQ.plugin && GQ.plugin.checkName(type)) || type : t('qa.t.' + type); }
  // ribbon buttons contributed by plugins: ui.<slot> = [{ id, name, icon, onClick(api) }]
  function pluginRb(slot) {
    var l = GQ.plugin ? GQ.plugin.ui(slot) : [];
    if (!l.length) return '';
    return '<span class="rb-sep"></span>' + l.map(function (c, k) {
      return '<button class="rb" data-plrb="' + slot + ':' + k + '">' + ic(IC[c.item.icon] ? c.item.icon : 'link') + '<span>' + esc(GQ.L(c.item.name)) + '</span></button>';
    }).join('');
  }
  function wirePluginRb(root, slot) {
    var l = GQ.plugin ? GQ.plugin.ui(slot) : [];
    $$('[data-plrb^="' + slot + ':"]', root).forEach(function (b) {
      var c = l[+b.dataset.plrb.split(':')[1]];
      b.onclick = function () { if (c && typeof c.item.onClick === 'function') GQ.plugin.call(c.plugin, c.item.onClick, [GQ.plugin.api(c.plugin.id)]); };
    });
  }
  function pbar(pct) { return '<span class="pbar"><i style="width:' + Math.min(100, pct).toFixed(1) + '%"></i></span><span class="pnum">' + Math.floor(pct) + '%</span>'; }
  function kv(k, vHtml) { return '<dt>' + esc(k) + '</dt><dd>' + vHtml + '</dd>'; }

  // ============================================================ generic UI helpers
  function busy(msg) { $('#busyMsg').textContent = msg || ''; $('#busyBar').style.width = '0'; $('#busy').hidden = false; }
  function busyProgress(f) { $('#busyBar').style.width = Math.round(f * 100) + '%'; }
  function idle() { $('#busy').hidden = true; }
  var toastTimer = 0;
  function toast(msg, kind) {
    var el = $('#toast');
    el.textContent = msg;
    el.className = kind || '';
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, kind === 'err' ? 7000 : 3200);
  }
  function fail(e) {
    idle();
    if (e && e.name === 'AbortError') return;      // user cancelled a picker
    console.error(e);
    toast(t('err.generic', { msg: (e && e.message) || String(e) }), 'err');
  }
  function openDialog(html, setup) {
    var d = $('#dlg');
    d.innerHTML = html;
    return new Promise(function (res) {
      function close(v) { d.oncancel = null; if (d.open) d.close(); d.innerHTML = ''; res(v); }
      d.oncancel = function (e) { e.preventDefault(); close(null); };
      $$('[data-close]', d).forEach(function (b) { b.onclick = function () { close(null); }; });
      if (setup) setup(d, close);
      d.showModal();
    });
  }
  function confirmDlg(msg, okLabel) {
    return openDialog('<div class="dlg-body"><p class="pre">' + esc(msg) + '</p></div><div class="dlg-foot">' +
      '<button class="btn ghost" data-close>' + t('common.cancel') + '</button><button class="btn primary" id="cfOk">' + esc(okLabel || t('common.ok')) + '</button></div>',
      function (d, close) { $('#cfOk', d).onclick = function () { close(true); }; });
  }
  function pickFiles(accept, multiple) {
    return new Promise(function (res) {
      var inp = $('#filePick');
      inp.value = '';
      inp.accept = accept || '';
      inp.multiple = !!multiple;
      inp.onchange = function () { res(Array.prototype.slice.call(inp.files)); };
      inp.click();
    });
  }
  function fillSelect(el, opts, val) {
    el.innerHTML = opts.map(function (o) { return '<option value="' + esc(o[0]) + '">' + esc(o[1]) + '</option>'; }).join('');
    el.value = val;
    if (el.value !== String(val)) el.selectedIndex = 0;
  }
  function storageLabel(kind, name) { return kind === 'dir' ? t('storage.dirNamed', { name: name || '' }) : t('storage.idb'); }
  function fmtSize(n) { return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; }
  function scoreText(v) { return v == null ? '–' : GQ.fmtDec(v, 2) + '%'; }
  function safeName(s) { return String(s).replace(/[\\/:*?"<>|]+/g, '_'); }
  function stamp() { var d = new Date(); function z(n) { return n < 10 ? '0' + n : n; } return d.getFullYear() + '' + z(d.getMonth() + 1) + z(d.getDate()) + '_' + z(d.getHours()) + z(d.getMinutes()); }

  // ============================================================ plugins: list, status, on/off (per PC)
  function pluginsDlg() {
    var P = GQ.plugin, list = P ? P.list() : [], errs = P ? P.loadErrors() : [], h = '<div class="dlg-head">' + t('plug.title') + '</div><div class="dlg-body plug-dlg">';
    if (!list.length && !errs.length) h += '<div class="empty box">' + t('plug.none') + '</div>';
    list.forEach(function (r) {
      var d = r.def, what = [];
      if (r.checks.length) what.push(t('plug.wChecks', { n: r.checks.length }));
      if (Object.keys(r.workers).length) what.push(t('plug.wWorkers'));
      var u = d.ui || {};
      if (u.homeRibbon || u.overviewRibbon || u.settingsTab || u.editorPane || u.overviewInfo) what.push(t('plug.wUi'));
      if (d.hooks) what.push(t('plug.wHooks'));
      var st = r.status === 'off' ? t('plug.stOff') : r.errors.length ? t('plug.stError') : t('plug.stOk');
      h += '<div class="plug' + (r.on ? '' : ' off') + '"><label class="chk"><input type="checkbox" data-plon="' + esc(r.id) + '"' + (r.on ? ' checked' : '') + '><span><b>' + esc(GQ.L(d.name)) +
        '</b> <span class="muted mono">' + esc(r.id) + ' ' + esc(d.version || '') + '</span></span></label><span class="plug-st ' + (r.status === 'off' ? 'off' : r.errors.length ? 'err' : 'ok') + '">' + esc(st) + '</span>' +
        (d.description ? '<p>' + esc(GQ.L(d.description)) + '</p>' : '') +
        '<p class="hint">' + esc(what.join(' · ') || '–') + ' · <span class="mono">plugins/' + esc(r.path) + '</span></p>' +
        (r.qaStats ? '<p class="hint">' + Object.keys(r.qaStats).map(function (ty) { var q = r.qaStats[ty]; return esc(qaName(ty)) + ': ' + t('plug.qaStat', { n: fmt(q.n), ms: fmt(q.ms) }) + (q.capped ? ' ' + t('plug.capped') : ''); }).join(' · ') + '</p>' : '') +
        r.errors.map(function (e) { return '<div class="plug-err">' + esc(e) + '</div>'; }).join('') + '</div>';
    });
    errs.forEach(function (e) {
      h += '<div class="plug"><b class="mono">plugins/' + esc(e.path || '?') + '</b><span class="plug-st err">' + t('plug.stFailed') + '</span><div class="plug-err">' + esc(e.error) + '</div></div>';
    });
    h += '<p class="hint">' + t('plug.howto') + '</p></div><div class="dlg-foot"><span class="hint grow" id="plReload" hidden>' + t('plug.reload') + '</span><button class="btn ghost" data-close>' + t('common.close') + '</button></div>';
    openDialog(h, function (d) {
      $('.plug-dlg', d).onchange = function (e) {
        var id = e.target.dataset && e.target.dataset.plon;
        if (!id) return;
        GQ.plugin.setEnabled(id, e.target.checked);
        $('#plReload', d).hidden = false;
      };
    });
  }

  // ============================================================ views
  var RENDER = {};
  function show(v, pg) {
    if (PAGES.indexOf(v) >= 0) { pg = v; v = 'ph'; }
    view = v;
    if (pg) page = pg;
    $$('.view').forEach(function (s) { s.hidden = s.id !== 'view-' + v; });
    $$('#tabs .tab').forEach(function (b) { b.classList.toggle('on', b.dataset.view === v); });
    if (v === 'home') renderHome();
    else if (v === 'ph' && GQ.P) {
      renderNav();
      $$('.ph-page').forEach(function (p) { p.hidden = p.id !== 'page-' + page; });
      RENDER[page]();
    }
    else if (v === 'editor' && grid) { onGridResize(); grid.layout(); grid.renderHead(); grid.invalidate(); }
    updateStatusbar();
  }

  // ============================================================ dashboard (project list)
  function recById(id) { for (var i = 0; i < homeList.length; i++) if (homeList[i].id === id) return homeList[i]; return null; }
  function renderHome() {
    GQ.store.list().then(function (list) {
      homeList = list;
      if (!recById(selRec)) selRec = list.length ? list[0].id : null;
      var h = '<div class="ribbon">' + rb('hNew', 'plus', 'rb.new', true) + rb('hOpenSel', 'open', 'rb.open') +
        (GQ.store.canUseFolders() ? rb('hOpen', 'folder', 'rb.openFolder') : '') + rb('hRestore', 'restore', 'rb.restore') +
        '<span class="rb-sep"></span>' + rb('hDel', 'trash', 'rb.delete') + pluginRb('homeRibbon') + '<span class="rb-sep"></span>' + rb('hPlugins', 'plug', 'plug.title') + '<span class="grow"></span><span class="privacy">' + t('home.privacy') + '</span></div>' +
        '<div class="dash"><div class="dash-list"><h1>' + t('dash.title') + '</h1>';
      if (!list.length) h += '<div class="empty box">' + t('home.none') + '</div>';
      else {
        h += '<table class="tbl pick"><thead><tr><th>' + t('home.colName') + '</th><th>' + t('home.colLang') + '</th><th>' + t('home.colProgress') +
          '</th><th class="num">' + t('home.colSegs') + '</th><th class="num">' + t('home.colIssues') + '</th><th>' + t('home.colStorage') +
          '</th><th>' + t('home.colUpdated') + '</th></tr></thead><tbody>';
        list.forEach(function (r) {
          h += '<tr data-id="' + esc(r.id) + '"' + (r.id === selRec ? ' class="on"' : '') + '><td><b>' + esc(r.name) + '</b></td><td>' + esc(r.srcLang || '') + ' → ' + esc(r.tgtLang || '') +
            '</td><td class="prog">' + pbar(r.segs ? (r.reviewed || 0) / r.segs * 100 : 0) + '</td><td class="num">' + fmt(r.segs || 0) + '</td><td class="num">' + fmt(r.issues || 0) +
            '</td><td>' + esc(storageLabel(r.kind, r.handle && r.handle.name)) + '</td><td>' + esc(GQ.fmtDate(r.updated)) + '</td></tr>';
        });
        h += '</tbody></table>';
      }
      h += '</div><aside class="dash-detail" id="hDetail"></aside></div>';
      var root = $('#view-home');
      root.innerHTML = h;
      $('#hNew').onclick = function () { newProjectDlg(); };
      wirePluginRb(root, 'homeRibbon');
      $('#hPlugins').onclick = pluginsDlg;
      $('#hOpenSel').onclick = function () { var r = recById(selRec); if (r) openRec(r); };
      if ($('#hOpen')) $('#hOpen').onclick = openFolder;
      $('#hRestore').onclick = restoreBackup;
      $('#hDel').onclick = function () {
        var rec = recById(selRec);
        if (!rec) return;
        confirmDlg(t(rec.kind === 'dir' ? 'home.confirmForget' : 'home.confirmDelete', { name: rec.name }), t(rec.kind === 'dir' ? 'home.forget' : 'rb.delete'))
          .then(function (ok) { if (ok) return proj.remove(rec).then(renderHome); }).catch(fail);
      };
      var tb = $('tbody', root);
      if (tb) {
        tb.onclick = function (e) {
          var tr = e.target.closest('tr');
          if (!tr) return;
          selRec = tr.dataset.id;
          $$('tr', tb).forEach(function (x) { x.classList.toggle('on', x === tr); });
          renderHomeDetail();
        };
        tb.ondblclick = function (e) { var tr = e.target.closest('tr'), r = tr && recById(tr.dataset.id); if (r) openRec(r); };
      }
      renderHomeDetail();
    });
  }
  function renderHomeDetail() {
    var r = recById(selRec), el = $('#hDetail');
    if (!el) return;
    $('#hOpenSel').disabled = $('#hDel').disabled = !r;
    $('#hDel span').textContent = t(r && r.kind === 'dir' ? 'home.forget' : 'rb.delete');
    if (!r) { el.innerHTML = '<div class="card-title">' + t('home.details') + '</div><div class="empty">' + t('home.selectHint') + '</div>'; return; }
    el.innerHTML = '<div class="card-title">' + t('home.details') + '</div><h2>' + esc(r.name) + '</h2><dl class="kv">' +
      kv(t('home.colLang'), esc((r.srcLang || '') + ' → ' + (r.tgtLang || ''))) +
      kv(t('home.colProgress'), pbar(r.segs ? (r.reviewed || 0) / r.segs * 100 : 0)) +
      kv(t('home.colSegs'), fmt(r.segs || 0)) + kv(t('home.colReviewed'), fmt(r.reviewed || 0)) + kv(t('home.colIssues'), fmt(r.issues || 0)) +
      kv(t('home.colStorage'), esc(storageLabel(r.kind, r.handle && r.handle.name))) + kv(t('home.colUpdated'), esc(GQ.fmtDate(r.updated))) +
      '</dl><button class="btn primary" id="hDetOpen">' + t('rb.open') + '</button><p class="hint">' + t('home.dblHint') + '</p>';
    $('#hDetOpen').onclick = function () { openRec(r); };
  }
  function ensurePerm(h) {
    return h.queryPermission({ mode: 'readwrite' }).then(function (s) {
      return s === 'granted' ? s : h.requestPermission({ mode: 'readwrite' });
    }).then(function (s) { if (s !== 'granted') throw new Error(t('err.permission')); });
  }
  function openRec(rec) {
    var p = rec.handle ? ensurePerm(rec.handle) : Promise.resolve();
    p.then(function () {
      busy(t('busy.opening'));
      return proj.open(rec, function (name) { $('#busyMsg').textContent = t('busy.reading', { name: name }); });
    }).then(idle).catch(fail);
  }
  function openFolder() {
    window.showDirectoryPicker({ mode: 'readwrite' }).then(function (h) {
      busy(t('busy.opening'));
      return proj.open({ handle: h }).catch(function (e) {
        if (/project\.json/.test(e.message)) throw new Error(t('err.noProjectInFolder'));
        throw e;
      });
    }).then(idle).catch(fail);
  }
  function restoreBackup() {
    pickFiles('.json,.gqa', false).then(function (files) {
      if (!files.length) return;
      busy(t('busy.reading', { name: files[0].name }));
      return files[0].text().then(function (txt) { return proj.importBackup(txt, null); }).then(idle);
    }).catch(function (e) { fail(/backup|JSON/i.test(String(e && e.message)) ? new Error(t('err.backup')) : e); });
  }
  var LANGS = ['en', 'en-US', 'en-GB', 'ja', 'zh-CN', 'zh-TW', 'ko', 'de', 'fr', 'es', 'it', 'pt-BR', 'ru', 'th', 'vi', 'id'];
  // pre (optional), from a plugin (api.newProject): { name, srcLang, tgtLang, modelId, info: [[label, text]], plugins: { <plugin id>: data } }
  function newProjectDlg(pre) {
    pre = pre && (pre.name || pre.plugins) ? pre : {};
    var folders = GQ.store.canUseFolders();
    var h = '<div class="dlg-head">' + t('new.title') + '</div><div class="dlg-body form">' +
      '<div class="frow"><label>' + t('new.name') + '</label><input id="npName" class="inp" placeholder="' + esc(t('new.namePh')) + '" value="' + esc(pre.name || '') + '"></div>' +
      (pre.info || []).map(function (r) { return '<div class="frow"><label>' + esc(r[0]) + '</label><span class="np-info">' + esc(r[1]) + '</span></div>'; }).join('') +
      '<div class="frow"><label>' + t('new.src') + '</label><input id="npSrc" class="inp short" list="langList" value="' + esc(pre.srcLang || 'en') + '"></div>' +
      '<div class="frow"><label>' + t('new.tgt') + '</label><input id="npTgt" class="inp short" list="langList" value="' + esc(pre.tgtLang || 'ja') + '"></div>' +
      '<datalist id="langList">' + LANGS.map(function (l) { return '<option value="' + l + '">'; }).join('') + '</datalist>' +
      '<div class="frow"><label>' + t('new.model') + '</label><select id="npModel" class="sel">' +
      GQ.models.map(function (m) { return '<option value="' + m.id + '"' + (m.id === pre.modelId ? ' selected' : '') + '>' + esc(GQ.L(m.name)) + '</option>'; }).join('') + '</select></div>' +
      '<div class="frow top"><label>' + t('new.storage') + '</label><div class="radios">' +
      (folders ? '<label class="radio"><input type="radio" name="npSt" value="dir" checked><span><b>' + t('new.storageDir') + '</b><small>' + t('new.storageDirHint') + '</small></span></label>' : '') +
      '<label class="radio"><input type="radio" name="npSt" value="idb"' + (folders ? '' : ' checked') + '><span><b>' + t('new.storageIdb') + '</b><small>' + t('new.storageIdbHint') + '</small></span></label>' +
      '</div></div></div><div class="dlg-foot"><button class="btn ghost" data-close>' + t('common.cancel') + '</button><button class="btn primary" id="npOk">' + t('new.create') + '</button></div>';
    openDialog(h, function (d, close) {
      setTimeout(function () { var el = $('#npName', d); if (el) el.focus(); }, 30);
      $('#npOk', d).onclick = function () {
        var name = $('#npName', d).value.trim();
        if (!name) { $('#npName', d).classList.add('bad'); $('#npName', d).focus(); return; }
        var o = { name: name, srcLang: $('#npSrc', d).value.trim() || 'en', tgtLang: $('#npTgt', d).value.trim() || 'ja', modelId: $('#npModel', d).value,
          plugins: pre.plugins || null };
        var kind = ($('input[name=npSt]:checked', d) || {}).value;
        var p = Promise.resolve(null);
        if (kind === 'dir') {
          p = window.showDirectoryPicker({ mode: 'readwrite' }).then(function (h2) {
            return h2.getFileHandle('project.json').then(function () { throw new Error(t('new.folderHasProject')); },
              function (e) { if (e.name === 'NotFoundError') return h2; throw e; });
          });
        }
        p.then(function (h2) { o.handle = h2; close(true); return proj.create(o); }).catch(fail);
      };
    });
  }

  // ============================================================ project home: navigation
  var NAV = [['overview', 'home', 'nav.overview'], ['docs', 'doc', 'nav.docs'], ['terms', 'book', 'nav.terms'],
    ['qa', 'check', 'nav.qa'], ['report', 'report', 'nav.report'], ['settings', 'gear', 'nav.settings']];
  function renderNav() {
    $('#phNav').innerHTML = NAV.map(function (n) {
      return '<button data-page="' + n[0] + '"' + (n[0] === page ? ' class="on"' : '') + '>' + ic(n[1]) + '<span>' + esc(t(n[2])) + '</span></button>';
    }).join('');
  }

  // ---- overview
  RENDER.overview = function () {
    var P = GQ.P, m = P.meta, s = proj.stats(), pct = s.segs ? s.done / s.segs * 100 : 0;
    var h = '<div class="ribbon">' + rb('ovEditor', 'editor', 'rb.openEditor', true, !P.n) + rb('ovImport', 'import', 'rb.import') +
      rb('ovQa', 'play', 'rb.runQa', false, !P.n) + rb('ovReport', 'report', 'nav.report') + '<span class="rb-sep"></span>' + rb('ovBackup', 'save', 'rb.backup') + pluginRb('overviewRibbon') + '</div>' +
      '<div class="page-in"><h1>' + esc(m.name) + '</h1><div class="ov-grid"><div class="card"><div class="card-title">' + t('overview.project') + '</div><dl class="kv">' +
      kv(t('home.colLang'), esc(m.srcLang + ' → ' + m.tgtLang)) + kv(t('report.model'), esc(GQ.L(m.model.name))) +
      kv(t('nav.docs'), fmt(m.files.length)) + kv(t('nav.terms'), fmt(m.glossary.length)) +
      kv(t('home.colStorage'), esc(storageLabel(P.st.kind, P.st.h && P.st.h.name))) + kv(t('overview.created'), esc(GQ.fmtDate(m.created))) +
      pluginInfo() + '</dl></div>' +
      '<div class="card"><div class="card-title">' + t('home.colProgress') + '</div><div class="ov-prog">' + pbar(pct) + '</div><dl class="kv">' +
      kv(t('report.segs'), fmt(s.done) + ' / ' + fmt(s.segs)) + kv(t('report.words'), fmt(s.reviewedWords) + ' / ' + fmt(s.words)) +
      kv(t('status.1'), fmt(s.ok)) + kv(t('status.2'), fmt(s.ng)) + kv(t('status.4'), fmt(s.ask)) + kv(t('status.5'), fmt(s.excluded)) +
      kv(t('side.qa'), P.qa ? fmt(P.qa.seg.length) : '<span class="muted">' + t('overview.qaNotRun') + '</span>') + '</dl></div></div>' +
      '<h3>' + t('overview.quality') + '</h3>' + reportSummary(s) + '</div>';
    $('#page-overview').innerHTML = h;
    $('#ovEditor').onclick = function () { openDoc(null); };
    $('#ovImport').onclick = pickAndImport;
    $('#ovQa').onclick = function () { runQaNow().then(function () { show('qa'); }); };
    $('#ovReport').onclick = function () { show('report'); };
    $('#ovBackup').onclick = backupNow;
    wirePluginRb($('#page-overview'), 'overviewRibbon');
  };
  // ui.overviewInfo(api) -> [[label, text]]: lines in the overview's project card
  function pluginInfo() {
    var h = '';
    (GQ.plugin ? GQ.plugin.ui('overviewInfo') : []).forEach(function (c) {
      if (typeof c.item !== 'function') return;
      var rows = GQ.plugin.call(c.plugin, c.item, [GQ.plugin.api(c.plugin.id)]);
      if (Array.isArray(rows)) rows.forEach(function (r) { if (r && r.length === 2) h += kv(String(r[0]), esc(String(r[1]))); });
    });
    return h;
  }
  function backupNow() {
    var P = GQ.P;
    busy(t('busy.export'));
    proj.exportBlob().then(function (b) { idle(); GQ.download(safeName(P.meta.name) + '_' + stamp() + '.gqa.json', b); }).catch(fail);
  }

  // ---- documents ("Translations")
  RENDER.docs = function () {
    var P = GQ.P, s = proj.stats(), files = P.meta.files;
    if (selDoc >= files.length) selDoc = -1;
    var h = '<div class="ribbon">' + rb('dcImport', 'import', 'rb.import', true) + rb('dcOpen', 'editor', 'rb.openEditor', false, selDoc < 0) +
      rb('dcAll', 'all', 'rb.openAll', false, !P.n) + '<span class="rb-sep"></span>' + rb('dcReimp', 'restore', 'rb.reimport', false, selDoc < 0) + rb('dcRemove', 'trash', 'rb.remove', false, selDoc < 0) + '</div>' +
      '<div class="page-in wide"><h1>' + t('nav.docs') + '</h1>';
    if (!files.length) h += '<div class="empty box drop">' + t('project.noFiles') + '<br><small>' + t('project.importHint') + '</small></div>';
    else {
      h += '<table class="tbl pick"><thead><tr><th>' + t('home.colName') + '</th><th>' + t('home.colProgress') + '</th><th class="num">' + t('report.segs') +
        '</th><th class="num">' + t('report.words') + '</th><th class="num">' + t('report.errors') + '</th><th class="num">' + t('report.score') + '</th><th>' +
        t('project.colFormat') + '</th><th class="num">' + t('docs.colVersion') + '</th><th>' + t('project.colImported') + '</th></tr></thead><tbody>';
      files.forEach(function (f, k) {
        var x = s.files[k];
        h += '<tr data-k="' + k + '"' + (k === selDoc ? ' class="on"' : '') + '><td><span class="doc-ic">' + ic('doc') + '</span><b>' + esc(f.name) + '</b></td><td class="prog">' +
          pbar(x.segs ? x.done / x.segs * 100 : 0) + '</td><td class="num">' + fmt(f.count) + '</td><td class="num">' + fmt(f.words) + '</td><td class="num">' + fmt(x.issues) +
          '</td><td class="num">' + scoreText(x.score) + '</td><td>' + esc(f.format) + '</td><td class="num">' + (f.version || 1) + '</td><td>' + esc(GQ.fmtDate(f.importedAt)) + '</td></tr>';
      });
      h += '</tbody></table><p class="hint">' + t('docs.hint') + '</p>';
    }
    h += '</div>';
    var root = $('#page-docs');
    root.innerHTML = h;
    $('#dcImport').onclick = pickAndImport;
    $('#dcOpen').onclick = function () { if (selDoc >= 0) openDoc(selDoc); };
    $('#dcAll').onclick = function () { openDoc(null); };
    $('#dcReimp').onclick = function () { if (selDoc >= 0) reimportDoc(selDoc); };
    $('#dcRemove').onclick = function () {
      if (selDoc < 0) return;
      var k = selDoc, f = files[k];
      confirmDlg(t('project.confirmRemove', { name: f.name }), t('rb.remove')).then(function (ok) {
        if (!ok) return;
        busy(t('busy.saving'));
        selDoc = -1; page = 'docs';
        return proj.removeFile(k).then(idle);
      }).catch(fail);
    };
    var tb = $('tbody', root);
    if (tb) {
      tb.onclick = function (e) {
        var tr = e.target.closest('tr');
        if (!tr) return;
        selDoc = +tr.dataset.k;
        $$('tr', tb).forEach(function (x) { x.classList.toggle('on', x === tr); });
        $('#dcOpen').disabled = $('#dcRemove').disabled = $('#dcReimp').disabled = false;
      };
      tb.ondblclick = function (e) { var tr = e.target.closest('tr'); if (tr) openDoc(+tr.dataset.k); };
    }
  };
  function openDoc(k, issue) {
    toFreeTab();
    F = newFilter();
    F.file = k == null ? '' : String(k);
    F.issue = issue || '';
    $('#fSrc').value = ''; $('#fTgt').value = ''; $('#fRegex').checked = false; $('#fCase').checked = false;
    fillFilterOptions();
    show('editor');
    applyFilter();
    if (grid.count) grid.select(0);
    grid.focus();
  }
  function pickAndImport() { pickFiles(ACCEPT, true).then(function (f) { if (f.length) return importFiles(f); }).catch(fail); }

  // ---- term base: entries are edited one by one or imported; the editor shows the hits of each segment
  var termIx = null, termQ = '';
  function terms() {      // index for the editor — the same matcher the QA check uses
    var P = GQ.P;
    if (!termIx) termIx = GQ.wk.termIndex(P ? P.meta.glossary : [], P ? P.meta.termOpts : null);
    return termIx;
  }
  function termsChanged() {
    termIx = null;
    return proj.saveMeta().then(function () {
      if (grid) grid.invalidate();
      if (curIdx >= 0) renderSide();
      if (view === 'ph' && page === 'terms') RENDER.terms();
    });
  }
  function termMarks(s, g) {      // underline the terms of a segment: in the source, and their translations in the target
    var ix = terms();
    if (!ix.count) return null;
    var hits = GQ.wk.termHits(ix, s);
    if (!hits.length) return null;
    var ms = [], mt = [], gl = g.toLowerCase();
    hits.forEach(function (h) {
      var used = false, x, p;
      for (x = 0; x < h.gr.ok.length; x++) { p = gl.indexOf(h.gr.ok[x].tl); if (p >= 0) { used = true; mt.push([p, p + h.gr.ok[x].tl.length, 'tm ok']); break; } }
      for (x = 0; x < h.gr.bad.length; x++) { p = gl.indexOf(h.gr.bad[x].tl); if (p >= 0) mt.push([p, p + h.gr.bad[x].tl.length, 'tm bad']); }
      ms.push([h.at, h.at + h.len, 'tm' + (h.gr.ok.length && !used ? ' miss' : '')]);
    });
    return { s: ms, t: mt };
  }
  function sameTerm(a, b) { return a.s.toLowerCase() === b.s.toLowerCase() && a.t.toLowerCase() === b.t.toLowerCase() && !!a.f === !!b.f; }
  function termDialog(k, pre) {      // k: index of the entry to edit, or null for a new one
    var P = GQ.P, g = k != null ? P.meta.glossary[k] : (pre || {});
    var h = '<div class="dlg-head">' + t(k != null ? 'terms.edit' : 'terms.new') + '</div><div class="dlg-body form">' +
      '<div class="frow"><label>' + t('terms.src') + ' (' + esc(P.meta.srcLang) + ')</label><input id="tdS" class="inp" value="' + esc(g.s || '') + '"></div>' +
      '<div class="frow"><label>' + t('terms.tgt') + ' (' + esc(P.meta.tgtLang) + ')</label><input id="tdT" class="inp" value="' + esc(g.t || '') + '"></div>' +
      '<div class="frow"><label></label><label class="chk"><input type="checkbox" id="tdF"' + (g.f ? ' checked' : '') + '><span>' + t('terms.forbiddenChk') + '</span></label></div>' +
      '<div class="frow top"><label>' + t('terms.note') + '</label><textarea id="tdN" class="inp" rows="2">' + esc(g.n || '') + '</textarea></div>' +
      '</div><div class="dlg-foot"><button class="btn ghost" data-close>' + t('common.cancel') + '</button><button class="btn primary" id="tdOk">' + t('common.save') + '</button></div>';
    return openDialog(h, function (d, close) {
      setTimeout(function () { var el = $(g.s && !g.t ? '#tdT' : '#tdS', d); if (el) el.focus(); }, 30);
      $('#tdOk', d).onclick = function () {
        var e = { s: $('#tdS', d).value.trim(), t: $('#tdT', d).value.trim(), n: $('#tdN', d).value.trim(), f: $('#tdF', d).checked ? 1 : 0 };
        if (!e.s || !e.t) { toast(t('terms.required'), 'err'); return; }
        if (P.meta.glossary.some(function (x, i) { return i !== k && sameTerm(x, e); })) { toast(t('terms.dup'), 'err'); return; }
        if (k != null) P.meta.glossary[k] = e; else P.meta.glossary.push(e);
        close(true);
        termsChanged().catch(fail);
      };
    });
  }
  function drawTermList() {
    var P = GQ.P, g = P.meta.glossary, q = termQ.trim().toLowerCase(), shown = 0, total = 0, h = '';
    for (var k = 0; k < g.length; k++) {
      var x = g[k];
      if (q && (x.s + '\n' + x.t + '\n' + (x.n || '')).toLowerCase().indexOf(q) < 0) continue;
      total++;
      if (shown >= 500) continue;
      shown++;
      h += '<tr data-k="' + k + '"' + (x.f ? ' class="forb"' : '') + '><td class="num">' + (k + 1) + '</td><td>' + esc(x.s) + '</td><td>' + esc(x.t) + '</td><td>' +
        (x.f ? '<span class="forb-tag">' + t('terms.forbidden') + '</span>' : '') + '</td><td class="muted">' + esc(x.n || '') + '</td><td class="act"><button class="link" data-act="edit">' +
        t('issue.editBtn') + '</button><button class="link danger" data-act="del">' + t('issue.delBtn') + '</button></td></tr>';
    }
    $('#tmList').innerHTML = !g.length ? '<div class="empty box">' + t('terms.none') + '<br><small>' + t('qa.glossaryHint') + '</small></div>' :
      '<table class="tbl hover"><thead><tr><th class="num">#</th><th>' + t('terms.src') + ' (' + esc(P.meta.srcLang) + ')</th><th>' + t('terms.tgt') + ' (' + esc(P.meta.tgtLang) +
      ')</th><th>' + t('terms.forbidden') + '</th><th>' + t('terms.note') + '</th><th></th></tr></thead><tbody>' + h + '</tbody></table>' +
      (total > shown ? '<p class="hint">' + t('terms.showing', { n: shown, total: fmt(total) }) + '</p>' : '') + (total ? '' : '<div class="empty">' + t('terms.noMatch') + '</div>');
  }
  RENDER.terms = function () {
    var P = GQ.P, g = P.meta.glossary, forb = g.filter(function (x) { return x.f; }).length;
    var h = '<div class="ribbon">' + rb('tmNew', 'plus', 'terms.add', true) + rb('tmImport', 'import', 'rb.import') + rb('tmExport', 'save', 'terms.export', false, !g.length) +
      '<span class="rb-sep"></span>' + rb('tmClear', 'trash', 'qa.glossaryClear', false, !g.length) + '</div>' +
      '<div class="page-in wide"><h1>' + t('nav.terms') + '</h1><div class="row head"><input id="tmQ" class="inp" type="search" placeholder="' + esc(t('terms.search')) + '" value="' + esc(termQ) +
      '"><span class="muted">' + t('terms.count', { n: fmt(g.length), f: fmt(forb) }) + '</span><span class="grow"></span><label class="chk"><input type="checkbox" id="tmSuffix"' +
      ((P.meta.termOpts || {}).suffix === false ? '' : ' checked') + '><span>' + t('terms.suffix') + '</span></label></div><div id="tmList"></div></div>';
    var root = $('#page-terms');
    root.innerHTML = h;
    drawTermList();
    $('#tmNew').onclick = function () { termDialog(null); };
    $('#tmImport').onclick = importTerms;
    $('#tmExport').onclick = function () {
      csvOut(safeName(P.meta.name) + '_terms_' + stamp() + '.csv', [t('terms.src'), t('terms.tgt'), t('terms.forbidden'), t('terms.note')],
        g.map(function (x) { return [x.s, x.t, x.f ? '1' : '', x.n || '']; }));
    };
    $('#tmClear').onclick = function () {
      confirmDlg(t('terms.confirmClear', { n: fmt(g.length) }), t('qa.glossaryClear')).then(function (ok) {
        if (ok) { P.meta.glossary = []; return termsChanged(); }
      }).catch(fail);
    };
    $('#tmQ').oninput = function () { termQ = this.value; drawTermList(); };
    $('#tmSuffix').onchange = function () { P.meta.termOpts = { suffix: this.checked }; termsChanged().catch(fail); };
    $('#tmList').onclick = function (e) {
      var b = e.target.closest('[data-act]');
      if (!b) return;
      var k = +b.closest('tr').dataset.k;
      if (b.dataset.act === 'edit') termDialog(k);
      else { P.meta.glossary.splice(k, 1); termsChanged().catch(fail); }
    };
  };
  // Import: tables (TSV / CSV / Excel) with a column mapping, or TBX. Appends by default; duplicates are left out.
  function termImportDialog(name, info, count) {
    var first = info ? (info.preview[0] || []) : [], g = { src: 0, tgt: 1, note: -1, forb: -1, header: false };
    first.forEach(function (v, k) {
      var s = String(v || '').trim().toLowerCase();
      if (/^(source|src|原文|ソース|term$)/.test(s)) { g.src = k; g.header = true; }
      else if (/^(target|tgt|訳文|ターゲット|translation)/.test(s)) { g.tgt = k; g.header = true; }
      else if (/^(forbidden|禁止)/.test(s)) { g.forb = k; g.header = true; }
      else if (/^(note|notes|comment|メモ|備考|コメント|definition|定義)/.test(s)) { g.note = k; g.header = true; }
    });
    if (info && g.note < 0 && g.forb !== 2 && info.cols > 2 && !g.header) g.note = 2;        // OmegaT glossary files: source, target, comment
    function opts(sel, none) {
      var h = none ? '<option value="-1">' + t('import.none') + '</option>' : '';
      for (var c = 0; c < info.cols; c++) {
        var sample = String(first[c] == null ? '' : first[c]).slice(0, 24);
        h += '<option value="' + c + '"' + (c === sel ? ' selected' : '') + '>' + colName(c) + (sample ? ': ' + esc(sample) : '') + '</option>';
      }
      return h;
    }
    var h = '<div class="dlg-head">' + t('terms.impTitle') + ' — ' + esc(name) + '</div><div class="dlg-body form">';
    if (info) {
      h += '<div class="frow"><label>' + t('terms.src') + '</label><select id="tiS" class="sel">' + opts(g.src) + '</select></div>' +
        '<div class="frow"><label>' + t('terms.tgt') + '</label><select id="tiT" class="sel">' + opts(g.tgt) + '</select></div>' +
        '<div class="frow"><label>' + t('terms.note') + '</label><select id="tiN" class="sel">' + opts(g.note, true) + '</select></div>' +
        '<div class="frow"><label>' + t('terms.forbidden') + '</label><select id="tiF" class="sel">' + opts(g.forb, true) + '</select></div>' +
        '<div class="frow"><label></label><label class="chk"><input type="checkbox" id="tiH"' + (g.header ? ' checked' : '') + '><span>' + t('import.header') + '</span></label></div>';
    } else h += '<p>' + t('terms.impCount', { n: fmt(count) }) + '</p>';
    h += '<div class="frow top"><label>' + t('terms.mode') + '</label><div class="radios"><label class="radio"><input type="radio" name="tiM" value="append" checked><span><b>' + t('terms.append') +
      '</b></span></label><label class="radio"><input type="radio" name="tiM" value="replace"><span><b>' + t('terms.replace') + '</b></span></label></div></div>' +
      '</div><div class="dlg-foot"><button class="btn ghost" data-close>' + t('common.cancel') + '</button><button class="btn primary" id="tiOk">' + t('rb.import') + '</button></div>';
    return openDialog(h, function (d, close) {
      $('#tiOk', d).onclick = function () {
        close({ mode: $('input[name=tiM]:checked', d).value,
          map: info ? { src: +$('#tiS', d).value, tgt: +$('#tiT', d).value, note: +$('#tiN', d).value, key: +$('#tiF', d).value, header: $('#tiH', d).checked } : null });
      };
    });
  }
  function importTerms() {
    var P = GQ.P;
    pickFiles('.tsv,.csv,.txt,.tab,.xlsx,.tbx', false).then(function (files) {
      if (!files.length) return;
      var file = files[0], tbx = /\.(tbx|xml)$/i.test(file.name), choice;
      busy(t('busy.reading', { name: file.name }));
      return file.arrayBuffer().then(function (buf) {
        if (tbx) return GQ.work({ op: 'parse', buf: buf, opt: { srcLang: P.meta.srcLang, tgtLang: P.meta.tgtLang } }, [buf]);
        return GQ.work({ op: 'tableLoad', buf: buf, name: file.name, key: 'tb' }, [buf]);
      }).then(function (r) {
        idle();
        return termImportDialog(file.name, tbx ? null : r, tbx ? r.count : 0).then(function (c) {
          choice = c;
          if (!c) { if (!tbx) GQ.work({ op: 'tableDrop', key: 'tb' }); return null; }
          return tbx ? r : GQ.work({ op: 'tableImport', key: 'tb', map: c.map });
        });
      }).then(function (d) {
        if (!d) return;
        var list = choice.mode === 'replace' ? [] : P.meta.glossary.slice(), seen = {}, added = 0, dup = 0;
        function key(x) { return x.s.toLowerCase() + '\u0001' + x.t.toLowerCase() + '\u0001' + (x.f ? 1 : 0); }
        list.forEach(function (x) { seen[key(x)] = 1; });
        for (var i = 0; i < d.count; i++) {
          var s = (d.src[i] || '').trim(), tt = (d.tgt[i] || '').trim();
          if (!s || !tt || s.charAt(0) === '#') continue;
          var e = { s: s, t: tt, n: (d.note[i] || '').trim(), f: /^(1|true|yes|y|x|○|✓|禁止|forbidden)$/i.test((d.key[i] || '').trim()) ? 1 : 0 };
          if (seen[key(e)]) { dup++; continue; }
          seen[key(e)] = 1; list.push(e); added++;
        }
        P.meta.glossary = list;
        return termsChanged().then(function () { toast(t('terms.imported', { n: fmt(added), d: fmt(dup) })); });
      });
    }).catch(fail);
  }

  // ---- QA: settings, and the list of errors and warnings with bulk "ignore" (memoQ's "エラーと警告の解決")
  var qv = { type: '', ign: 'open', q: '', page: 0, sel: -1 }, QA_PAGE = 200;
  function runQaNow() {
    busy(t('busy.qa'));
    return proj.runQa(busyProgress).then(function (q) {
      idle(); qv.sel = -1; qv.page = 0;
      var pe = GQ.plugin ? GQ.plugin.lastQaErrors() : [];
      if (pe.length) toast(t('qa.done', { n: fmt(q.seg.length), ms: fmt(q.ms) }) + ' ' + t('plug.qaErr', { names: pe.join(', ') }), 'err');
      else toast(t('qa.done', { n: fmt(q.seg.length), ms: fmt(q.ms) }));
      return q;
    }).catch(fail);
  }
  function jumpToSegment(i, sidePane) {
    show('editor');
    if (!grid.selectIdx(i)) { clearFilter(true); grid.selectIdx(i); }
    if (sidePane) { pane = sidePane; renderSide(); }
    grid.focus();
  }
  function drawQaList() {
    var P = GQ.P, q = P.qa, box = $('#qaList');
    if (!q || !box) return;
    var idx = [], k, n = q.seg.length, needle = qv.q.trim().toLowerCase();
    for (k = 0; k < n; k++) {
      if (qv.type && q.type[k] !== qv.type) continue;
      if (qv.ign !== 'all') { var by = proj.qaIgnoredBy(q.seg[k], q.type[k], q.msg[k]); if (qv.ign === 'open' ? by : !by) continue; }
      if (needle && (q.msg[k] || '').toLowerCase().indexOf(needle) < 0 && P.src[q.seg[k]].toLowerCase().indexOf(needle) < 0) continue;
      idx.push(k);
    }
    idx.sort(function (a, b) { return q.seg[a] - q.seg[b] || a - b; });
    var pages = Math.max(1, Math.ceil(idx.length / QA_PAGE));
    if (qv.page >= pages) qv.page = pages - 1;
    var from = qv.page * QA_PAGE, part = idx.slice(from, from + QA_PAGE), h = '';
    part.forEach(function (k2) {
      var i = q.seg[k2], ign = proj.qaIgnoredBy(i, q.type[k2], q.msg[k2]);
      h += '<tr data-k="' + k2 + '" class="' + (k2 === qv.sel ? 'on' : '') + (ign ? ' ign' : '') + '"><td class="num">' + (i + 1) + '</td><td>' + esc(qaName(q.type[k2])) +
        '</td><td class="mono">' + esc(qaMsg({ k: k2, type: q.type[k2], msg: q.msg[k2] })) + '</td><td class="tx">' + esc(P.src[i].slice(0, 70)) + '</td><td class="act"><input type="checkbox" data-ign' +
        (ign ? ' checked' : '') + '></td></tr>';
    });
    box.innerHTML = idx.length ? '<table class="tbl pick qa-list"><thead><tr><th class="num">' + t('qa.colSeg') + '</th><th>' + t('qa.colType') + '</th><th>' + t('qa.colDesc') + '</th><th>' +
      t('col.source') + '</th><th class="act">' + t('issue.ignore') + '</th></tr></thead><tbody>' + h + '</tbody></table><div class="row"><span class="muted">' +
      t('qa.listShowing', { a: fmt(from + 1), b: fmt(from + part.length), n: fmt(idx.length) }) + '</span><span class="grow"></span><button class="btn small" id="qaPrev"' + (qv.page ? '' : ' disabled') +
      '>' + t('qa.prev') + '</button><button class="btn small" id="qaNext"' + (qv.page < pages - 1 ? '' : ' disabled') + '>' + t('qa.next') + '</button></div>' : '<div class="empty">' + t('qa.listEmpty') + '</div>';
    if ($('#qaPrev')) { $('#qaPrev').onclick = function () { qv.page--; drawQaList(); }; $('#qaNext').onclick = function () { qv.page++; drawQaList(); }; }
    drawQaActions();
  }
  function drawQaActions() {        // the two bulk commands follow the selected warning
    var P = GQ.P, q = P.qa, k = qv.sel, has = q && k >= 0 && k < q.seg.length, type = has ? q.type[k] : qv.type;
    var bd = $('#qaIgnDesc'), bt = $('#qaIgnType');
    if (!bd) return;
    bd.disabled = !has;
    bd.textContent = t(has && proj.hasQaRule(q.type[k], q.msg[k]) ? 'qa.unignDesc' : 'qa.ignDesc');
    bt.disabled = !type;
    bt.textContent = t(type && proj.hasQaRule(type, null) ? 'qa.unignType' : 'qa.ignType');
  }
  RENDER.qa = function () {
    var P = GQ.P, ja = /^ja/i.test(P.meta.tgtLang || ''), keepScroll = $('#page-qa').scrollTop;
    var h = '<div class="ribbon">' + rb('qaRun', 'play', 'rb.runQa', true, !P.n) + rb('qaTerms', 'book', 'nav.terms') + '</div>' +
      '<div class="page-in two wide"><div><div class="card"><div class="card-title">' + t('qa.checks') + '</div><div class="checks">';
    QA_TYPES.forEach(function (k) {
      var dis = QA_JA_ONLY[k] && !ja;
      h += '<label class="chk' + (dis ? ' dis' : '') + '"><input type="checkbox" data-qa="' + k + '"' + (P.meta.qa[k] ? ' checked' : '') + (dis ? ' disabled' : '') + '><span>' +
        esc(t('qa.t.' + k)) + (QA_JA_ONLY[k] ? ' <small>' + t('qa.jaOnly') + '</small>' : '') + '</span></label>';
    });
    var pcs = GQ.plugin ? GQ.plugin.checks() : [];
    if (pcs.length) {
      h += '</div><div class="sd-label">' + t('plug.qaGroup') + '</div><div class="checks">';
      pcs.forEach(function (c) {
        var dis = !GQ.plugin.langOk(c, P.meta);
        h += '<label class="chk' + (dis ? ' dis' : '') + '" title="' + esc(GQ.L(c.plugin.def.name)) + '"><input type="checkbox" data-qa="' + esc(c.type) + '"' + (P.meta.qa[c.type] ? ' checked' : '') +
          (dis ? ' disabled' : '') + '><span>' + esc(GQ.L(c.def.name)) + (dis ? ' <small>' + t('plug.langOff') + '</small>' : '') + '</span></label>';
      });
    }
    h += '</div><label class="chk opt"><input type="checkbox" id="qaInconsTags"' + (P.meta.qa.inconsTags ? '' : ' checked') + '><span>' + t('qa.inconsNoTags') +
      '</span></label><p class="hint">' + t('qa.glossaryCount', { n: fmt(P.meta.glossary.length) }) + '</p></div></div><div><div class="card"><div class="card-title">' + t('qa.results') + '</div>';
    if (!P.qa) h += '<div class="empty">' + t(P.n ? 'qa.none' : 'qa.noSegs') + '</div>';
    else {
      var cnt = {}, act = {}, q = P.qa, k, total = 0, totalAct = 0;
      for (k = 0; k < q.seg.length; k++) {
        var ty = q.type[k];
        cnt[ty] = (cnt[ty] || 0) + 1;
        if (!proj.qaIgnoredBy(q.seg[k], ty, q.msg[k])) act[ty] = (act[ty] || 0) + 1;
      }
      h += '<p class="muted">' + t('qa.ranAt', { at: GQ.fmtDate(q.ranAt), ms: fmt(q.ms || 0) }) + '</p><table class="tbl pick" id="qaTypes"><thead><tr><th>' + t('qa.colType') +
        '</th><th class="num">' + t('qa.colCount') + '</th><th class="num">' + t('qa.colActive') + '</th><th></th></tr></thead><tbody>';
      QA_TYPES.concat(Object.keys(cnt).filter(function (x) { return QA_TYPES.indexOf(x) < 0; }).sort()).forEach(function (ty2) {
        if (!cnt[ty2]) return;
        total += cnt[ty2]; totalAct += act[ty2] || 0;
        h += '<tr data-type="' + ty2 + '"' + (qv.type === ty2 ? ' class="on"' : '') + '><td>' + esc(qaName(ty2)) + '</td><td class="num">' + fmt(cnt[ty2]) + '</td><td class="num"><b>' + fmt(act[ty2] || 0) +
          '</b></td><td class="act"><button class="btn small" data-show="' + ty2 + '">' + t('qa.show') + '</button></td></tr>';
      });
      h += '</tbody><tfoot><tr data-type=""><td>' + t('qa.total') + '</td><td class="num">' + fmt(total) + '</td><td class="num"><b>' + fmt(totalAct) + '</b></td><td></td></tr></tfoot></table>';
      if (!total) h += '<div class="empty">' + t('qa.clean') + '</div>';
      else {
        h += '</div><div class="card"><div class="card-title">' + t('qa.resolveTitle') + '</div><div class="row head"><select id="qaFIgn" class="sel"><option value="open">' + t('qa.colActive') +
          '</option><option value="ign">' + t('qa.fIgn') + '</option><option value="all">' + t('status.all') + '</option></select><input id="qaQ" class="inp" type="search" placeholder="' + esc(t('qa.search')) +
          '" value="' + esc(qv.q) + '"><span class="grow"></span><button class="btn small" id="qaIgnDesc"></button><button class="btn small" id="qaIgnType"></button></div><div id="qaList"></div><p class="hint">' +
          t('qa.dblHint') + '</p>';
      }
    }
    h += '</div></div></div>';
    var root = $('#page-qa');
    root.innerHTML = h;
    root.scrollTop = keepScroll;
    root.onchange = function (e) {
      var k = e.target.dataset && e.target.dataset.qa;
      if (k) { P.meta.qa[k] = e.target.checked; proj.saveMeta().catch(fail); return; }
      if (e.target.id === 'qaInconsTags') { P.meta.qa.inconsTags = !e.target.checked; proj.saveMeta().catch(fail); return; }
      if (e.target.hasAttribute && e.target.hasAttribute('data-ign')) {
        var row = +e.target.closest('tr').dataset.k, q = P.qa;
        qv.sel = row;
        if (e.target.checked) proj.ignoreQa(q.seg[row], q.type[row], q.msg[row]); else proj.unignoreQa(q.seg[row], q.type[row], q.msg[row]);
        RENDER.qa();
      }
    };
    root.onclick = function (e) {
      var b = e.target.closest('[data-show]');
      if (b) {
        toFreeTab();
        F = newFilter();
        F.qaType = b.dataset.show;
        $('#fSrc').value = ''; $('#fTgt').value = '';
        fillFilterOptions();
        show('editor');
        applyFilter();
        if (grid.count) grid.select(0);
        pane = 'qa';
        renderSide();
        return;
      }
      var tr = e.target.closest('tr');
      if (!tr || e.target.tagName === 'INPUT') return;
      if (tr.closest('#qaTypes') && tr.dataset.type != null) { qv.type = tr.dataset.type; qv.page = 0; qv.sel = -1; RENDER.qa(); return; }
      if (tr.closest('#qaList') && tr.dataset.k != null) {
        qv.sel = +tr.dataset.k;
        $$('#qaList tbody tr').forEach(function (x) { x.classList.toggle('on', x === tr); });
        drawQaActions();
      }
    };
    root.ondblclick = function (e) {
      var tr = e.target.closest('#qaList tbody tr');
      if (tr && e.target.tagName !== 'INPUT') jumpToSegment(P.qa.seg[+tr.dataset.k], 'qa');
    };
    $('#qaRun').onclick = function () { runQaNow().then(RENDER.qa); };
    $('#qaTerms').onclick = function () { show('terms'); };
    if ($('#qaList')) {
      $('#qaFIgn').value = qv.ign;
      $('#qaFIgn').onchange = function () { qv.ign = this.value; qv.page = 0; drawQaList(); };
      $('#qaQ').oninput = GQ.debounce(function () { qv.q = $('#qaQ').value; qv.page = 0; drawQaList(); }, 200);
      $('#qaIgnDesc').onclick = function () {
        var q = P.qa, k = qv.sel;
        if (k < 0) return;
        proj.setQaRule(q.type[k], q.msg[k], !proj.hasQaRule(q.type[k], q.msg[k]));
      };
      $('#qaIgnType').onclick = function () {
        var type = qv.sel >= 0 ? P.qa.type[qv.sel] : qv.type;
        if (type) proj.setQaRule(type, null, !proj.hasQaRule(type, null));
      };
      drawQaList();
    }
  };

  // ---- report
  function reportTables(s) {
    var P = GQ.P, m = P.meta.model, h = '';
    h += '<h3>' + t('report.matrix') + '</h3><table class="tbl"><thead><tr><th>' + t('report.category') + '</th>';
    m.severities.forEach(function (sv) { h += '<th class="num">' + esc(GQ.L(sv.name)) + '</th>'; });
    h += '<th class="num">' + t('report.total') + '</th><th class="num">' + t('report.penalty') + '</th></tr></thead><tbody>';
    m.categories.forEach(function (c) {
      var row = s.matrix[c.id] || {}, tot = 0, pen = 0;
      h += '<tr><td>' + esc(GQ.L(c.name)) + '</td>';
      m.severities.forEach(function (sv) {
        var n = row[sv.id] || 0;
        tot += n; pen += n * GQ.issueWeight(P.ix, { cat: c.id, sev: sv.id });
        h += '<td class="num">' + (n ? fmt(n) : '<span class="zero">0</span>') + '</td>';
      });
      h += '<td class="num"><b>' + fmt(tot) + '</b></td><td class="num">' + fmt(pen) + '</td></tr>';
    });
    h += '</tbody><tfoot><tr><td>' + t('report.total') + '</td>';
    m.severities.forEach(function (sv) { h += '<td class="num">' + fmt(s.bySev[sv.id] || 0) + '</td>'; });
    h += '<td class="num">' + fmt(s.issueCount) + '</td><td class="num">' + fmt(s.penalty) + '</td></tr></tfoot></table>';

    h += '<h3>' + t('report.files') + '</h3><table class="tbl"><thead><tr><th>' + t('report.file') + '</th><th class="num">' + t('report.segs') + '</th><th class="num">' +
      t('report.words') + '</th><th class="num">' + t('report.reviewed') + '</th><th class="num">' + t('report.errors') + '</th><th class="num">' + t('report.penalty') +
      '</th><th class="num">' + t('report.score') + '</th></tr></thead><tbody>';
    P.meta.files.forEach(function (f, k) {
      var x = s.files[k];
      h += '<tr><td>' + esc(f.name) + '</td><td class="num">' + fmt(x.segs) + '</td><td class="num">' + fmt(x.words) + '</td><td class="num">' + fmt(x.reviewedSegs) +
        '</td><td class="num">' + fmt(x.issues) + '</td><td class="num">' + fmt(x.penalty) + '</td><td class="num">' + scoreText(x.score) + '</td></tr>';
    });
    h += '</tbody></table>';
    return h;
  }
  function reportSummary(s) {
    var P = GQ.P, cls = s.pass == null ? 'na' : s.pass ? 'pass' : 'fail';
    return '<div class="cards"><div class="stat big ' + cls + '"><div class="stat-l">' + t('report.score') + '</div><div class="stat-v">' + scoreText(s.score) +
      '</div><div class="stat-s">' + t(s.pass == null ? 'report.na' : s.pass ? 'report.pass' : 'report.fail') + ' · ' + t('report.threshold', { n: P.meta.model.passScore }) + '</div></div>' +
      '<div class="stat"><div class="stat-l">' + t('report.penalty') + '</div><div class="stat-v">' + fmt(s.penalty) + '</div><div class="stat-s">' +
      t('report.per1000', { n: s.per1000 == null ? '–' : GQ.fmtDec(s.per1000, 2) }) + '</div></div>' +
      '<div class="stat"><div class="stat-l">' + t('report.errors') + '</div><div class="stat-v">' + fmt(s.issueCount) + '</div><div class="stat-s">' +
      P.meta.model.severities.map(function (sv) { return esc(GQ.L(sv.name)) + ' ' + fmt(s.bySev[sv.id] || 0); }).join(' · ') +
      (s.resolved ? ' · ' + t('report.resolved', { n: fmt(s.resolved) }) : '') + '</div></div>' +
      '<div class="stat"><div class="stat-l">' + t('report.reviewed') + '</div><div class="stat-v">' + fmt(s.reviewedSegs) + '<small> / ' + fmt(s.segs) + '</small></div><div class="stat-s">' +
      t('report.reviewedWords', { n: fmt(s.reviewedWords), total: fmt(s.words) }) + '</div></div></div>';
  }
  function allIssues() {
    var P = GQ.P, out = [];
    P.issues.forEach(function (l, i) { l.forEach(function (is) { out.push([i, is]); }); });
    out.sort(function (a, b) { return a[0] - b[0]; });
    return out;
  }
  function issueRows(list, link) {
    var P = GQ.P, h = '';
    list.forEach(function (x) {
      var i = x[0], is = x[1];
      h += '<tr' + (link ? ' data-seg="' + i + '"' : '') + ' class="' + (link ? 'link-row' : '') + (is.r ? ' res' : '') + '"><td class="num">' + (i + 1) + '</td><td><span class="sev-badge ' + sevClass(is.sev) + '">' + esc(sevLabel(is.sev)) +
        '</span>' + (is.r ? ' <small class="res-tag">' + t('issue.resolved') + '</small>' : '') + '</td><td>' + esc(catLabel(is)) + '</td><td class="tx">' + esc(P.src[i].slice(0, 300)) + '</td><td class="tx">' + esc(P.tgt[i].slice(0, 300)) +
        '</td><td class="tx">' + (is.q ? '<q>' + esc(is.q) + '</q> ' : '') + esc(is.c || '') + '</td></tr>';
    });
    return h;
  }
  function issueTableHead() {
    return '<thead><tr><th class="num">#</th><th>' + t('issue.severity') + '</th><th>' + t('issue.category') + '</th><th>' + t('col.source') + '</th><th>' +
      t('col.target') + '</th><th>' + t('csv.comment') + '</th></tr></thead>';
  }
  RENDER.report = function () {
    var P = GQ.P, s = proj.stats(), list = allIssues(), shown = list.slice(0, 300);
    var h = '<div class="ribbon">' + rb('rpHtml', 'html', 'report.exportHtml', true) + rb('rpCsv', 'table', 'report.exportIssues') + rb('rpSeg', 'all', 'report.exportSegs') + '</div>' +
      '<div class="page-in"><div class="row head"><h1>' + t('report.title') + '</h1><span class="grow"></span>' +
      '<label class="muted">' + t('report.basis') + '</label><select id="rpBasis" class="sel"><option value="reviewed">' + t('report.basisReviewed') +
      '</option><option value="all">' + t('report.basisAll') + '</option></select></div>' +
      reportSummary(s) + reportTables(s) + '<h3>' + t('report.errorList') + (list.length > shown.length ? ' <small class="muted">' +
      t('report.showing', { n: fmt(shown.length), total: fmt(list.length) }) + '</small>' : '') + '</h3>';
    h += list.length ? '<table class="tbl hover issues">' + issueTableHead() + '<tbody>' + issueRows(shown, true) + '</tbody></table>' : '<div class="empty box">' + t('report.noErrors') + '</div>';
    h += '</div>';
    var root = $('#page-report');
    root.innerHTML = h;
    $('#rpBasis').value = s.basis;
    $('#rpBasis').onchange = function () { P.meta.scoreBasis = this.value; proj.saveMeta().catch(fail); RENDER.report(); updateStatusbar(); };
    $('#rpHtml').onclick = exportReportHtml;
    $('#rpCsv').onclick = exportIssuesCsv;
    $('#rpSeg').onclick = exportSegmentsCsv;
    root.onclick = function (e) {
      var tr = e.target.closest('tr[data-seg]');
      if (!tr) return;
      var i = +tr.dataset.seg;
      show('editor');
      if (!grid.selectIdx(i)) { clearFilter(true); grid.selectIdx(i); }
    };
  };
  function exportReportHtml() {
    var P = GQ.P, s = proj.stats(), list = allIssues();
    var css = 'body{font:14px/1.6 "Segoe UI","Yu Gothic UI","Meiryo",sans-serif;color:#1c2330;margin:32px auto;max-width:1100px;padding:0 24px}' +
      'h1{font-size:22px;margin:0 0 4px}h3{margin:28px 0 8px;font-size:15px}.muted{color:#667085}table{border-collapse:collapse;width:100%;font-size:13px}' +
      'th,td{border:1px solid #dfe3e8;padding:5px 8px;text-align:left;vertical-align:top}th{background:#f3f5f8}.num{text-align:right;white-space:nowrap}.zero{color:#b6bcc7}' +
      'tfoot td{font-weight:600;background:#f8f9fb}.cards{display:flex;gap:12px;flex-wrap:wrap;margin:16px 0}.stat{border:1px solid #dfe3e8;border-radius:8px;padding:12px 16px;min-width:170px}' +
      '.stat-l{font-size:12px;color:#667085}.stat-v{font-size:26px;font-weight:650}.stat-v small{font-size:13px;color:#667085;font-weight:400}.stat-s{font-size:12px;color:#667085}' +
      '.stat.pass{border-color:#17803d;background:#effaf3}.stat.pass .stat-v{color:#17803d}.stat.fail{border-color:#d92d20;background:#fef3f2}.stat.fail .stat-v{color:#d92d20}' +
      '.sev-badge{display:inline-block;padding:0 7px;border-radius:9px;color:#fff;font-size:12px;background:var(--sv,#8a94a6);white-space:nowrap}q{background:#fff3c4}.tx{word-break:break-word}tr.res td{color:#98a2b3}' +
      $('#sevStyle').textContent;
    var html = '<!DOCTYPE html><html lang="' + GQ.i18n.lang() + '"><head><meta charset="utf-8"><title>' + esc(t('report.title') + ' - ' + P.meta.name) + '</title><style>' + css +
      '</style></head><body><h1>' + esc(t('report.title')) + ' — ' + esc(P.meta.name) + '</h1><div class="muted">' + esc(P.meta.srcLang + ' → ' + P.meta.tgtLang) + ' · ' +
      t('report.model') + ': ' + esc(GQ.L(P.meta.model.name)) + ' · ' + t('report.basis') + ': ' + t(s.basis === 'all' ? 'report.basisAll' : 'report.basisReviewed') + ' · ' +
      t('report.generated', { at: GQ.fmtDate(new Date().toISOString()) }) + '</div>' + reportSummary(s) + reportTables(s) + '<h3>' + t('report.errorList') + ' (' + fmt(list.length) + ')</h3>' +
      (list.length ? '<table>' + issueTableHead() + '<tbody>' + issueRows(list, false) + '</tbody></table>' : '<p class="muted">' + t('report.noErrors') + '</p>') + '</body></html>';
    GQ.download(safeName(P.meta.name) + '_LQA_' + stamp() + '.html', [html], 'text/html');
  }
  function csvOut(name, header, rows) {
    var c = GQ.csvCell, out = [header.map(c).join(',')];
    rows.forEach(function (r) { out.push(r.map(c).join(',')); });
    GQ.download(name, ['﻿' + out.join('\r\n') + '\r\n'], 'text/csv');   // BOM so Excel reads UTF-8
  }
  function exportIssuesCsv() {
    var P = GQ.P, rows = allIssues().map(function (x) {
      var i = x[0], is = x[1], ix = P.ix, c = ix.cat[is.cat], sb = is.sub ? ix.sub[is.cat + '/' + is.sub] : null;
      return [i + 1, P.meta.files[P.fileOf[i]].name, P.key[i], P.src[i], P.tgt[i], c ? GQ.L(c.name) : is.cat, sb ? GQ.L(sb.name) : '',
        sevLabel(is.sev), GQ.issueWeight(ix, is), t((is.side || 't') === 's' ? 'col.source' : 'col.target'), is.q || '', is.c || '', P.comments.get(i) || '', GQ.fmtDate(is.at), t(is.r ? 'issue.resolved' : 'issue.open'), is.hp ? t('hp.' + is.hp) : ''];
    });
    csvOut(safeName(P.meta.name) + '_errors_' + stamp() + '.csv',
      ['csv.no', 'csv.file', 'csv.key', 'col.source', 'col.target', 'issue.category', 'issue.subcategory', 'issue.severity', 'report.penalty',
        'issue.target', 'issue.quote', 'csv.comment', 'side.comment', 'csv.date', 'csv.state', 'hp.colTip'].map(function (k) { return t(k); }), rows);
  }
  function exportSegmentsCsv() {
    var P = GQ.P, rows = [];
    buildCols();
    // custom columns, then the columns read from the files; a ticked check box is written as 1
    var xc = cols.filter(function (c) { return c[5]; }).sort(function (a, b) { return a[5] === b[5] ? 0 : a[5] === 'c' ? -1 : 1; }), xg = xc.map(function (c) { return colGetter(c[0]); });
    for (var p = 0; p < grid.count; p++) {
      var i = grid.idxAt(p), l = (P.issues.get(i) || []).filter(function (is) { return !is.r; }), pen = 0;
      l.forEach(function (is) { pen += GQ.issueWeight(P.ix, is); });
      rows.push([i + 1, P.meta.files[P.fileOf[i]].name, P.key[i], P.src[i], P.tgt[i], t('status.' + P.status[i]), l.length, pen,
        l.map(function (is) { return '[' + sevLabel(is.sev) + '] ' + catLabel(is) + (is.c ? ': ' + is.c : ''); }).join(' / '), P.comments.get(i) || '']
        .concat(xg.map(function (g) { var v = g(i); return v == null ? '' : v; })));
    }
    csvOut(safeName(P.meta.name) + '_segments_' + stamp() + '.csv',
      ['csv.no', 'csv.file', 'csv.key', 'col.source', 'col.target', 'col.status', 'report.errors', 'report.penalty', 'side.issues', 'side.comment']
        .map(function (k) { return t(k); }).concat(xc.map(colLabel)), rows);
  }

  // ---- settings (general / LQA settings)
  RENDER.settings = function () {
    var P = GQ.P, m = P.meta.model;
    var h = '<div class="page-in"><h1>' + t('nav.settings') + '</h1><div class="ptabs big" id="stTabs">' +
      '<button data-tab="general"' + (setTab === 'general' ? ' class="on"' : '') + '>' + t('settings.general') + '</button>' +
      '<button data-tab="lqa"' + (setTab === 'lqa' ? ' class="on"' : '') + '>' + t('settings.lqa') + '</button>' +
      (GQ.plugin ? GQ.plugin.ui('settingsTab') : []).map(function (c) {
        var id = 'pl-' + c.plugin.id;
        return '<button data-tab="' + id + '"' + (setTab === id ? ' class="on"' : '') + '>' + esc(GQ.L(c.item.name || c.plugin.def.name)) + '</button>';
      }).join('') + '</div>';
    var plTab = /^pl-/.test(setTab) ? (GQ.plugin ? GQ.plugin.ui('settingsTab') : []).filter(function (c) { return 'pl-' + c.plugin.id === setTab; })[0] : null;
    if (/^pl-/.test(setTab) && !plTab) setTab = 'general';
    if (setTab === 'general') {
      h += '<div class="card"><div class="form">' +
        '<div class="frow"><label>' + t('new.name') + '</label><input id="pjName" class="inp" value="' + esc(P.meta.name) + '"></div>' +
        '<div class="frow"><label>' + t('new.src') + '</label><input id="pjSrc" class="inp short" value="' + esc(P.meta.srcLang) + '"></div>' +
        '<div class="frow"><label>' + t('new.tgt') + '</label><input id="pjTgt" class="inp short" value="' + esc(P.meta.tgtLang) + '"></div>' +
        '<div class="frow"><label>' + t('project.storage') + '</label><span>' + esc(storageLabel(P.st.kind, P.st.h && P.st.h.name)) + '</span></div>' +
        '<div class="row"><button class="btn primary" id="pjSave">' + t('common.save') + '</button><span class="grow"></span><button class="btn" id="pjBackup">' + t('project.backup') +
        '</button><span class="hint">' + t('project.backupHint') + '</span></div></div></div>' +
        '<div class="card"><div class="card-title">' + t('tags.title') + '</div><p class="hint">' + t('tags.hint') + '</p>' +
        '<table class="tbl edit" id="pjTagTbl"><thead><tr><th>' + t('tags.open') + '</th><th>' + t('tags.close') + '</th><th>' + t('tags.effect') + '</th><th></th></tr></thead><tbody>' +
        GQ.wk.tagRules(P.meta.tagPatterns).map(tagRow).join('') + '</tbody></table><button class="btn ghost small" id="pjTagAdd">+ ' + t('tags.add') + '</button>' +
        '<div class="frow"><label>' + t('tags.test') + '</label><input id="pjTagTest" class="inp" placeholder="' + esc(t('tags.testPh')) + '"></div><div id="pjTagOut" class="tag-out"></div>' +
        '<div class="row"><button class="btn primary" id="pjTagSave">' + t('common.save') + '</button><span id="pjTagErr" class="tag-err"></span></div></div>' +
        '<div class="card" id="cxCard"><div class="card-title">' + esc(t('cx.title')) + '</div><p class="hint">' + esc(t('cx.hint')) + '</p>' +
        '<table class="tbl edit" id="cxTbl"><thead><tr><th>' + esc(t('cx.name')) + '</th><th>' + esc(t('cx.type')) + '</th><th>' + esc(t('cx.opts')) + '</th><th></th></tr></thead><tbody>' +
        (P.meta.customCols || []).map(cxRow).join('') + '</tbody></table><button class="btn ghost small" id="cxAdd">+ ' + esc(t('cx.add')) + '</button>' +
        '<div class="row"><button class="btn primary" id="cxSave">' + t('common.save') + '</button></div></div>';
    } else if (plTab) {
      h += '<div id="plTab" class="pl-tab"></div>';
    } else {
      h += '<div class="card"><div class="form">' +
        '<div class="frow"><label>' + t('project.modelName') + '</label><input id="mName" class="inp" value="' + esc(GQ.L(m.name)) + '"></div>' +
        '<div class="frow"><label>' + t('project.passScore') + '</label><input id="mPass" class="inp short" type="number" step="0.1" min="0" max="100" value="' + esc(m.passScore) + '"></div></div>' +
        '<h4>' + t('project.severities') + '</h4><table class="tbl edit" id="mSev"><thead><tr><th>' + t('project.sevName') + '</th><th>' + t('project.sevWeight') + '</th><th>' +
        t('project.sevColor') + '</th><th></th></tr></thead><tbody>' + m.severities.map(sevRow).join('') + '</tbody></table><button class="btn ghost small" id="mAddSev">+ ' + t('project.addSev') + '</button>' +
        '<h4>' + t('project.categories') + '</h4><table class="tbl edit" id="mCat"><thead><tr><th>' + t('project.catName') + '</th><th>' + t('project.catSubs') +
        '</th><th></th></tr></thead><tbody>' + m.categories.map(catRow).join('') + '</tbody></table><button class="btn ghost small" id="mAddCat">+ ' + t('project.addCat') + '</button>' +
        '<div class="row"><button class="btn primary" id="mSave">' + t('project.saveModel') + '</button><span class="grow"></span><select id="mBuiltin" class="sel">' +
        GQ.models.map(function (b) { return '<option value="' + b.id + '">' + esc(GQ.L(b.name)) + '</option>'; }).join('') + '</select><button class="btn" id="mLoad">' +
        t('project.loadBuiltin') + '</button></div></div>';
    }
    h += '</div>';
    var root = $('#page-settings');
    root.innerHTML = h;
    $('#stTabs').onclick = function (e) { var b = e.target.closest('button'); if (b) { setTab = b.dataset.tab; RENDER.settings(); } };
    if (setTab === 'general') {
      $('#pjSave').onclick = function () {
        P.meta.name = $('#pjName').value.trim() || P.meta.name;
        P.meta.srcLang = $('#pjSrc').value.trim() || P.meta.srcLang;
        P.meta.tgtLang = $('#pjTgt').value.trim() || P.meta.tgtLang;
        proj.saveMeta().then(function () { $('#projName').textContent = P.meta.name; toast(t('project.saved')); }).catch(fail);
      };
      $('#pjBackup').onclick = backupNow;
      var readTags = function () {       // -> the rules, or null after saying which row is wrong
        var rules = [], err = '';
        $$('#pjTagTbl tbody tr').forEach(function (tr, k) {
          var r = { o: tr.querySelector('[data-f=o]').value.trim(), c: tr.querySelector('[data-f=c]').value.trim(), e: tr.querySelector('[data-f=e]').value };
          if (err || (!r.o && !r.c)) return;
          if (!r.o) { err = t('tags.errOpen', { n: k + 1 }); return; }
          [r.o, r.c].forEach(function (p) {
            if (!p || err) return;
            try { if (new RegExp(p).test('')) err = t('tags.errEmpty', { n: k + 1 }); } catch (e) { err = t('tags.errSyntax', { n: k + 1, msg: e.message }); }
          });
          rules.push(r);
        });
        $('#pjTagErr').textContent = err;
        return err ? null : rules;
      };
      var previewTags = function () {    // the sample text as the rows being edited would show it
        var rules = readTags(), txt = $('#pjTagTest').value;
        $('#pjTagOut').innerHTML = rules && txt ? GQ.renderText(txt, { engine: GQ.tagEngine(rules) }) : '';
      };
      $('#pjTagTbl').oninput = $('#pjTagTbl').onchange = $('#pjTagTest').oninput = GQ.debounce(previewTags, 150);
      $('#pjTagTbl').onclick = function (e) { var del = e.target.closest('[data-delrow]'); if (del) { del.closest('tr').remove(); previewTags(); } };
      $('#pjTagAdd').onclick = function () { $('#pjTagTbl tbody').insertAdjacentHTML('beforeend', tagRow({ o: '', c: '', e: '' })); };
      if (!$('#pjTagTbl tbody tr')) $('#pjTagAdd').onclick();
      $('#cxAdd').onclick = function () { $('#cxTbl tbody').insertAdjacentHTML('beforeend', cxRow({ id: '', name: '', type: 'text', opts: [] })); $('#cxTbl tbody tr:last-child input').focus(); };
      $('#cxTbl').onclick = function (e) { var del = e.target.closest('[data-delrow]'); if (del) del.closest('tr').remove(); };
      $('#cxTbl').onchange = function (e) { var tr = e.target.closest('tr'); if (tr && e.target.dataset.f === 'type') $('[data-f=opts]', tr).disabled = e.target.value !== 'select'; };
      $('#cxSave').onclick = saveCustomCols;
      $('#pjTagSave').onclick = function () {
        var rules = readTags();
        if (rules) proj.setTagPatterns(rules).then(function () { toast(t('tags.saved')); }).catch(fail);
      };
    } else if (plTab) {
      if (typeof plTab.item.render === 'function') GQ.plugin.call(plTab.plugin, plTab.item.render, [$('#plTab'), GQ.plugin.api(plTab.plugin.id)]);
    } else {
      $('#mAddSev').onclick = function () { $('#mSev tbody').insertAdjacentHTML('beforeend', sevRow({ id: '', name: '', weight: 1, color: '#8a94a6' })); };
      $('#mAddCat').onclick = function () { $('#mCat tbody').insertAdjacentHTML('beforeend', catRow({ id: '', name: '', subs: [] })); };
      $('#mSave').onclick = function () { saveModel(); };
      $('#mLoad').onclick = function () {
        confirmDlg(t('project.confirmBuiltin')).then(function (ok) {
          if (!ok) return;
          P.meta.model = GQ.cloneModel(GQ.modelById($('#mBuiltin').value));
          return afterModelChange();
        }).catch(fail);
      };
      root.onclick = function (e) { var del = e.target.closest('[data-delrow]'); if (del) del.closest('tr').remove(); };
    }
  };
  function cxRow(c) {
    return '<tr data-id="' + esc(c.id) + '"><td><input class="inp" data-f="name" value="' + esc(c.name) + '"></td><td><select class="sel" data-f="type">' +
      ['text', 'select', 'check'].map(function (k) { return '<option value="' + k + '"' + (c.type === k ? ' selected' : '') + '>' + esc(t('cx.t.' + k)) + '</option>'; }).join('') +
      '</select></td><td><input class="inp" data-f="opts" placeholder="' + esc(t('cx.optsPh')) + '" value="' + esc((c.opts || []).join('、')) + '"' + (c.type === 'select' ? '' : ' disabled') +
      '></td><td class="act"><button class="link danger" data-delrow>✕</button></td></tr>';
  }
  function saveCustomCols() {
    var P = GQ.P, old = {}, l = [], gone = [];
    (P.meta.customCols || []).forEach(function (c) { old[c.id] = c; });
    $$('#cxTbl tbody tr').forEach(function (tr) {
      var name = $('[data-f=name]', tr).value.trim(), type = $('[data-f=type]', tr).value;
      if (!name) return;
      var c = { id: tr.dataset.id || GQ.uid(), name: name, type: type };
      if (type === 'select') c.opts = $('[data-f=opts]', tr).value.split(/[,、;\n]/).map(function (x) { return x.trim(); }).filter(Boolean);
      l.push(c);
    });
    var keep = {};
    l.forEach(function (c) { keep[c.id] = 1; });
    for (var id in old) if (!keep[id] && P.cx.has(id) && P.cx.get(id).size) gone.push(old[id].name);
    (gone.length ? confirmDlg(t('cx.confirmDel', { names: gone.join('、') }), t('rb.delete')) : Promise.resolve(true)).then(function (ok) {
      if (!ok) return;
      return proj.setCustomCols(l).then(function () {
        if (F.xcol && !colGetter(F.xcol)) F.xcol = '';
        applyCols(); fillFilterOptions(); applyFilter(); renderSide(); RENDER.settings();
        toast(t('project.saved'));
      });
    }).catch(fail);
  }
  function tagRow(r) {
    var fx = [['', t('tags.fxNone')], ['b', t('tags.fxB')], ['i', t('tags.fxI')], ['u', t('tags.fxU')], ['s', t('tags.fxS')], ['color', t('tags.fxColor')], ['br', t('tags.fxBr')]];
    return '<tr><td><input class="inp mono" data-f="o" spellcheck="false" placeholder="\\[color=(\\w+)\\]" value="' + esc(r.o) + '"></td>' +
      '<td><input class="inp mono" data-f="c" spellcheck="false" placeholder="\\[/color\\]" value="' + esc(r.c) + '"></td><td><select class="sel" data-f="e">' +
      fx.map(function (x) { return '<option value="' + x[0] + '"' + (x[0] === r.e ? ' selected' : '') + '>' + esc(x[1]) + '</option>'; }).join('') +
      '</select></td><td class="act"><button class="link danger" data-delrow>✕</button></td></tr>';
  }
  function sevRow(s) {
    return '<tr data-id="' + esc(s.id) + '"><td><input class="inp" data-f="name" value="' + esc(GQ.L(s.name)) + '"></td><td><input class="inp short" type="number" min="0" step="0.5" data-f="weight" value="' +
      esc(s.weight) + '"></td><td><input type="color" data-f="color" value="' + esc(/^#[0-9a-fA-F]{6}$/.test(s.color || '') ? s.color : '#8a94a6') + '"></td><td class="act"><button class="link danger" data-delrow>✕</button></td></tr>';
  }
  function catRow(c) {
    return '<tr data-id="' + esc(c.id) + '"><td><input class="inp" data-f="name" value="' + esc(GQ.L(c.name)) + '"></td><td><input class="inp" data-f="subs" placeholder="' + esc(t('project.catSubsPh')) +
      '" value="' + esc((c.subs || []).map(function (s) { return GQ.L(s.name); }).join('、')) + '"></td><td class="act"><button class="link danger" data-delrow>✕</button></td></tr>';
  }
  function saveModel() {
    var P = GQ.P, old = P.meta.model, oix = GQ.modelIndex(old), m = { id: old.id, name: old.name, passScore: parseFloat($('#mPass').value) || 0, severities: [], categories: [] };
    var nm = $('#mName').value.trim();
    if (nm && nm !== GQ.L(old.name)) m.name = nm;
    $$('#mSev tbody tr').forEach(function (tr) {
      var o = oix.sev[tr.dataset.id], name = $('[data-f=name]', tr).value.trim();
      if (!name) return;
      m.severities.push({ id: o ? o.id : 's' + GQ.uid(), name: o && name === GQ.L(o.name) ? o.name : name,
        weight: parseFloat($('[data-f=weight]', tr).value) || 0, color: $('[data-f=color]', tr).value });
    });
    $$('#mCat tbody tr').forEach(function (tr) {
      var o = oix.cat[tr.dataset.id], name = $('[data-f=name]', tr).value.trim();
      if (!name) return;
      var c = { id: o ? o.id : 'c' + GQ.uid(), name: o && name === GQ.L(o.name) ? o.name : name, subs: [] };
      if (o && o.weights) c.weights = o.weights;
      $('[data-f=subs]', tr).value.split(/[,、;\n]/).forEach(function (sn) {
        sn = sn.trim();
        if (!sn) return;
        var os = o ? (o.subs || []).filter(function (x) { return GQ.L(x.name) === sn; })[0] : null;
        c.subs.push(os || { id: 'u' + GQ.uid(), name: sn });
      });
      m.categories.push(c);
    });
    if (!m.severities.length || !m.categories.length) { toast(t('project.modelEmpty'), 'err'); return; }
    P.meta.model = m;
    afterModelChange().catch(fail);
  }
  function afterModelChange() {
    return proj.saveMeta().then(function () {
      buildIssueForm(); fillFilterOptions();
      if (grid) grid.invalidate();
      renderSide(); RENDER.settings(); updateStatusbar();
      toast(t('project.saved'));
    });
  }

  // ============================================================ editor: row heights
  // Rough text width in px (13.5px UI font): CJK/full-width ≈ 13.6px, everything else ≈ 6.9px. Only used to
  // estimate row heights before a row has been rendered and measured.
  var twNl = 0;
  function tw(s) {
    var w = 0, nl = 0;
    for (var i = 0, n = s.length > CAP ? CAP : s.length; i < n; i++) {
      var c = s.charCodeAt(i);
      if (c < 0x2e80) { if (c === 10) nl++; else w += 6.9; } else w += 13.6;
    }
    twNl = nl;
    return w;
  }
  function measureSeg(i) {
    var P = GQ.P, nl;
    pxS[i] = tw(P.src[i]); nl = twNl;
    pxT[i] = tw(P.tgt[i]);
    nlX[i] = Math.min(255, Math.max(nl, twNl));
  }
  function measureAll() {
    var P = GQ.P, n = P.n;
    pxS = new Uint32Array(n); pxT = new Uint32Array(n); nlX = new Uint8Array(n);
    for (var i = 0; i < n; i++) measureSeg(i);
    if (grid) grid.resetHeights(n);
  }
  function estimate(i) {
    var la = Math.ceil(pxS[i] * 1.06 / colWS) || 1, lb = Math.ceil(pxT[i] * 1.06 / colWT) || 1;
    return ((la > lb ? la : lb) + nlX[i]) * 20 + 13;
  }
  function onGridResize(force) {
    var P = GQ.P, w = grid ? grid.body.clientWidth : 0;
    if (!w) return;
    var fr = Math.max(SRC_MIN, (w - colFixedW) / colFr), r = srcRatio();     // width of one share of the left-over width
    var ws = Math.max(SRC_MIN, fr * r) - 19, wt = Math.max(SRC_MIN, fr * (2 - r)) - 19;
    if (force !== true && Math.abs(ws - colWS) < 1 && Math.abs(wt - colWT) < 1) return;
    colWS = ws; colWT = wt;
    if (P) { grid.resetHeights(P.n); grid.rebuild(0); }
  }

  // ============================================================ editor: columns
  // Which columns the grid shows is a per-PC choice (localStorage gq.cols: { column id: 1 | 0 }), made in the filter settings panel.
  // [id, name (i18n key, or the name itself for kind x / c), width: px, or a string = share of the width left over
  //  (source and target get 1 each), can be hidden, shown by default, kind ('' built-in, 'x' read from the files, 'c' custom), custom column]
  var COLS = [['no', 'col.no', 70, 0, 1, ''], ['key', 'col.key', 110, 1, 0, ''], ['file', 'col.file', 110, 1, 0, ''], ['src', 'col.source', '1', 0, 1, ''], ['tgt', 'col.target', '1', 0, 1, ''],
    ['st', 'col.status', 38, 0, 1, ''], ['is', 'col.issues', 96, 1, 1, ''], ['hp', 'col.hp', 58, 1, 1, ''], ['len', 'col.len', 84, 1, 0, ''], ['words', 'col.words', 70, 1, 0, ''],
    ['note', 'col.note', '0.5', 1, 0, ''], ['cm', 'col.cm', '0.5', 1, 0, '']];
  var CX_W = { text: '0.5', select: 110, check: 64 }, NO_VALUES = new Map(), COL_MIN = 220, SRC_MIN = 140, colWS = 420, colWT = 420;
  // Widths the user dragged (per PC, localStorage gq.colW): { column id: px, srcRatio: share of source vs target (0.2–1.8, default 1) }
  var colSize = {};
  function loadColSize() { try { colSize = JSON.parse(localStorage.getItem('gq.colW') || '{}') || {}; } catch (e) { colSize = {}; } }
  function saveColSize() { try { localStorage.setItem('gq.colW', JSON.stringify(colSize)); } catch (e) { /* ignore */ } }
  function srcRatio() { var r = +colSize.srcRatio; return r >= 0.2 && r <= 1.8 ? r : 1; }
  var colPref = {}, cols = COLS, colsVis = [], colFixedW = 262, colFr = 2;
  function loadCols() {
    try { colPref = JSON.parse(localStorage.getItem('gq.cols') || '{}') || {}; } catch (e) { colPref = {}; }
  }
  function saveCols() {
    try { localStorage.setItem('gq.cols', JSON.stringify(colPref)); } catch (e) { /* ignore */ }
  }
  // columns chosen while a view tab is open belong to that view
  function curPref() { var v = viewById(curView); return v && v.cols ? v.cols : colPref; }
  function colOn(c) { var p = curPref(); return !c[3] || (p[c[0]] != null ? !!p[c[0]] : !!c[4]); }
  function colLabel(c) { return c[5] ? c[1] : t(c[1]); }
  function buildCols() {
    var P = GQ.P, l = COLS.slice();
    if (P) {
      P.extNames.forEach(function (nm) { l.push(['x:' + nm, nm, 120, 1, 0, 'x']); });
      (P.meta.customCols || []).forEach(function (c) { l.push(['c:' + c.id, c.name, CX_W[c.type] || '0.5', 1, 1, 'c', c]); });
    }
    cols = l;
  }
  // the value of a file / custom column ('x:<name>' / 'c:<id>') for segment i, as a getter (null for other ids)
  function colGetter(id) {
    var P = GQ.P;
    if (!P || !id) return null;
    if (id === 'key') return function (i) { return P.key[i]; };
    if (id.indexOf('x:') === 0) { var a = P.ext[id.slice(2)]; return a ? function (i) { return a[i]; } : null; }
    if (id.indexOf('c:') === 0) { var m = P.cx.get(id.slice(2)) || NO_VALUES; return function (i) { return m.get(i); }; }
    return null;
  }
  // Sets the grid template (header, rows and the filter row share it) and redraws the grid.
  function applyCols() {
    buildCols();
    colsVis = cols.filter(colOn);
    layoutCols();
    var ids = colsVis.map(function (c) { return c[0]; });
    $('#fBtn').parentNode.style.gridColumn = 'span ' + ids.indexOf('src');
    $('#fClear').parentNode.style.gridColumn = 'span ' + (ids.length - ids.indexOf('tgt') - 1);
    if ($('#fCols')) renderColPicker();
    if (grid) { grid.renderHead(); onGridResize(true); grid.invalidate(); }
  }
  // Sets only the grid template; cheap enough to call on every mouse move while a column is dragged.
  function layoutCols() {
    var minW = 0, r = srcRatio();
    colFixedW = 0; colFr = 0;
    var tpl = colsVis.map(function (c) {
      var w = c[2], sz = +colSize[c[0]];
      if (c[0] === 'src' || c[0] === 'tgt') w = String(c[0] === 'src' ? r : 2 - r);
      else if (sz >= 24) w = Math.round(sz);
      // shared columns keep a minimum width; past that the grid scrolls sideways (header and filter row follow)
      if (typeof w === 'string') {
        var mn = c[0] === 'src' || c[0] === 'tgt' ? SRC_MIN : Math.round(COL_MIN * w);
        colFr += +w; minW += mn;
        return 'minmax(' + mn + 'px, ' + w + 'fr)';
      }
      colFixedW += w;
      return w + 'px';
    }).join(' ');
    if (!colFr) colFr = 1;
    $('.ed-main').style.setProperty('--cols', tpl);
    $('.ed-main').style.setProperty('--grid-min', (colFixedW + minW) + 'px');
  }
  // Drag the right edge of a header cell to resize that column; source / target trade width with each other.
  // Double-click the edge to go back to the default width.
  function startColDrag(e) {
    var h = e.target.closest('.g-rz');
    if (!h || e.button !== 0) return;
    e.preventDefault();
    var id = h.dataset.rz, cell = h.parentNode, x0 = e.clientX, w0 = cell.getBoundingClientRect().width, tot = 0;
    if (id === 'src') tot = w0 + cell.nextElementSibling.getBoundingClientRect().width;
    document.body.classList.add('col-drag');
    function mv(ev) {
      var w = w0 + ev.clientX - x0;
      if (id === 'src') colSize.srcRatio = Math.round(2 * Math.max(SRC_MIN, Math.min(tot - SRC_MIN, w)) / tot * 1000) / 1000;
      else colSize[id] = Math.max(id === 'tgt' ? SRC_MIN : 30, Math.round(w));
      layoutCols();
    }
    function up() {
      document.removeEventListener('mousemove', mv);
      document.removeEventListener('mouseup', up);
      document.body.classList.remove('col-drag');
      saveColSize();
      onGridResize(true); grid.invalidate();
    }
    document.addEventListener('mousemove', mv);
    document.addEventListener('mouseup', up);
  }
  function resetColSize(e) {
    var h = e.target.closest('.g-rz');
    if (!h) return;
    delete colSize[h.dataset.rz === 'src' ? 'srcRatio' : h.dataset.rz];
    saveColSize();
    layoutCols(); onGridResize(true); grid.invalidate();
  }
  function renderColPicker() {
    var h = '', last = null;
    cols.forEach(function (c) {
      if (c[0] === 'no') return;
      if (c[5] !== last) { last = c[5]; if (c[5]) h += '<div class="fc-h">' + esc(t(c[5] === 'x' ? 'cx.fileCols' : 'cx.title')) + '</div>'; }
      h += '<label class="chk"><input type="checkbox" data-col="' + esc(c[0]) + '"' + (colOn(c) ? ' checked' : '') + (c[3] ? '' : ' disabled') + '><span>' + esc(colLabel(c)) + '</span></label>';
    });
    $('#fCols').innerHTML = h + '<div class="fc-h"><button type="button" class="link" id="fColAdd">+ ' + esc(t('cx.addLink')) + '</button></div>';
  }
  // characters without tags, counting a surrogate pair as one
  function plainLen(s) {
    var x = s.replace(GQ.tagRe(), ''), sp = x.match(/[\uD800-\uDBFF]/g);
    return x.length - (sp ? sp.length : 0);
  }

  // ============================================================ editor: grid rows
  function headHtml() {
    return colsVis.map(function (c) {
      // the drag handle sits on the right edge; target has none (it takes whatever width is left)
      return c[0] === 'tgt' ? headCell(c) : headCell(c).replace(/<\/div>$/, '<i class="g-rz" data-rz="' + esc(c[0]) + '" title="' + esc(t('cols.resizeTip')) + '"></i></div>');
    }).join('');
  }
  function headCell(c) {
    {
      switch (c[0]) {
        case 'no': return '<div class="c-no">#</div>';
        case 'st': return '<div class="c-st" title="' + esc(t('col.status')) + '">✓</div>';
        case 'is': return '<div class="c-is">' + esc(t('col.issues')) + '</div>';
        case 'hp': return '<div class="c-hp" title="' + esc(t('hp.colTip')) + '">HP</div>';
        case 'len': return '<div title="' + esc(t('col.lenTip')) + '">' + esc(t('col.len')) + '</div>';
        default: return '<div class="' + (c[5] === 'c' && c[6].type === 'check' ? 'c-st' : '') + '" title="' + esc(colLabel(c)) + '">' + esc(colLabel(c)) + '</div>';
      }
    }
  }
  function badges(i) {
    var P = GQ.P, h = '', l = P.issues.get(i);
    if (P.upd[i]) h += '<span class="bd up up' + P.upd[i] + '">' + esc(t('upd.' + P.upd[i])) + '</span>';
    if (l) {
      var c = {}, other = 0, res = 0;
      l.forEach(function (is) { if (is.r) res++; else { c[is.sev] = (c[is.sev] || 0) + 1; other++; } });
      P.meta.model.severities.forEach(function (s, k) {
        if (c[s.id]) { h += '<span class="bd sv' + k + '" title="' + esc(GQ.L(s.name)) + '">' + c[s.id] + '</span>'; other -= c[s.id]; }
      });
      if (other > 0) h += '<span class="bd">' + other + '</span>';
      if (res) h += '<span class="bd rs" title="' + esc(t('issue.resolved')) + '">✓' + res + '</span>';
    }
    if (P.qa && P.qaBySeg.has(i)) { var q = proj.qaOf(i).length; if (q) h += '<span class="bd qa" title="QA">⚠' + q + '</span>'; }
    if (P.comments.has(i)) h += '<span class="bd cm">✎</span>';
    return h;
  }
  var ST_ICON = ['', '✓', '✕', '', '?', '–'];    // by status code: 0 未確認, 1 OK, 2 NG, (3 retired), 4 要確認, 5 対象外
  function hpBadges(i) {
    var l = GQ.P.issues.get(i), sub = 0, fix = 0;
    if (!l) return '';
    l.forEach(function (is) { if (is.hp === 1) sub++; else if (is.hp === 2) fix++; });
    return (sub ? '<span class="bd hp1" title="' + esc(t('hp.sub')) + '">' + esc(t('hp.subShort')) + sub + '</span>' : '') +
      (fix ? '<span class="bd hp2" title="' + esc(t('hp.fix')) + '">' + esc(t('hp.fixShort')) + fix + '</span>' : '');
  }
  function cellText(text, hl, marks, no) {
    return GQ.renderText(text, (hl || (marks && marks.length) || no) ? { hl: hl, marks: marks, tagNo: no } : null);
  }
  function rowHtml(i) {
    var P = GQ.P;
    if (!P || i < 0 || i >= P.n) return '';
    var s = P.src[i], g = P.tgt[i], st = P.status[i], has = P.issues.has(i);
    if (s.length > CAP) s = s.slice(0, CAP) + '…';
    if (g.length > CAP) g = g.slice(0, CAP) + '…';
    var mS = has ? issueMarks(i, 's', s) : null, mT = has ? issueMarks(i, 't', g) : null, tk = termMarks(s, g);
    if (tk) { mS = (mS || []).concat(tk.s); mT = (mT || []).concat(tk.t); }
    if (qaHl && P.qa && P.qaBySeg.has(i)) { var qm = qaMarks(i, s, g); if (qm) { mS = (mS || []).concat(qm.s); mT = (mT || []).concat(qm.t); } }
    var no = GQ.tagNo(s), h = '', f, x, c;        // the target's tag icons carry the numbers of the source's
    for (var k = 0; k < colsVis.length; k++) {
      switch (colsVis[k][0]) {
        case 'no': h += '<div class="c-no">' + (i + 1) + (P.sample[i] ? '<i class="smp"></i>' : '') + '</div>'; break;
        case 'src': h += '<div class="c-tx"><div class="tx" data-side="s">' + cellText(s, hlS, mS, no) + '</div></div>'; break;
        case 'tgt': h += '<div class="c-tx"><div class="tx" data-side="t">' + cellText(g, hlT, mT, no) + '</div></div>'; break;
        case 'st': h += '<div class="c-st st' + st + '" title="' + esc(t('status.' + st)) + '">' + ST_ICON[st] + '</div>'; break;
        case 'is': h += '<div class="c-is">' + badges(i) + '</div>'; break;
        case 'hp': h += '<div class="c-is c-hp">' + hpBadges(i) + '</div>'; break;
        case 'key': h += '<div class="c-mt">' + esc(P.key[i] || '') + '</div>'; break;
        case 'file': f = P.meta.files[P.fileOf[i]]; h += '<div class="c-mt">' + (f ? esc(f.name) : '') + '</div>'; break;
        case 'len': h += '<div class="c-mt c-num">' + plainLen(s) + ' / ' + plainLen(g) + '</div>'; break;
        case 'words': h += '<div class="c-mt c-num">' + P.words[i] + '</div>'; break;
        case 'note': x = P.note[i] || ''; h += '<div class="c-mt c-wrap">' + esc(x.length > CAP ? x.slice(0, CAP) + '…' : x) + '</div>'; break;
        case 'cm': h += '<div class="c-mt c-wrap">' + esc(P.comments.get(i) || '') + '</div>'; break;
        default:
          c = colsVis[k];
          if (c[5] === 'x') { x = (P.ext[c[1]] || [])[i] || ''; h += '<div class="c-mt c-wrap">' + esc(x.length > CAP ? x.slice(0, CAP) + '…' : x) + '</div>'; }
          else if (c[5] === 'c') {
            x = (P.cx.get(c[6].id) || NO_VALUES).get(i);
            h += c[6].type === 'check' ? '<div class="c-chk' + (x ? ' on' : '') + '" data-cx="' + esc(c[6].id) + '">' + (x ? '✓' : '') + '</div>'
              : '<div class="c-mt c-wrap c-cx">' + esc(x == null ? '' : String(x)) + '</div>';
          } else h += '<div></div>';
      }
    }
    return h;
  }
  function rowClass(i) { var P = GQ.P; return P && i < P.n ? 'rs' + P.status[i] : ''; }

  // ============================================================ editor: filters
  function fillFilterOptions() {
    var P = GQ.P;
    fillSelect($('#fStatus'), [['', t('status.all')], ['0', t('status.0')], ['1', t('status.1')], ['2', t('status.2')],
      ['4', t('status.4')], ['5', t('status.5')]], F.status);
    var io = [['', t('fissue.all')], ['has', t('fissue.has')], ['none', t('fissue.none')]];
    if (P) P.meta.model.severities.forEach(function (s) { io.push(['sev:' + s.id, t('fissue.sev', { name: GQ.L(s.name) })]); });
    io.push(['resolved', t('fissue.resolved')], ['updated', t('fissue.updated')], ['qa', t('fissue.qa')],
      ['hp1', t('fissue.hp1')], ['hp2', t('fissue.hp2')], ['comment', t('fissue.comment')], ['sample', t('fissue.sample')],
      ['tags', t('fissue.tags')], ['tagsOnly', t('fissue.tagsOnly')]);
    fillSelect($('#fIssue'), io, F.issue);
    var fo = [['', t('ffile.all')]];
    if (P) P.meta.files.forEach(function (f, k) { fo.push([String(k), f.name]); });
    fillSelect($('#fFile'), fo, F.file);
    $('#fFileRow').hidden = !P || P.meta.files.length < 2;
    var xo = [['', t('cx.filterNone')], ['key', t('col.key')]];
    cols.forEach(function (c) { if (c[5]) xo.push([c[0], colLabel(c)]); });
    fillSelect($('#fXCol'), xo, F.xcol);
    fillSelect($('#fXMode'), [['', t('views.mHas')], ['eq', t('views.mEq')], ['pre', t('views.mPre')], ['empty', t('views.mEmpty')]], F.xmode);
    $('#fXVal').value = F.xval;
    $('#fXVal').disabled = $('#fXMode').disabled = !F.xcol;
    if (F.xmode === 'empty') $('#fXVal').disabled = true;
    fillSelect($('#fSort'), [['', t('views.sortNo')], ['key', t('views.sortKey')]], F.sort);
    renderColPicker();
    var chip = $('#fQa');
    chip.hidden = !F.qaType;
    if (F.qaType) chip.textContent = 'QA: ' + qaName(F.qaType) + '  ✕';
    $('#fBtn').innerHTML = ic('funnel');
  }
  function readFilter() {
    F.src = $('#fSrc').value; F.tgt = $('#fTgt').value; F.regex = $('#fRegex').checked; F.cs = $('#fCase').checked;
    F.status = $('#fStatus').value; F.issue = $('#fIssue').value; F.file = $('#fFile').value;
    F.xcol = $('#fXCol').value; F.xval = $('#fXVal').value; F.xmode = $('#fXMode').value; F.sort = $('#fSort').value;
    $('#fXVal').disabled = $('#fXMode').disabled = !F.xcol;
    if (F.xmode === 'empty') $('#fXVal').disabled = true;
  }
  function matcher(text, input) {     // -> { test, hl } or null; marks the input when the regex is invalid
    input.classList.remove('bad');
    if (!text) return null;
    try {
      var hl = new RegExp(F.regex ? text : GQ.escRe(text), F.cs ? 'g' : 'gi');
      if (F.regex) { var re = new RegExp(text, F.cs ? '' : 'i'); return { hl: hl, test: function (s) { return !!s && re.test(s); } }; }
      var needle = F.cs ? text : text.toLowerCase(), cs = F.cs;
      return { hl: hl, test: function (s) { return !!s && (cs ? s : s.toLowerCase()).indexOf(needle) >= 0; } };
    } catch (e) { input.classList.add('bad'); return null; }
  }
  function applyFilter() {
    var P = GQ.P;
    if (!P || !grid) return;
    var n = P.n, ms = matcher(F.src, $('#fSrc')), mt = matcher(F.tgt, $('#fTgt'));
    hlS = ms ? ms.hl : null; hlT = mt ? mt.hl : null;
    var xget = colGetter(F.xcol), xmode = F.xmode || '', xneedle = xmode === 'eq' || xmode === 'pre' ? String(F.xval || '') : String(F.xval || '').trim().toLowerCase();
    if (F.xcol && !xget) F.xcol = '';
    var order = F.sort === 'key' ? keyOrder() : null;
    var extra = F.status !== '' || F.issue || F.file !== '' || F.regex || F.cs || !!xget || !!order;
    var any = ms || mt || F.status !== '' || F.issue || F.file !== '' || F.qaType || xget;
    if (!any) grid.setView(order, n, curIdx >= 0 ? curIdx : null);
    else {
      var out = new Int32Array(n), k = 0, fi = F.file === '' ? -1 : +F.file, st = F.status === '' ? -1 : +F.status;
      var iss = F.issue, sev = iss.indexOf('sev:') === 0 ? iss.slice(4) : null;
      for (var p = 0; p < n; p++) {
        var i = order ? order[p] : p;
        if (fi >= 0 && P.fileOf[i] !== fi) continue;
        if (st >= 0 && P.status[i] !== st) continue;
        if (iss) {
          var l = P.issues.get(i);
          if (iss === 'has') { if (!l || !proj.activeCount(i)) continue; }
          else if (iss === 'none') { if (l && proj.activeCount(i)) continue; }
          else if (sev != null) { if (!l || !l.some(function (x) { return x.sev === sev && !x.r; })) continue; }
          else if (iss === 'resolved') { if (!l || !l.some(function (x) { return x.r; })) continue; }
          else if (iss === 'updated') { if (!P.upd[i]) continue; }
          else if (iss === 'hp1') { if (!l || !l.some(function (x) { return x.hp >= 1; })) continue; }
          else if (iss === 'hp2') { if (!l || !l.some(function (x) { return x.hp === 2; })) continue; }
          else if (iss === 'qa') { if (!P.qaBySeg.has(i) || !proj.qaOf(i).length) continue; }
          else if (iss === 'comment') { if (!P.comments.has(i)) continue; }
          else if (iss === 'sample') { if (!P.sample[i]) continue; }
          else if (iss === 'tags') { if (!GQ.tagRe().test(P.src[i]) && !GQ.tagRe().test(P.tgt[i])) continue; }
          else if (iss === 'tagsOnly') { if (!GQ.tagRe().test(P.src[i]) || P.src[i].replace(GQ.tagRe(), '').trim()) continue; }
        }
        if (F.qaType) {
          if (!P.qaBySeg.has(i)) continue;
          var q = proj.qaOf(i), hit = false;
          for (var x = 0; x < q.length; x++) if (q[x].type === F.qaType) { hit = true; break; }
          if (!hit) continue;
        }
        if (xget) {      // ID / a file or custom column: contains (empty = has a value), equals, starts with, or has no value
          var xv = xget(i);
          xv = xv == null ? '' : String(xv);
          if (xmode === 'empty') { if (xv !== '') continue; }
          else if (xmode === 'eq') { if (xv !== xneedle) continue; }
          else if (xmode === 'pre') { if (xv.indexOf(xneedle) !== 0) continue; }
          else if (xv === '' || (xneedle && xv.toLowerCase().indexOf(xneedle) < 0)) continue;
        }
        if (ms && !ms.test(P.src[i])) continue;
        if (mt && !mt.test(P.tgt[i])) continue;
        out[k++] = i;
      }
      grid.setView(out.subarray(0, k), k, curIdx >= 0 ? curIdx : null);
    }
    if (grid.cur < 0 && curIdx >= 0) { curIdx = -1; renderSide(); }
    $('#fCount').textContent = t('filter.count', { n: fmt(grid.count), total: fmt(n) });
    $('#fClear').hidden = !any;
    $('#fBtn').classList.toggle('on', !!extra);
    $('#tabDoc').textContent = F.file !== '' && P.meta.files[+F.file] ? ' — ' + P.meta.files[+F.file].name : '';
    rememberView();
  }
  function clearFilter(allDocs) {
    if (curView) { toFreeTab(); freeF = null; if (allDocs !== true) allDocs = true; }   // a view tab is left, not emptied
    var file = allDocs === true ? '' : F.file;     // clearing the filter keeps the document that is open
    F = newFilter();
    F.file = file;
    $('#fSrc').value = ''; $('#fTgt').value = ''; $('#fRegex').checked = false; $('#fCase').checked = false;
    fillFilterOptions();
    applyFilter();
  }

  // ============================================================ editor: view tabs
  // Like memoQ's views: a tab is a saved filter + sort order (+ columns, when chosen while it is open). The segments are
  // the project's own, so a status or error set in any tab is the same everywhere. Kept in project.json "views".
  // The first tab (すべて) is the free one: opening a document or a QA warning always lands there.
  var curView = '', freeF = null, saveViewsLater = GQ.debounce(function () { if (GQ.P) proj.saveMeta().catch(fail); }, 600);
  var VIEW_KEYS = ['src', 'tgt', 'regex', 'cs', 'status', 'issue', 'file', 'qaType', 'xcol', 'xmode', 'xval', 'sort'];
  function views() { var P = GQ.P; return P ? (P.meta.views || (P.meta.views = [])) : []; }
  function viewById(id) { return id ? views().filter(function (v) { return v.id === id; })[0] || null : null; }
  function filterOf(f) { var o = {}; VIEW_KEYS.forEach(function (k) { if (f[k] !== newFilter()[k]) o[k] = f[k]; }); return o; }
  function renderViewTabs() {
    var el = $('#vTabs');
    // next to エディター: just "+" until a view is saved, then すべて, the views and "+"
    el.hidden = !GQ.P;
    if (el.hidden) { el.innerHTML = ''; return; }
    el.innerHTML = (views().length ? '<button class="vtab' + (curView === '' ? ' on' : '') + '" data-v="">' + esc(t('views.all')) + '</button>' : '') +
      views().map(function (v) {
        return '<button class="vtab' + (curView === v.id ? ' on' : '') + '" data-v="' + esc(v.id) + '" title="' + esc(t('views.tabTip')) + '"><span>' + esc(v.name) +
          '</span><i class="vx" data-vx="' + esc(v.id) + '" title="' + esc(t('views.del')) + '">✕</i></button>';
      }).join('') +
      '<button class="vtab vadd" id="vAdd" title="' + esc(t('views.addTip')) + '">+</button>';
  }
  function syncFilterInputs() {
    $('#fSrc').value = F.src; $('#fTgt').value = F.tgt; $('#fRegex').checked = !!F.regex; $('#fCase').checked = !!F.cs;
  }
  function switchView(id) {
    if (id === curView) return;
    if (curView === '') freeF = F;
    curView = viewById(id) ? id : '';
    var v = viewById(curView);
    F = v ? Object.assign(newFilter(), v.f) : (freeF || newFilter());
    syncFilterInputs(); fillFilterOptions(); applyCols(); applyFilter(); renderViewTabs();
    if (grid.cur < 0 && grid.count) grid.select(0, false);
  }
  // back to the free tab without touching the views (opening a document, a QA warning, jumping to a segment)
  function toFreeTab() {
    if (!curView) return;
    curView = '';
    renderViewTabs();
    applyCols();
  }
  function rememberView() {        // called after every filter change: the open tab keeps what is shown
    var v = viewById(curView), f;
    if (!v) return;
    f = filterOf(F);
    if (JSON.stringify(f) === JSON.stringify(v.f || {})) return;
    v.f = f;
    saveViewsLater();
  }
  function viewNameDlg(title, name) {
    return openDialog('<div class="dlg-head">' + esc(title) + '</div><div class="dlg-body form"><div class="frow"><label>' + esc(t('views.name')) +
      '</label><input id="vwName" class="inp" value="' + esc(name) + '"></div></div><div class="dlg-foot"><button class="btn ghost" data-close>' + t('common.cancel') +
      '</button><button class="btn primary" id="vwOk">' + t('common.ok') + '</button></div>', function (d, close) {
      var ok = function () { var nm = $('#vwName', d).value.trim(); if (nm) close(nm); };
      $('#vwOk', d).onclick = ok;
      $('#vwName', d).onkeydown = function (e) { if (e.key === 'Enter') ok(); };
      setTimeout(function () { var el = $('#vwName', d); if (el) { el.focus(); el.select(); } }, 30);
    });
  }
  // a name for the current filter, e.g. "manual.xlf / NG"
  function filterName() {
    var P = GQ.P, l = [];
    if (F.file !== '' && P.meta.files[+F.file]) l.push(P.meta.files[+F.file].name);
    if (F.status !== '') l.push(t('status.' + F.status));
    if (F.xcol && F.xval) l.push(F.xval);
    if (F.src) l.push(F.src); else if (F.tgt) l.push(F.tgt);
    return l.join(' / ') || t('views.newName', { n: views().length + 1 });
  }
  function addView() {
    viewNameDlg(t('views.addTip'), filterName()).then(function (nm) {
      if (!nm) return;
      var v = { id: GQ.uid(), name: nm, f: filterOf(F) };
      if (curView && viewById(curView) && viewById(curView).cols) v.cols = Object.assign({}, viewById(curView).cols);
      views().push(v);
      if (curView === '') freeF = Object.assign({}, F);
      curView = v.id;
      renderViewTabs();
      return proj.saveMeta();
    }).catch(fail);
  }
  function renameView(id) {
    var v = viewById(id);
    if (!v) return;
    viewNameDlg(t('views.rename'), v.name).then(function (nm) {
      if (!nm) return;
      v.name = nm;
      renderViewTabs();
      return proj.saveMeta();
    }).catch(fail);
  }
  function deleteView(id) {
    var v = viewById(id);
    if (!v) return;
    confirmDlg(t('views.confirmDel', { name: v.name }), t('rb.delete')).then(function (ok) {
      if (!ok) return;
      GQ.P.meta.views = views().filter(function (x) { return x.id !== id; });
      if (curView === id) { curView = 'x'; switchView(''); }
      renderViewTabs();
      return proj.saveMeta();
    }).catch(fail);
  }
  // Split: one tab per value of a column (document, the start of the ID, a column from the file, a custom column).
  var SPLIT_MAX = 50;
  function splitGroups(by, delim) {
    var P = GQ.P, n = P.n, m = new Map(), i, v, get = colGetter(by);
    for (i = 0; i < n; i++) {
      if (by === 'file') v = String(P.fileOf[i]);
      else if (by === 'keypre') { var key = P.key[i] || '', at = delim ? key.indexOf(delim) : -1; v = at >= 0 ? key.slice(0, at + delim.length) : key; }
      else { v = get ? get(i) : ''; v = v == null ? '' : String(v); }
      m.set(v, (m.get(v) || 0) + 1);
    }
    var l = [];
    m.forEach(function (c, k) { l.push([k, c]); });
    if (by === 'file') l.sort(function (a, b) { return a[0] - b[0]; });
    else { var col = new Intl.Collator(undefined, { numeric: true }); l.sort(function (a, b) { return col.compare(a[0], b[0]); }); }
    return l;
  }
  function splitDlg() {
    var P = GQ.P, opts = [['file', t('col.file')], ['keypre', t('views.byKeyPre')]];
    cols.forEach(function (c) { if (c[5]) opts.push([c[0], colLabel(c)]); });
    openDialog('<div class="dlg-head">' + esc(t('views.splitTitle')) + '</div><div class="dlg-body form split-dlg"><p class="hint">' + esc(t('views.splitHint')) + '</p>' +
      '<div class="frow"><label>' + esc(t('views.splitBy')) + '</label><select id="spBy" class="sel">' + opts.map(function (o) { return '<option value="' + esc(o[0]) + '">' + esc(o[1]) + '</option>'; }).join('') + '</select></div>' +
      '<div class="frow" id="spDelimRow"><label>' + esc(t('views.delim')) + '</label><input id="spDelim" class="inp short" value="_"><span class="hint">' + esc(t('views.delimHint')) + '</span></div>' +
      '<div id="spList" class="sp-list"></div></div><div class="dlg-foot"><span id="spInfo" class="hint grow"></span><button class="btn ghost" data-close>' + t('common.cancel') +
      '</button><button class="btn primary" id="spOk">' + esc(t('views.splitDo')) + '</button></div>', function (d, close) {
      var groups = [];
      function by() { return $('#spBy', d).value; }
      function label(g) { return by() === 'file' ? P.meta.files[+g[0]].name : g[0] === '' ? t('views.empty') : g[0]; }
      function preview() {
        $('#spDelimRow', d).hidden = by() !== 'keypre';
        groups = splitGroups(by(), $('#spDelim', d).value);
        $('#spList', d).innerHTML = '<table class="tbl"><tbody>' + groups.slice(0, SPLIT_MAX).map(function (g) {
          return '<tr><td>' + esc(label(g)) + '</td><td class="num">' + fmt(g[1]) + '</td></tr>';
        }).join('') + '</tbody></table>';
        $('#spInfo', d).textContent = groups.length > SPLIT_MAX ? t('views.tooMany', { n: fmt(groups.length), max: SPLIT_MAX }) : t('views.willMake', { n: groups.length });
        $('#spOk', d).disabled = groups.length < 1;
      }
      $('#spBy', d).onchange = preview;
      $('#spDelim', d).oninput = GQ.debounce(preview, 200);
      preview();
      $('#spOk', d).onclick = function () {
        var b = by(), made = [];
        groups.slice(0, SPLIT_MAX).forEach(function (g) {
          var f = { sort: F.sort || '' };
          if (b === 'file') f.file = g[0];
          else if (b === 'keypre') { f.xcol = 'key'; f.xmode = g[0] ? 'pre' : 'empty'; f.xval = g[0]; }
          else { f.xcol = b; f.xmode = g[0] === '' ? 'empty' : 'eq'; f.xval = g[0]; }
          made.push({ id: GQ.uid(), name: label(g), f: filterOf(Object.assign(newFilter(), f)) });
        });
        GQ.P.meta.views = views().concat(made);
        close(true);
        proj.saveMeta().catch(fail);
        if (made.length) { if (curView === '') freeF = Object.assign({}, F); curView = 'x'; switchView(made[0].id); }
        toast(t('views.made', { n: made.length }));
      };
    });
  }
  // segments in ID order (natural: "A2" before "A10"); cached until the data changes
  var keyOrderCache = null;
  function keyOrder() {
    var P = GQ.P;
    if (keyOrderCache && keyOrderCache.P === P && keyOrderCache.n === P.n) return keyOrderCache.o;
    var n = P.n, o = new Int32Array(n), col = new Intl.Collator(undefined, { numeric: true }), keys = P.key, i;
    for (i = 0; i < n; i++) o[i] = i;
    var arr = Array.prototype.slice.call(o);
    arr.sort(function (a, b) { return col.compare(keys[a] || '', keys[b] || '') || a - b; });
    o.set(arr);
    keyOrderCache = { P: P, n: n, o: o };
    return o;
  }

  // ============================================================ editor: side panel
  function sevStyle() {
    var P = GQ.P, el = $('#sevStyle');
    if (!el) { el = document.createElement('style'); el.id = 'sevStyle'; document.head.appendChild(el); }
    el.textContent = P ? P.meta.model.severities.map(function (s, k) {
      return '.sv' + k + '{--sv:' + (/^#[0-9a-fA-F]{3,8}$/.test(s.color || '') ? s.color : '#8a94a6') + '}';
    }).join('') : '';
  }
  function sevClass(id) { var k = GQ.P.ix.sevOrder[id]; return k == null ? '' : 'sv' + k; }
  function catLabel(is) {
    var ix = GQ.P.ix, c = ix.cat[is.cat], s = is.sub ? ix.sub[is.cat + '/' + is.sub] : null;
    return (c ? GQ.L(c.name) : t('issue.unknown')) + (s ? ' › ' + GQ.L(s.name) : '');
  }
  function sevLabel(id) { var s = GQ.P.ix.sev[id]; return s ? GQ.L(s.name) : t('issue.unknown'); }

  function issueMarks(i, side, text) {
    var l = GQ.P.issues.get(i), out = [];
    if (!l) return out;
    l.forEach(function (is) {
      if (is.r || (is.side || 't') !== side || !is.q) return;
      var s = is.s;
      if (s == null || s < 0 || text.substr(s, is.q.length) !== is.q) s = text.indexOf(is.q);
      if (s >= 0) out.push([s, s + is.q.length, 'mk ' + sevClass(is.sev) + (form.editId === is.id ? ' cur' : '')]);
    });
    return out;
  }
  // [status, css class, icon, shortcut action] in the order the buttons are shown
  var ST_DEF = [[1, 'st-ok', '✓ ', 'ok'], [2, 'st-ng', '✕ ', 'ng'], [4, 'st-ask', '? ', 'ask'], [5, 'st-ex', '– ', 'ex'], [0, 'st-none', '', 'none']];
  function statusButtons(cur, withKeys) {
    return ST_DEF.map(function (d) {
      var k = withKeys ? keyFirst(d[3]) : '';
      return '<button class="btn small ' + d[1] + (cur === d[0] ? ' on' : '') + '" data-st="' + d[0] + '">' + d[2] + esc(t('status.' + d[0])) +
        (k ? '<kbd>' + esc(keyText(k)) + '</kbd>' : '') + '</button>';
    }).join('');
  }
  function renderSideStatus() { $('#sdStatus').innerHTML = statusButtons(GQ.P.status[curIdx], false); }
  function renderToolbar() { $('#tbStatus').innerHTML = statusButtons(-1, true); }
  function renderTabs() {
    var P = GQ.P, i = curIdx, n1 = proj.activeCount(i), n2 = proj.qaOf(i).length;
    if (pane === 'qa' || pane === 'terms') pane = 'lqa';      // QA warnings, LQA errors and terms share one pane (チェック)
    // the check tab shows the open QA warnings in red (what is still to be handled), else the number of LQA errors
    var defs = [['lqa', t('pane.check'), n2 || n1, n2 ? 'alert' : ''], ['comment', t('pane.comment'), P.comments.has(i) ? '•' : 0], ['info', t('pane.info'), P.note[i] ? '•' : 0],
      ['changes', t('pane.changes'), P.prev.has(i) ? '•' : 0]].concat(plPanes.map(function (c) { return ['pl-' + c.plugin.id, GQ.L(c.item.name || c.plugin.def.name), 0]; }));
    $('#sdTabs').innerHTML = defs.map(function (d) {
      return '<button data-pane="' + d[0] + '"' + (pane === d[0] ? ' class="on"' : '') + '>' + esc(d[1]) + (d[2] ? '<i' + (d[3] ? ' class="' + d[3] + '"' : '') + '>' + d[2] + '</i>' : '') + '</button>';
    }).join('');
    $$('#sdBody .pane').forEach(function (p) { p.hidden = p.id !== 'pane-' + pane; });
  }
  // The sections of the check pane (QA warnings, LQA errors, terms) can be put in any order by dragging their headings;
  // the order is kept in localStorage (gq.checkOrder), like the other view preferences.
  var SEC_IDS = ['sdQa', 'sdIssues', 'sdTerms'];
  function secHead(label, extra) {
    return '<div class="sd-label sec-h" draggable="true" title="' + esc(t('side.dragSort')) + '"><span class="sec-grip" aria-hidden="true">⠿</span>' + label + extra + '</div>';
  }
  function applySecOrder() {
    var o = null, box = $('#pane-lqa'), dock = $('#isDock');
    try { o = JSON.parse(localStorage.getItem('gq.checkOrder') || 'null'); } catch (e) { /* ignore */ }
    o = (Array.isArray(o) ? o : []).filter(function (x) { return SEC_IDS.indexOf(x) >= 0; });
    SEC_IDS.forEach(function (x) { if (o.indexOf(x) < 0) o.push(x); });
    o.forEach(function (id) { box.insertBefore($('#' + id), dock); });
  }
  function initSecDrag() {
    var box = $('#pane-lqa'), drag = null;
    applySecOrder();
    box.addEventListener('dragstart', function (e) {
      var h = e.target.closest && e.target.closest('.sec-h');
      if (!h) return;
      drag = h.parentNode;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', drag.id);
      drag.classList.add('sec-drag');
    });
    box.addEventListener('dragover', function (e) {
      if (!drag) return;
      e.preventDefault();
      var s = e.target.closest && e.target.closest('#sdQa, #sdIssues, #sdTerms');
      if (!s || s === drag) return;
      var r = s.getBoundingClientRect();
      box.insertBefore(drag, e.clientY < r.top + r.height / 2 ? s : s.nextSibling);
    });
    box.addEventListener('drop', function (e) { if (drag) { e.preventDefault(); e.stopPropagation(); } });
    box.addEventListener('dragend', function () {
      if (!drag) return;
      drag.classList.remove('sec-drag');
      drag = null;
      try { localStorage.setItem('gq.checkOrder', JSON.stringify($$('#pane-lqa > [id^="sd"]').map(function (x) { return x.id; }))); } catch (e) { /* ignore */ }
    });
  }
  var issueOpen = new Set();     // LQA errors whose long comment is unfolded
  function renderSideIssues() {
    var P = GQ.P, l = P.issues.get(curIdx) || [], h = secHead(t('side.issues') + (l.length ? ' (' + l.length + ')' : ''), '');
    if (!l.length) h += '<div class="none-line">' + t('issue.noneSeg') + '</div>';
    else {
      l.forEach(function (is) {
        h += '<div class="issue ' + sevClass(is.sev) + (is.r ? ' resolved' : '') + (form.editId === is.id ? ' editing' : '') + '" data-id="' + esc(is.id) + '"><div class="issue-h">' +
          '<span class="sev-badge">' + esc(sevLabel(is.sev)) + '</span><b>' + esc(catLabel(is)) + '</b>' + (is.r ? '<span class="res-tag">' + t('issue.resolved') + '</span>' : '') + '<span class="muted">' +
          t((is.side || 't') === 's' ? 'col.source' : 'col.target') + ' · ' + t('issue.points', { n: GQ.issueWeight(P.ix, is) }) + '</span><span class="grow"></span>' +
          '<button class="link" data-act="res">' + t(is.r ? 'issue.unresolve' : 'issue.resolve') + '</button><button class="link" data-act="edit">' + t('issue.editBtn') +
          '</button><button class="link danger" data-act="del">' + t('issue.delBtn') + '</button></div>' +
          (is.q ? '<div class="issue-q">' + esc(is.q) + '</div>' : '') + (is.c ? '<div class="issue-c' + (issueOpen.has(is.id) ? '' : ' clamp') + '">' + esc(is.c) + '</div>' : '') +
          '<div class="issue-hp"><span class="muted">HP</span><div class="seg mini">' + [0, 1, 2].map(function (v) {
            return '<button type="button" data-act="hp" data-hp="' + v + '"' + ((is.hp || 0) === v ? ' class="on"' : '') + '>' + esc(t('hp.' + v)) + '</button>';
          }).join('') + '</div></div></div>';
      });
    }
    $('#sdIssues').innerHTML = h;
    // a long comment is folded to a few lines; the toggle shows only where something is actually hidden
    $$('#sdIssues .issue-c').forEach(function (el) {
      var id = el.closest('.issue').dataset.id, open = issueOpen.has(id);
      if (!open && el.scrollHeight <= el.clientHeight + 1) return;
      el.insertAdjacentHTML('afterend', '<button class="link issue-more" data-act="more">' + t(open ? 'issue.less' : 'issue.more') + '</button>');
    });
  }
  // details of an inconsistency warning: [start, length, segments with this wording, with the other, wordings, a segment with the other, its length]
  function qaX(w) { var q = GQ.P.qa; return q && q.x && w.k >= 0 ? q.x[w.k] : null; }
  // The check writes its findings as plain data ("− 25  + 52", "dashboard → ダッシュボード"); that text is also what "ignore" remembers.
  // What the reviewer reads is worded here, the way Memsource's QA panel words it.
  // How a warning names another segment: "#25" (its row) on screen, where it is a link; in text that goes into an
  // LQA error its ID instead (the row number means nothing outside this project), or the row when it has no ID.
  function segRef(k, forLqa) { var key = forLqa && GQ.P.key[k]; return key ? 'ID ' + key : '#' + (k + 1); }
  function qaMsg(w, forLqa) {
    var m = w.msg || '', none = t('qa.d.none'), p, x;
    switch (w.type) {
      case 'numbers': case 'tags':
        p = m.indexOf('  + ');
        if (m.charAt(0) === '\u2212') return t('qa.d.srcTgt', { s: m.slice(2, p < 0 ? m.length : p), t: p < 0 ? none : m.slice(p + 4) });
        return m.slice(0, 2) === '+ ' ? t('qa.d.srcTgt', { s: none, t: m.slice(2) }) : m;
      case 'endPunct':
        p = m.split(' \u2192 ');
        return p.length === 2 ? t('qa.d.srcTgt', { s: p[0] === '\u2205' ? none : p[0], t: p[1] === '\u2205' ? none : p[1] }) : m;
      case 'term':
        p = m.indexOf(' \u2192 ');
        return p < 0 ? m : t('qa.d.term', { s: m.slice(0, p), t: m.slice(p + 3) });
      case 'termForbidden':
        p = m.indexOf(' \u2715 ');
        return p < 0 ? m : t('qa.d.forbidden', { s: m.slice(0, p), t: m.slice(p + 3) });
      case 'doubleSpace':
        return /^\d+$/.test(m) ? t('qa.d.spaces', { n: m }) : m;
      case 'tagSpace':        // "+ ␣<1>" = a space too many before <1>, "− <1>␣" = the space after <1> is missing
        p = /^([+\u2212]) (\u2423?)([\s\S]*?)(\u2423?)$/.exec(m);
        if (!p) return m;
        return t(p[1] === '+' ? (p[2] ? 'qa.d.spBeforeExtra' : 'qa.d.spAfterExtra') : (p[2] ? 'qa.d.spBeforeMissing' : 'qa.d.spAfterMissing'), { tag: p[3] });
      case 'inconsTgt': case 'inconsSrc':
        x = qaX(w);
        var pair = /^\d+$/.test(m) ? '' : m, head = t(w.type === 'inconsTgt' ? 'qa.d.inconsTgt' : 'qa.d.inconsSrc');
        if (!x) return head + (pair ? ' ' + pair : ' (' + t('qa.variants', { n: m }) + ')');
        return head + ' ' + segRef(x[5], forLqa) + (pair ? ': ' + pair : '') + '  ' + t('qa.variantCount', { a: fmt(x[2]), b: fmt(x[3]) }) +
          (x[4] > 2 || !pair ? ' · ' + t('qa.variants', { n: fmt(x[4]) }) : '');
    }
    return m;
  }
  function qaOther(w) {       // the other wording of an inconsistency, with the differing part marked
    var x = qaX(w), P = GQ.P;
    if (!x || x[5] == null || x[5] >= P.n) return '';
    var text = (w.type === 'inconsTgt' ? P.tgt : P.src)[x[5]], end = Math.min(text.length, x[0] + x[6]);
    return '<div class="qaw-o"><button class="link" data-goto="' + x[5] + '">#' + (x[5] + 1) + '</button>' + (P.key[x[5]] ? '<span class="ctx-key">' + esc(P.key[x[5]]) + '</span>' : '') + '<span>' +
      GQ.renderText(text, x[6] && x[0] < end ? { marks: [[x[0], end, 'qh']] } : null) + '</span></div>';
  }
  // ---- an inconsistency, with every wording it has
  // The check marks every segment of a group (same source with different targets, or the reverse), so the group of a
  // segment is found among the warnings of that type. That index is built once per QA run, never per segment shown.
  var inconsIx = null;
  function inconsGroup(w, i) {
    var P = GQ.P, q = P.qa;
    if (!q || (w.type !== 'inconsTgt' && w.type !== 'inconsSrc')) return null;
    if (!inconsIx || inconsIx.qa !== q) {
      inconsIx = { qa: q, inconsTgt: new Map(), inconsSrc: new Map() };
      for (var k = 0; k < q.seg.length; k++) {
        var ty = q.type[k];
        if (ty !== 'inconsTgt' && ty !== 'inconsSrc') continue;
        var s = q.seg[k], key = (ty === 'inconsTgt' ? P.src : P.tgt)[s], m = inconsIx[ty], l = m.get(key);
        if (l) l.push(s); else m.set(key, [s]);
      }
    }
    var segs = inconsIx[w.type].get((w.type === 'inconsTgt' ? P.src : P.tgt)[i]);
    if (!segs || segs.length < 2) return null;
    var other = w.type === 'inconsTgt' ? P.tgt : P.src, plain = !(P.meta.qa && P.meta.qa.inconsTags), by = new Map(), list = [];
    segs.forEach(function (s) {       // wordings that differ in tags only count as one, as in the check
      var v = other[s], key = plain ? v.replace(GQ.tagRe(), '') : v, g = by.get(key);
      if (!g) { g = { text: v, segs: [], self: false }; by.set(key, g); list.push(g); }
      g.segs.push(s);
      if (s === i) g.self = true;
    });
    if (list.length < 2) return null;
    list.sort(function (a, b) { return b.segs.length - a.segs.length || a.segs[0] - b.segs[0]; });
    return list;
  }
  function diffSpan(a, b) {      // the part of a that differs from b (common start and end left out)
    var m = Math.min(a.length, b.length), p = 0, e = 0;
    while (p < m && a.charCodeAt(p) === b.charCodeAt(p)) p++;
    while (e < m - p && a.charCodeAt(a.length - 1 - e) === b.charCodeAt(b.length - 1 - e)) e++;
    return p < a.length - e ? [[p, a.length - e, 'qh']] : null;
  }
  var INCONS_SHOW = 3, INCONS_LQA = 20;      // segments named per wording: in the side panel, in an LQA comment
  function inconsHtml(w, list) {
    var P = GQ.P, mine = list.filter(function (g) { return g.self; })[0] || list[0];
    // the side panel shows one line and the other wording most used; the full list opens on demand (the LQA comment gets all of it)
    return '<span class="mono">' + esc(t(w.type === 'inconsTgt' ? 'qa.d.inconsTgt' : 'qa.d.inconsSrc')) + ' · ' + t('qa.v.n', { n: fmt(list.length) }) + '</span>' + qaOther(w) +
      '<details class="qv-more"><summary>' + t('qa.v.showAll', { n: fmt(list.length) }) + '</summary><ol class="qv">' +
      list.map(function (g) {
        var refs = g.segs.slice(0, INCONS_SHOW).map(function (s) {
          return '<button class="link" data-goto="' + s + '">#' + (s + 1) + '</button>' + (P.key[s] ? '<span class="ctx-key">' + esc(P.key[s]) + '</span>' : '');
        }).join(' ') + (g.segs.length > INCONS_SHOW ? ' <span class="muted">' + t('qa.v.more', { n: fmt(g.segs.length - INCONS_SHOW) }) + '</span>' : '');
        return '<li' + (g.self ? ' class="self"' : '') + '><div class="qv-t">' + GQ.renderText(g.text, g === mine ? null : { marks: diffSpan(g.text, mine.text) || [] }) +
          '</div><div class="qv-r"><span class="muted">' + t('qa.v.count', { n: fmt(g.segs.length) }) + '</span>' + (g.self ? '<span class="qv-self">' + t('qa.v.this') + '</span>' : '') + ' ' + refs + '</div></li>';
      }).join('') + '</ol></details>';
  }
  // the text a warning gives an LQA error comment (and the 挿入 button): for an inconsistency every wording, then the IDs of each
  function qaLqaText(w) {
    var P = GQ.P, list = inconsGroup(w, curIdx);
    if (!list) return qaName(w.type) + (w.msg ? ': ' + qaMsg(w, true) : '');
    var h = qaName(w.type) + ': ' + t(w.type === 'inconsTgt' ? 'qa.d.inconsTgt' : 'qa.d.inconsSrc') + '\n' +
      list.map(function (g, k) { return (k + 1) + '. ' + g.text.replace(/\s+/g, ' ') + (g.self ? ' (' + t('qa.v.this') + ')' : ''); }).join('\n') + '\n' + t('qa.v.ids') + ':';
    list.forEach(function (g, k) {
      var ids = g.segs.slice(0, INCONS_LQA).map(function (s) { return segRef(s, true); });
      if (g.segs.length > INCONS_LQA) ids.push(t('qa.v.more', { n: fmt(g.segs.length - INCONS_LQA) }));
      h += '\n' + (k + 1) + ' → ' + ids.join('\n\u3000\u3000');
    });
    return h;
  }
  var sideQa = [];        // what the QA tab shows, for its buttons
  function renderSideQa() {
    var P = GQ.P, all = proj.qaOf(curIdx, true), open = all.filter(function (w) { return !w.ignored; }), ign = all.filter(function (w) { return w.ignored; }), h = '';
    sideQa = all;
    function row(w, ignored) {
      var vl;
      // the actions sit on the heading line, small, so that the text below keeps the whole width of a narrow side panel
      return '<div class="qaw' + (ignored ? ' ign' : '') + '" data-n="' + all.indexOf(w) + '"><div class="qaw-h"><span class="qa-ic">⚠</span><b>' + esc(qaName(w.type)) + '</b>' +
        insBtn(qaLqaText(w)) + '<span class="grow"></span>' +
        (ignored ? '<button class="qa-act" data-act="unign" title="' + esc(t('qa.unignoreTip')) + '">' + t('qa.unignore') + '</button>'
          : '<button class="qa-act" data-act="lqa" title="' + esc(t('issue.toLqa')) + '">→ LQA</button><button class="qa-act" data-act="ign" title="' + esc(t('qa.ignoreTip')) + '">' + t('issue.ignore') + '</button>') +
        '</div><div class="qaw-b">' + ((vl = inconsGroup(w, curIdx)) ? (ignored ? '<span class="mono">' + esc(t(w.type === 'inconsTgt' ? 'qa.d.inconsTgt' : 'qa.d.inconsSrc')) + ' · ' + t('qa.v.n', { n: fmt(vl.length) }) + '</span>' : inconsHtml(w, vl))
          : (w.msg ? '<span class="mono">' + esc(qaMsg(w)) + '</span>' : '') + (ignored ? '' : qaOther(w))) + '</div></div>';
    }
    h += secHead(t('side.qa') + (open.length ? ' (' + open.length + ')' : ''), '');
    if (!P.qa) h += '<p class="hint">' + t('qa.instant') + ' <button class="link" id="sdRunQa">' + t('qa.run') + '</button></p>';
    h += open.length ? open.map(function (w) { return row(w, false); }).join('') : '<div class="none-line">' + t('qa.noneSeg') + '</div>';
    if (open.length > 1) h += '<div class="row"><button class="btn small" id="sdIgnAll">' + t('qa.ignoreAll') + '</button></div>';
    if (ign.length) h += '<div class="sd-label">' + t('qa.ignoredN', { n: ign.length }) + '</div>' + ign.map(function (w) { return row(w, true); }).join('');
    $('#sdQa').innerHTML = h;
  }
  function renderSideChanges() {     // what the last re-import changed in this segment
    var P = GQ.P, i = curIdx, pv = P.prev.get(i), h = '';
    if (pv) {
      h += '<div class="sd-label ver">' + t('changes.prevVersion') + '</div><div class="txbox diff">' + GQ.diffHtml(pv[0] || '', P.tgt[i]) + '</div>';
      if (pv[2] != null) h += '<div class="sd-label ver">' + t('changes.prevSource') + '</div><div class="txbox diff">' + GQ.diffHtml(pv[2], P.src[i]) + '</div>';
    }
    $('#sdDiff').innerHTML = h || '<div class="empty">' + t('changes.none') + '</div>';
  }
  // the terms of the current segment, as a CAT tool lists its term base hits
  function renderSideTerms() {
    var P = GQ.P, i = curIdx, hits = GQ.wk.termHits(terms(), P.src[i]), tl = P.tgt[i].toLowerCase(), h = '';
    hits.forEach(function (hit) {
      var gr = hit.gr, used = gr.ok.filter(function (x) { return tl.indexOf(x.tl) >= 0; }), bad = gr.bad.filter(function (x) { return tl.indexOf(x.tl) >= 0; });
      var state = bad.length ? 'bad' : (gr.ok.length && !used.length ? 'miss' : 'ok');
      h += '<div class="term ' + state + '"><div class="term-h"><b>' + esc(gr.show) + '</b>' + insBtn(gr.show) + '<span class="grow"></span><span class="term-st">' +
        t(state === 'bad' ? 'terms.stBad' : state === 'miss' ? 'terms.stMiss' : 'terms.stOk') + '</span></div>' +
        gr.ok.map(function (x) { return '<div class="term-t' + (used.indexOf(x) >= 0 ? ' used' : '') + '">→ ' + esc(x.t) + insBtn(x.t) + (x.n ? '<small>' + esc(x.n) + '</small>' : '') + '</div>'; }).join('') +
        gr.bad.map(function (x) { return '<div class="term-t forb' + (bad.indexOf(x) >= 0 ? ' used' : '') + '"><span class="forb-tag">' + t('terms.forbidden') + '</span>' + esc(x.t) + insBtn(x.t) + (x.n ? '<small>' + esc(x.n) + '</small>' : '') + '</div>'; }).join('') +
        '</div>';
    });
    $('#sdTerms').innerHTML = secHead(t('pane.terms') + (hits.length ? ' (' + hits.length + ')' : ''), '<span class="grow"></span><button class="link" id="sdAddTerm" draggable="false" title="' +
      esc(t('terms.addHint')) + '">+ ' + t('terms.add') + '</button>') + (h || '<div class="none-line">' + t(terms().count ? 'terms.noHits' : 'terms.none') + '</div>');
  }
  function renderCtx() {
    var P = GQ.P, el = $('#ctxBar'), i = curIdx;
    if (!P || i < 0 || i >= P.n) { el.innerHTML = '<b>' + t('ctx.label') + '</b><span class="muted">' + t('ctx.none') + '</span>'; return; }
    el.innerHTML = '<b>' + t('ctx.label') + '</b>' + (P.key[i] ? '<span class="ctx-key">' + esc(P.key[i]) + '</span>' : '') +
      (P.note[i] ? '<span class="ell">' + esc(P.note[i]) + '</span>' : (P.key[i] ? '' : '<span class="muted">' + t('ctx.none') + '</span>'));
  }
  // ui.editorPane = { name, render(el, api) once, onSegment(el, api, index) whenever the segment changes }
  var plPanes = [];
  function buildPluginPanes() {
    plPanes = GQ.plugin ? GQ.plugin.ui('editorPane') : [];
    plPanes.forEach(function (c) {
      var el = document.createElement('div');
      el.className = 'pane pl-pane';
      el.id = 'pane-pl-' + c.plugin.id;
      el.hidden = true;
      $('#sdBody').appendChild(el);
      if (typeof c.item.render === 'function') GQ.plugin.call(c.plugin, c.item.render, [el, GQ.plugin.api(c.plugin.id)]);
    });
  }
  function renderPluginPanes() {
    plPanes.forEach(function (c) {
      if (typeof c.item.onSegment === 'function') GQ.plugin.call(c.plugin, c.item.onSegment, [$('#pane-pl-' + c.plugin.id), GQ.plugin.api(c.plugin.id), curIdx]);
    });
  }
  function renderSide() {
    var P = GQ.P, has = !!P && curIdx >= 0 && curIdx < P.n;
    $('#sdEmpty').hidden = has;
    $('#sdBody').hidden = !has;
    renderCtx();
    if (!has) return;
    var i = curIdx, f = P.meta.files[P.fileOf[i]];
    $('#sdHead').innerHTML = '<b>#' + (i + 1) + '</b><span class="muted ell">' + esc(f.name) + '</span><span class="grow"></span><span class="muted">' + t('side.words', { n: P.words[i] }) + '</span>';
    renderSideStatus(); renderTabs(); renderSideIssues(); renderSideTerms(); renderSideQa(); renderSideChanges(); renderPluginPanes();
    $('#sdComment').value = P.comments.get(i) || '';
    $('#sdNote').innerHTML = P.note[i] ? '<div class="sd-label">' + t('side.note') + '</div><div class="note">' + esc(P.note[i]) + '</div>' : '';
    renderSideCx();
  }
  // custom columns to fill in, then the columns read from the file (read only)
  function renderSideCx() {
    var P = GQ.P, i = curIdx, l = P.meta.customCols || [], h = '', ex = '';
    if (l.length) {
      h += '<div class="sd-label">' + esc(t('cx.title')) + '</div><div class="form cx-form">' + l.map(function (c) {
        var v = (P.cx.get(c.id) || NO_VALUES).get(i), id = esc(c.id), inp;
        if (c.type === 'check') return '<div class="frow"><label></label><label class="chk"><input type="checkbox" data-cx="' + id + '"' + (v ? ' checked' : '') + '><span>' + esc(c.name) + '</span></label></div>';
        if (c.type === 'select') {
          var o = (c.opts || []).slice();
          if (v && o.indexOf(v) < 0) o.push(v);
          inp = '<select class="sel" data-cx="' + id + '"><option value=""></option>' + o.map(function (x) { return '<option' + (x === v ? ' selected' : '') + '>' + esc(x) + '</option>'; }).join('') + '</select>';
        } else inp = '<input type="text" class="inp" data-cx="' + id + '" value="' + esc(v == null ? '' : String(v)) + '">';
        return '<div class="frow"><label>' + esc(c.name) + '</label>' + inp + '</div>';
      }).join('') + '</div>';
    }
    if (P.key[i]) ex += '<dt>ID</dt><dd>' + esc(P.key[i]) + '</dd>';
    P.extNames.forEach(function (nm) { var v = P.ext[nm][i]; if (v) ex += '<dt>' + esc(nm) + '</dt><dd>' + esc(v) + '</dd>'; });
    if (ex) h += '<div class="sd-label">' + esc(t('cx.fileCols')) + '</div><dl class="kv cx-kv">' + ex + '</dl>';
    if (!h && !P.note[i]) h = '<div class="empty">' + t('side.noInfo') + '</div>';
    $('#sdCx').innerHTML = h;
  }

  // ---- LQA error form
  function buildIssueForm() {
    var P = GQ.P;
    if (!P) return;
    var m = P.meta.model;
    sevStyle();
    $('#isCat').innerHTML = m.categories.map(function (c) { return '<option value="' + esc(c.id) + '">' + esc(GQ.L(c.name)) + '</option>'; }).join('');
    $('#isSev').innerHTML = m.severities.map(function (s, k) {
      return '<button type="button" class="sv' + k + '" data-sev="' + esc(s.id) + '">' + esc(GQ.L(s.name)) + '<small>' + s.weight + '</small></button>';
    }).join('');
    if (!P.ix.cat[form.cat]) { form.cat = m.categories.length ? m.categories[0].id : ''; form.sub = ''; }
    if (!P.ix.sev[form.sev]) {
      // default to the mildest severity that still costs points
      var d = m.severities.filter(function (s) { return Number(s.weight) > 0; })
        .sort(function (x, y) { return Number(x.weight) - Number(y.weight); })[0] || m.severities[0];
      form.sev = d ? d.id : '';
    }
    syncForm();
  }
  function syncForm() {
    var P = GQ.P, c = P.ix.cat[form.cat], subs = (c && c.subs) || [];
    $('#isCat').value = form.cat;
    $('#isSubRow').hidden = !subs.length;
    $('#isSub').innerHTML = '<option value="">' + esc(t('issue.none')) + '</option>' +
      subs.map(function (s) { return '<option value="' + esc(s.id) + '">' + esc(GQ.L(s.name)) + '</option>'; }).join('');
    if (form.sub && !P.ix.sub[form.cat + '/' + form.sub]) form.sub = '';
    $('#isSub').value = form.sub;
    $$('#isSev button').forEach(function (b) { b.classList.toggle('on', b.dataset.sev === form.sev); });
    $$('#isSide button').forEach(function (b) { b.classList.toggle('on', b.dataset.side === form.side); });
    $('#isQuoteRow').hidden = !form.q;
    $('#isQuote').textContent = form.q;
    $('#isTitle').textContent = t(form.editId ? 'issue.edit' : 'issue.add');
    $('#isSubmit').textContent = t(form.editId ? 'issue.updateBtn' : 'issue.addBtn');
    $('#isCancel').hidden = false;
    $('#isForm').classList.toggle('editing', !!form.editId);
  }
  function resetFormEntry() {
    form.s = -1; form.e = -1; form.q = ''; form.editId = null; form.fromQa = null;
    $('#isComment').value = '';
  }
  // The error form stays folded into one button until it is needed (Ctrl+E, text selected in the grid, "LQA へ", editing an error).
  var formOpen = false;
  function showForm(open) {
    formOpen = !!open;
    $('#isForm').hidden = !formOpen;
    $('#isDock').hidden = formOpen;
    $('#pane-lqa').classList.toggle('form-open', formOpen);     // the form sticks to the bottom; the 挿入 buttons show
  }
  // While the error form is open, a QA warning's text or a term can be put into its comment with one click
  // (where the cursor was in the comment, else at the end), so the reviewer does not retype it.
  function insBtn(text) {
    return '<button type="button" class="ins" data-ins="' + esc(text) + '" title="' + esc(t('issue.insertTip')) + '">' + t('issue.insert') + '</button>';
  }
  function insertIntoComment(s) {
    var c = $('#isComment'), v = c.value, a = c.selectionStart, e = c.selectionEnd;
    if (a == null || (a === 0 && e === 0 && v)) { a = e = v.length; }
    if (a > 0 && !/\s$/.test(v.slice(0, a))) s = ' ' + s;
    c.value = v.slice(0, a) + s + v.slice(e);
    c.focus();
    c.selectionStart = c.selectionEnd = a + s.length;
  }
  function closeForm() { cancelIssueEdit(); showForm(false); }
  function cancelIssueEdit() {
    if (!form.editId && !form.q && !form.fromQa) return;
    var wasEdit = form.editId;
    resetFormEntry();
    if (GQ.P) { syncForm(); if (wasEdit && curIdx >= 0) { grid.dirty(curIdx); renderSideIssues(); } }
  }
  function submitIssue() {
    if (curIdx < 0 || !form.cat || !form.sev) return;
    var is = { cat: form.cat, sub: form.sub, sev: form.sev, side: form.side, s: form.s, e: form.e, q: form.q, c: $('#isComment').value.trim() };
    var qa = form.fromQa, id = form.editId;
    resetFormEntry();
    syncForm();
    if (id) proj.updateIssue(curIdx, id, is); else proj.addIssue(curIdx, is);
    if (qa) proj.ignoreQa(curIdx, qa.type, qa.msg);
    window.getSelection().removeAllRanges();
    showForm(false);
  }
  // Remember the text the reviewer selected in a source/target cell as the location of the next LQA error.
  function captureSel(cell) {
    var sel = window.getSelection();
    if (!sel.rangeCount || sel.isCollapsed) return false;
    var r = sel.getRangeAt(0);
    if (!cell.contains(r.startContainer) || !cell.contains(r.endContainer)) return false;
    var pre = document.createRange();
    pre.selectNodeContents(cell);
    pre.setEnd(r.startContainer, r.startOffset);
    var q = r.toString();
    if (!q.trim()) return false;
    form.side = cell.dataset.side; form.s = pre.toString().length; form.e = form.s + q.length; form.q = q;
    pane = 'lqa';
    renderTabs();
    showForm(true);
    syncForm();
    return true;
  }
  function qaToLqa(w) {
    var ix = GQ.P.ix;
    resetFormEntry();
    (QA_CAT[w.type] || (GQ.plugin && GQ.plugin.checkCats(w.type)) || []).some(function (c) {
      if (!ix.cat[c[0]]) return false;
      form.cat = c[0];
      form.sub = c[1] && ix.sub[c[0] + '/' + c[1]] ? c[1] : '';
      return true;
    });
    form.side = 't';
    form.fromQa = { type: w.type, msg: w.msg };
    $('#isComment').value = '[QA] ' + qaLqaText(w);
    pane = 'lqa';
    renderTabs();
    showForm(true);
    syncForm();
    $('#isComment').focus();
  }

  // ---- highlighting what a QA warning is about (Memsource's "QAの問題をハイライト")
  var qaHl = true, NUM_RE = /[0-9０-９]+(?:[.,][0-9０-９]+)*/g;
  function spans(re, text) { var out = [], m; re.lastIndex = 0; while ((m = re.exec(text))) { if (!m[0].length) { re.lastIndex++; continue; } out.push({ at: m.index, len: m[0].length, key: m[0] }); } return out; }
  function numbersOf(text) {       // numbers outside tags, compared without separators and in half-width
    var tags = spans(GQ.tagRe(), text);
    return spans(NUM_RE, text).filter(function (n) { return !tags.some(function (g) { return n.at >= g.at && n.at < g.at + g.len; }); })
      .map(function (n) { n.key = n.key.replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xfee0); }).replace(/[.,]/g, ''); return n; });
  }
  function markDiff(a, b, into) {   // the items of a that b has no counterpart for
    var cnt = {};
    b.forEach(function (x) { cnt[x.key] = (cnt[x.key] || 0) + 1; });
    a.forEach(function (x) { if (cnt[x.key]) cnt[x.key]--; else into.push([x.at, x.at + x.len, 'qh']); });
  }
  function qaMarks(i, s, g) {
    var ws = proj.qaOf(i), ms = [], mt = [];
    ws.forEach(function (w) {
      var m, a, b;
      switch (w.type) {
        case 'numbers': a = numbersOf(s); b = numbersOf(g); markDiff(a, b, ms); markDiff(b, a, mt); break;
        case 'tags': a = spans(GQ.tagRe(), s); b = spans(GQ.tagRe(), g); markDiff(a, b, ms); markDiff(b, a, mt); break;
        case 'doubleSpace': spans(/ {2,}/g, g).forEach(function (x) { mt.push([x.at, x.at + x.len, 'qh']); }); break;
        case 'leadSpace': if ((m = /^\s+/.exec(s))) ms.push([0, m[0].length, 'qh']); if ((m = /^\s+/.exec(g))) mt.push([0, m[0].length, 'qh']); break;
        case 'trailSpace': if ((m = /\s+$/.exec(s))) ms.push([m.index, s.length, 'qh']); if ((m = /\s+$/.exec(g))) mt.push([m.index, g.length, 'qh']); break;
        case 'hankana': spans(/[\uff66-\uff9f]+/g, g).forEach(function (x) { mt.push([x.at, x.at + x.len, 'qh']); }); break;
        case 'zenalnum': spans(/[\uff10-\uff19\uff21-\uff3a\uff41-\uff5a]+/g, g).forEach(function (x) { mt.push([x.at, x.at + x.len, 'qh']); }); break;
        case 'tagNest': case 'tagSpace':
          m = w.type === 'tagNest' ? w.msg : w.msg.replace(/^[+\u2212] \u2423?/, '').replace(/\u2423$/, '');
          a = m ? g.indexOf(m) : -1;
          if (a >= 0) mt.push([a, a + m.length, 'qh']);
          break;
        case 'inconsTgt': case 'inconsSrc':
          a = qaX(w); b = w.type === 'inconsTgt' ? g : s;
          // a difference that is most of the text is not worth marking
          if (a && a[1] && a[0] + a[1] <= b.length && (a[1] <= 30 || a[1] * 2 <= b.length)) (w.type === 'inconsTgt' ? mt : ms).push([a[0], a[0] + a[1], 'qh']);
          break;
        case 'endPunct':
          if ((m = /\S\s*$/.exec(s))) ms.push([m.index, m.index + 1, 'qh']);
          if ((m = /\S\s*$/.exec(g))) mt.push([m.index, m.index + 1, 'qh']);
          break;
      }
    });
    return ms.length || mt.length ? { s: ms, t: mt } : null;
  }

  // ============================================================ keyboard shortcuts
  // The editor's commands and their default keys. The user can change them (⌨ in the top bar, or ⋯ in the editor);
  // the choice is kept per PC in localStorage gq.keys as { command: [key, key] }. Each command has up to two keys.
  // Scope 'form' = only while the cursor is in the LQA error form, where it wins over the same key in scope 'ed'.
  var KEY_ACTS = [
    ['ok', 'ed', ['1', 'Ctrl+Enter']], ['ng', 'ed', ['2', 'Shift+Enter']], ['ask', 'ed', ['3']], ['ex', 'ed', ['4']], ['none', 'ed', ['0', 'Ctrl+Shift+Enter']],
    ['next', 'ed', ['Alt+ArrowDown']], ['prev', 'ed', ['Alt+ArrowUp']], ['nextUnrev', 'ed', ['F8']], ['goto', 'ed', ['Ctrl+G']], ['find', 'ed', ['Ctrl+F']],
    ['addErr', 'ed', ['Ctrl+E']], ['submitErr', 'form', ['Ctrl+Enter']], ['save', 'ed', ['Ctrl+S']]];
  var KEY_RUN = {
    ok: function () { setAndNext(1); }, ng: function () { setAndNext(2); }, ask: function () { setAndNext(4); }, ex: function () { setAndNext(5); },
    none: function () { setAndNext(0); },
    next: function () { grid.move(1); grid.focus(); }, prev: function () { grid.move(-1); grid.focus(); },
    nextUnrev: function () { nextUnreviewed(); }, goto: function () { gotoDlg(); },
    find: function () { $('#fSrc').focus(); $('#fSrc').select(); },
    addErr: function () { pane = 'lqa'; renderTabs(); showForm(true); $('#isComment').focus(); },
    submitErr: function () { submitIssue(); }, save: function () { proj.flush(); }
  };
  // keys that the grid, text selection, dialogs or the browser itself need
  var KEY_RESERVED = /^(Tab|Shift\+Tab|Escape|Enter|Space|Backspace|Delete|(Shift\+)?(ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Home|End|PageUp|PageDown)|Ctrl\+(Home|End|A|C|V|X|Z|Y|W|T|N|R|P|Tab|F5|Shift\+(Tab|T|N|W|I|J))|Alt\+(F4|ArrowLeft|ArrowRight|Home)|F1|F5|F7|F11|F12)$/;
  var keys = {}, keyMap = {};        // keys: command -> [key, …]; keyMap: scope + ' ' + key -> command
  function setKeys(o) {
    keys = {}; keyMap = {};
    KEY_ACTS.forEach(function (a) {
      var l = o && Array.isArray(o[a[0]]) ? o[a[0]].filter(function (k) { return typeof k === 'string' && k && !KEY_RESERVED.test(k); }).slice(0, 2) : a[2].slice();
      keys[a[0]] = l;
      l.forEach(function (k) { if (!keyMap[a[1] + ' ' + k]) keyMap[a[1] + ' ' + k] = a[0]; });
    });
  }
  function loadKeys() {
    var saved = null;
    try { saved = JSON.parse(localStorage.getItem('gq.keys') || 'null'); } catch (e) { /* ignore */ }
    setKeys(saved);
  }
  function keyFirst(act) { return (keys[act] || [])[0] || ''; }
  // a keydown as "Ctrl+Alt+Shift+Key"; letters and digits by their physical key, so NumLock, IME and Shift do not change them
  function comboOf(e) {
    var k = e.key, m = /^(?:Digit|Numpad)(\d)$/.exec(e.code || '') || /^Key([A-Z])$/.exec(e.code || '');
    if (m) k = m[1];
    else if (k === ' ') k = 'Space';
    else if (k.length === 1) k = k.toUpperCase();
    if (!k || /^(Control|Shift|Alt|Meta|OS|AltGraph|Process|Unidentified|Dead|CapsLock|NumLock|ScrollLock)$/.test(k)) return '';
    return (e.ctrlKey ? 'Ctrl+' : '') + (e.altKey ? 'Alt+' : '') + (e.shiftKey ? 'Shift+' : '') + k;
  }
  var KEY_SHOW = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' };
  function keyText(c) { return c.replace(/Arrow(Up|Down|Left|Right)/, function (a) { return KEY_SHOW[a]; }); }
  // the places that show keys
  function refreshKeyHints() {
    renderToolbar();
    $('#tbNext').title = keyText(keyFirst('nextUnrev'));
    $('#tbGoto').title = keyText(keyFirst('goto'));
    var k = keyFirst('submitErr');
    $('#isHintKey').textContent = k ? t('issue.hintKey', { key: keyText(k) }) : '';
    $('#isOpen').textContent = '+ ' + t('issue.addBtn');
    $('#isOpenHint').textContent = keyText(keyFirst('addErr'));
  }
  function keysDlg() {
    var work = {}, cap = null, msg = '';
    KEY_ACTS.forEach(function (a) { work[a[0]] = keys[a[0]].slice(); });
    function scopeOf(act) { for (var i = 0; i < KEY_ACTS.length; i++) if (KEY_ACTS[i][0] === act) return KEY_ACTS[i][1]; return 'ed'; }
    function body() {
      return '<p class="muted">' + esc(t('keys.lead')) + '</p><table class="tbl keys-tbl"><thead><tr><th>' + esc(t('keys.command')) + '</th><th>' + esc(t('keys.key1')) +
        '</th><th>' + esc(t('keys.key2')) + '</th></tr></thead><tbody>' + KEY_ACTS.map(function (a) {
          return '<tr><td>' + esc(t('keys.a.' + a[0])) + '</td>' + [0, 1].map(function (s) {
            var k = work[a[0]][s], on = cap && cap[0] === a[0] && cap[1] === s;
            return '<td><span class="key-slot"><button type="button" class="btn small key-btn' + (on ? ' cap' : '') + '" data-k="' + a[0] + ':' + s + '">' +
              (on ? esc(t('keys.press')) : k ? '<kbd>' + esc(keyText(k)) + '</kbd>' : '<span class="muted">—</span>') + '</button>' +
              (k && !on ? '<button type="button" class="link" data-x="' + a[0] + ':' + s + '" title="' + esc(t('keys.clear')) + '">✕</button>' : '') + '</span></td>';
          }).join('') + '</tr>';
        }).join('') + '</tbody></table><div class="keys-msg' + (msg ? '' : ' muted') + '">' + esc(msg || t('keys.note')) + '</div>';
    }
    return openDialog('<div class="dlg-head">' + esc(t('keys.title')) + '</div><div class="dlg-body keys-dlg" id="kyBody">' + body() + '</div><div class="dlg-foot">' +
      '<button class="btn ghost" id="kyReset">' + esc(t('keys.reset')) + '</button><span class="grow"></span><button class="btn ghost" data-close>' + esc(t('common.cancel')) +
      '</button><button class="btn primary" id="kyOk">' + esc(t('common.save')) + '</button></div>', function (d, close) {
      var el = $('#kyBody', d);
      function draw() { el.innerHTML = body(); if (cap) { var b = $('.key-btn.cap', el); if (b) b.focus(); } }
      el.onclick = function (e) {
        var b = e.target.closest('[data-k],[data-x]');
        if (!b) return;
        var p = (b.dataset.k || b.dataset.x).split(':');
        msg = '';
        if (b.dataset.x) { work[p[0]].splice(+p[1], 1); cap = null; } else cap = [p[0], Math.min(+p[1], work[p[0]].length)];
        draw();
      };
      d.addEventListener('keydown', function (e) {
        if (!cap) return;
        e.preventDefault(); e.stopPropagation();
        if (e.key === 'Escape') { cap = null; msg = ''; draw(); return; }
        if (e.isComposing) return;
        var c = comboOf(e);
        if (!c) return;
        if (KEY_RESERVED.test(c)) { msg = t('keys.reserved', { key: keyText(c) }); draw(); return; }
        var act = cap[0], sc = scopeOf(act), from = [];
        KEY_ACTS.forEach(function (a) {
          var i = work[a[0]].indexOf(c);
          if (i < 0 || a[1] !== sc || (a[0] === act)) return;
          work[a[0]].splice(i, 1);
          from.push(t('keys.a.' + a[0]));
        });
        var l = work[act].filter(function (k, i) { return k !== c || i === cap[1]; }), at = Math.min(cap[1], l.length);
        l[at] = c;
        work[act] = l.filter(function (k, i) { return l.indexOf(k) === i; }).slice(0, 2);
        msg = from.length ? t('keys.moved', { key: keyText(c), cmd: from.join('、') }) : '';
        cap = null;
        draw();
      }, true);
      $('#kyReset', d).onclick = function () { KEY_ACTS.forEach(function (a) { work[a[0]] = a[2].slice(); }); cap = null; msg = t('keys.resetDone'); draw(); };
      $('#kyOk', d).onclick = function () {
        try { localStorage.setItem('gq.keys', JSON.stringify(work)); } catch (e) { /* storage disabled: lasts for this session only */ }
        setKeys(work);
        refreshKeyHints();
        close(true);
        toast(t('keys.saved'));
      };
    });
  }

  // ---- navigation / bulk actions
  // Set the review status of the current segment from the keyboard / toolbar. OK and "needs fix" move on to the next segment.
  function setAndNext(st) {
    if (curIdx < 0) return;
    if (st === 1 && proj.blockingCount(curIdx)) st = 2;      // a segment with open, penalised LQA errors cannot be OK
    proj.setStatus(curIdx, st);
    if (st !== 0) grid.move(1);
    grid.focus();
  }
  function nextUnreviewed() {
    var P = GQ.P;
    for (var p = grid.cur + 1; p < grid.count; p++) if (P.status[grid.idxAt(p)] === 0) { grid.select(p, true); grid.ensureVisible(p, true); grid.focus(); return; }
    toast(t('menu.noUnreviewed'));
  }
  function gotoDlg() {
    openDialog('<div class="dlg-head">' + t('goto.title') + '</div><div class="dlg-body form"><div class="frow"><label>' + t('goto.label') +
      '</label><input id="gtNo" class="inp short" type="number" min="1" max="' + GQ.P.n + '"></div></div><div class="dlg-foot"><button class="btn ghost" data-close>' +
      t('common.cancel') + '</button><button class="btn primary" id="gtOk">' + t('common.ok') + '</button></div>', function (d, close) {
      var go = function () {
        var n = parseInt($('#gtNo', d).value, 10);
        close(true);
        if (!n || n < 1 || n > GQ.P.n) return;
        if (!grid.selectIdx(n - 1)) { clearFilter(true); grid.selectIdx(n - 1); }
        grid.focus();
      };
      $('#gtOk', d).onclick = go;
      $('#gtNo', d).onkeydown = function (e) { if (e.key === 'Enter') go(); };
      setTimeout(function () { var el = $('#gtNo', d); if (el) el.focus(); }, 30);
    });
  }
  function bulkStatus(to) {
    var P = GQ.P, n = 0, p, i;
    for (p = 0; p < grid.count; p++) {
      i = grid.idxAt(p);
      if (to === 1 ? P.status[i] === 0 : (P.status[i] !== 0 && !proj.activeCount(i))) n++;
    }
    if (!n) { toast(t('bulk.nothing')); return; }
    confirmDlg(t(to === 1 ? 'bulk.confirmOk' : 'bulk.confirmReset', { n: fmt(n) })).then(function (ok) {
      if (!ok) return;
      for (p = 0; p < grid.count; p++) {
        i = grid.idxAt(p);
        if (to === 1 ? P.status[i] === 0 : (P.status[i] !== 0 && !proj.activeCount(i))) P.status[i] = to;
      }
      proj.touch();
      grid.invalidate();
      renderSide();
      updateStatusbar();
      toast(t('bulk.done', { n: fmt(n) }));
    });
  }
  function sampleDlg() {
    var total = grid.count;
    openDialog('<div class="dlg-head">' + t('sample.title') + '</div><div class="dlg-body form"><p>' + t('sample.lead', { n: fmt(total) }) + '</p>' +
      '<div class="frow"><label>' + t('sample.size') + '</label><input id="smN" class="inp short" type="number" min="1" value="10">' +
      '<select id="smUnit" class="sel"><option value="pct">%</option><option value="seg">' + t('sample.segs') + '</option></select></div>' +
      '</div><div class="dlg-foot"><button class="btn ghost" data-close>' + t('common.cancel') + '</button><button class="btn primary" id="smOk">' +
      t('sample.do') + '</button></div>', function (d, close) {
      $('#smOk', d).onclick = function () {
        var v = parseFloat($('#smN', d).value) || 0, k = $('#smUnit', d).value === 'pct' ? Math.round(total * v / 100) : Math.round(v);
        k = Math.max(0, Math.min(total, k));
        close(true);
        if (!k) return;
        var P = GQ.P, pick = new Int32Array(total), p;
        for (p = 0; p < total; p++) pick[p] = grid.idxAt(p);
        for (p = 0; p < k; p++) {                      // partial Fisher–Yates shuffle
          var r = p + Math.floor(Math.random() * (total - p)), tmp = pick[p];
          pick[p] = pick[r]; pick[r] = tmp;
        }
        P.sample.fill(0);
        for (p = 0; p < k; p++) P.sample[pick[p]] = 1;
        proj.touch();
        F.issue = 'sample';
        fillFilterOptions();
        applyFilter();
        toast(t('sample.done', { n: fmt(k) }));
      };
    });
  }
  function showMenu(anchor, items) {
    var m = $('#menu');
    m.innerHTML = items.map(function (it, k) { return it ? '<button data-k="' + k + '">' + esc(it[0]) + (it[2] ? '<kbd>' + it[2] + '</kbd>' : '') + '</button>' : '<hr>'; }).join('');
    m.hidden = false;
    var r = anchor.getBoundingClientRect();
    m.style.top = (r.bottom + 4) + 'px';
    m.style.left = Math.max(8, r.right - m.offsetWidth) + 'px';
    m.onclick = function (e) {
      var b = e.target.closest('button');
      if (!b) return;
      m.hidden = true;
      items[+b.dataset.k][1]();
    };
    setTimeout(function () {
      document.addEventListener('mousedown', function h(e) {
        if (!m.contains(e.target)) m.hidden = true;
        document.removeEventListener('mousedown', h);
      });
    }, 0);
  }

  // ============================================================ import (with options, like memoQ's document import dialog)
  var XML_EXT = /^(xlf|xliff|sdlxliff|mxliff|mqxliff|tmx|xml)$/, TABLE_EXT = /^(csv|tsv|tab|txt|xlsx)$/;
  var ACCEPT = '.xlf,.xliff,.sdlxliff,.mxliff,.mqxliff,.tmx,.xml,.csv,.tsv,.tab,.txt,.xlsx';
  var FILTER_NAME = { xlf: 'XLIFF', xliff: 'XLIFF', xml: 'XLIFF (XML)', sdlxliff: 'SDL XLIFF', mxliff: 'Phrase / Memsource XLIFF', mqxliff: 'memoQ XLIFF',
    tmx: 'TMX', xlsx: 'Microsoft Excel', csv: 'CSV', tsv: 'TSV', tab: 'TSV', txt: 'Text (delimited)' };
  var impSeq = 0;
  function colName(k) { var s = ''; k++; while (k > 0) { s = String.fromCharCode(65 + (k - 1) % 26) + s; k = Math.floor((k - 1) / 26); } return s; }
  function guessMap(info) {
    var first = info.preview[0] || [], g = { src: 0, tgt: info.cols > 1 ? 1 : -1, key: -1, note: -1, header: false, extra: true };
    first.forEach(function (v, k) {
      var s = String(v || '').trim().toLowerCase();
      if (/^(source|src|原文|ソース|original)/.test(s)) { g.src = k; g.header = true; }
      else if (/^(target|tgt|訳文|ターゲット|translation|翻訳)/.test(s)) { g.tgt = k; g.header = true; }
      else if (/^(id|key|キー|resname|string ?id)$/.test(s)) { g.key = k; g.header = true; }
      else if (/^(note|notes|comment|備考|コメント|context)/.test(s)) { g.note = k; g.header = true; }
    });
    return g;
  }
  function mapSummary(m) {
    return t('imp.mapSummary', { s: colName(m.src), t: m.tgt >= 0 ? colName(m.tgt) : '–' }) + (m.key >= 0 ? ' · ID ' + colName(m.key) : '');
  }
  function configHtml(it, k) {
    var info = it.info, first = info.preview[0] || [], m = it.map;
    function opts(sel, none) {
      var h = none ? '<option value="-1">' + t('import.none') + '</option>' : '';
      for (var c = 0; c < info.cols; c++) {
        var sample = String(first[c] == null ? '' : first[c]).slice(0, 24);
        h += '<option value="' + c + '"' + (c === sel ? ' selected' : '') + '>' + colName(c) + (sample ? ': ' + esc(sample) : '') + '</option>';
      }
      return h;
    }
    var h = '<div class="imp-cfg-in"><div class="imp-cols">' +
      '<div class="frow"><label>' + t('import.srcCol') + '</label><select data-m="src" class="sel">' + opts(m.src) + '</select></div>' +
      '<div class="frow"><label>' + t('import.tgtCol') + '</label><select data-m="tgt" class="sel">' + opts(m.tgt, true) + '</select></div>' +
      '<div class="frow"><label>' + t('import.keyCol') + '</label><select data-m="key" class="sel">' + opts(m.key, true) + '</select></div>' +
      '<div class="frow"><label>' + t('import.noteCol') + '</label><select data-m="note" class="sel">' + opts(m.note, true) + '</select></div>' +
      '<div class="frow"><label></label><label class="chk"><input type="checkbox" data-m="header"' + (m.header ? ' checked' : '') + '><span>' + t('import.header') + '</span></label></div>' +
      '<div class="frow"><label></label><label class="chk"><input type="checkbox" data-m="extra"' + (m.extra ? ' checked' : '') + '><span>' + t('import.extra') + '</span></label></div></div>' +
      '<div class="preview"><table class="tbl"><thead><tr>';
    for (var c2 = 0; c2 < info.cols; c2++) h += '<th>' + colName(c2) + '</th>';
    h += '</tr></thead><tbody>';
    info.preview.slice(0, 6).forEach(function (r) {
      h += '<tr>';
      for (var c3 = 0; c3 < info.cols; c3++) h += '<td>' + esc(String(r[c3] == null ? '' : r[c3]).slice(0, 60)) + '</td>';
      h += '</tr>';
    });
    return h + '</tbody></table></div></div>';
  }
  function importDialog(items) {
    var h = '<div class="dlg-head">' + t('imp.title') + '</div><div class="dlg-body wide"><table class="tbl imp"><thead><tr><th></th><th>' + t('imp.colFile') + '</th><th>' +
      t('imp.colFilter') + '</th><th class="num">' + t('imp.colSize') + '</th><th>' + t('imp.colConfig') + '</th></tr></thead><tbody>';
    items.forEach(function (it, k) {
      h += '<tr data-k="' + k + '"><td><input type="checkbox" data-on' + (it.kind ? ' checked' : ' disabled') + '></td><td><b>' + esc(it.file.name) + '</b></td><td>' +
        (it.kind ? esc(FILTER_NAME[it.ext] || it.ext) : '<span class="muted">' + t('imp.unsupported') + '</span>') + '</td><td class="num">' + fmtSize(it.file.size) + '</td><td>' +
        (it.kind === 'table' ? '<span class="imp-sum">' + esc(mapSummary(it.map)) + '</span> <button class="link" data-cfg>' + t('imp.config') + '</button>' :
          '<span class="muted">' + (it.kind ? t('imp.auto') : '–') + '</span>') + '</td></tr>';
      if (it.kind === 'table') h += '<tr class="imp-cfg" data-cfgfor="' + k + '" hidden><td></td><td colspan="4">' + configHtml(it, k) + '</td></tr>';
    });
    h += '</tbody></table></div><div class="dlg-foot"><span class="hint grow">' + t('imp.hint', { src: GQ.P.meta.srcLang, tgt: GQ.P.meta.tgtLang }) + '</span><button class="btn ghost" data-close>' +
      t('common.cancel') + '</button><button class="btn primary" id="impOk">' + t('common.ok') + '</button></div>';
    return openDialog(h, function (d, close) {
      function readMap(k) {
        var row = $('[data-cfgfor="' + k + '"]', d), m = {};
        ['src', 'tgt', 'key', 'note'].forEach(function (f) { m[f] = +$('[data-m=' + f + ']', row).value; });
        m.header = $('[data-m=header]', row).checked;
        m.extra = $('[data-m=extra]', row).checked;
        return m;
      }
      d.onclick = function (e) {
        var b = e.target.closest('[data-cfg]');
        if (!b) return;
        var row = $('[data-cfgfor="' + b.closest('tr').dataset.k + '"]', d);
        row.hidden = !row.hidden;
      };
      d.onchange = function (e) {
        var row = e.target.closest('.imp-cfg');
        if (!row) return;
        var k = +row.dataset.cfgfor;
        items[k].map = readMap(k);
        $('tr[data-k="' + k + '"] .imp-sum', d).textContent = mapSummary(items[k].map);
      };
      $('#impOk', d).onclick = function () {
        items.forEach(function (it, k) {
          it.on = !!it.kind && $('tr[data-k="' + k + '"] [data-on]', d).checked;
          if (it.kind === 'table') it.map = readMap(k);
        });
        close(true);
      };
    });
  }
  function importItem(it) {
    var P = GQ.P, name = it.file.name;
    busy(t('busy.reading', { name: name }));
    var p = it.kind === 'table'
      ? GQ.work({ op: 'tableImport', key: it.key, map: it.map })
      : it.file.arrayBuffer().then(function (buf) {
        return GQ.work({ op: 'parse', buf: buf, opt: { srcLang: P.meta.srcLang, tgtLang: P.meta.tgtLang } }, [buf], busyProgress);
      });
    return p.then(function (d) {
      if (!d.count) { toast(t('import.empty', { name: name }), 'err'); return 0; }
      busy(t('busy.saving'));
      return proj.addFile(name, it.ext, d).then(function () { return d.count; });
    });
  }
  function importFiles(files) {
    if (!files.length) return Promise.resolve();
    var items = files.map(function (f) {
      var ext = (/\.([^.]+)$/.exec(f.name) || [0, ''])[1].toLowerCase();
      return { file: f, ext: ext, kind: XML_EXT.test(ext) ? 'xml' : TABLE_EXT.test(ext) ? 'table' : null, key: 'imp' + (++impSeq), on: false };
    });
    var chain = Promise.resolve(), added = 0;
    items.forEach(function (it) {          // tables are parsed up front so the dialog can show a preview
      if (it.kind !== 'table') return;
      chain = chain.then(function () { busy(t('busy.reading', { name: it.file.name })); return it.file.arrayBuffer(); })
        .then(function (buf) { return GQ.work({ op: 'tableLoad', buf: buf, name: it.file.name, key: it.key }, [buf]); })
        .then(function (info) { it.info = info; it.map = guessMap(info); });
    });
    return chain.then(function () { idle(); return importDialog(items); }).then(function () {
      var c2 = Promise.resolve();
      items.forEach(function (it) {
        if (it.on) c2 = c2.then(function () { return importItem(it); }).then(function (n) { added += n || 0; });
        else if (it.kind === 'table') GQ.work({ op: 'tableDrop', key: it.key });
      });
      return c2;
    }).then(function () {
      idle();
      if (added) { toast(t('import.done', { n: fmt(added) })); show('docs'); }
    }).catch(fail);
  }

  // ---- re-import: bring in a new version of a document and keep the review done so far
  function reimportDoc(k) {
    var P = GQ.P, f = P.meta.files[k];
    pickFiles(ACCEPT, false).then(function (files) {
      if (files.length) return reimportFile(k, files[0]);
    }).catch(fail);
  }
  function reimportFile(k, file) {
    var P = GQ.P, f = P.meta.files[k], ext = (/\.([^.]+)$/.exec(file.name) || [0, ''])[1].toLowerCase();
    var it = { file: file, ext: ext, kind: XML_EXT.test(ext) ? 'xml' : TABLE_EXT.test(ext) ? 'table' : null, key: 'imp' + (++impSeq), on: false };
    if (!it.kind) return Promise.reject(new Error(t('imp.unsupported') + ': ' + file.name));
    busy(t('busy.reading', { name: file.name }));
    var load;
    if (it.kind === 'table') {
      load = file.arrayBuffer().then(function (buf) { return GQ.work({ op: 'tableLoad', buf: buf, name: file.name, key: it.key }, [buf]); })
        .then(function (info) { it.info = info; it.map = guessMap(info); idle(); return importDialog([it]); })
        .then(function () {
          if (!it.on) { GQ.work({ op: 'tableDrop', key: it.key }); return null; }
          busy(t('busy.reading', { name: file.name }));
          return GQ.work({ op: 'tableImport', key: it.key, map: it.map });
        });
    } else {
      load = file.arrayBuffer().then(function (buf) {
        return GQ.work({ op: 'parse', buf: buf, opt: { srcLang: P.meta.srcLang, tgtLang: P.meta.tgtLang } }, [buf], busyProgress);
      });
    }
    return load.then(function (d) {
      if (!d) { idle(); return; }
      if (!d.count) { idle(); toast(t('import.empty', { name: file.name }), 'err'); return; }
      var plan = proj.planReimport(k, d);
      idle();
      return reimportDialog(f, file.name, plan).then(function (opts) {
        if (!opts) return;
        busy(t('busy.saving'));
        selDoc = k; page = 'docs';
        return proj.applyReimport(k, file.name, ext, d, plan, opts).then(function () {
          var c = plan.counts, changed = c.tgt + c.src + c.added;
          idle();
          toast(t('reimp.done', { n: fmt(changed) }));
          if (changed) openDoc(k, 'updated');
        });
      });
    });
  }
  function reimportDialog(f, newName, plan) {
    var c = plan.counts;
    function row(label, n, note) { return '<tr><td>' + label + '</td><td class="num"><b>' + fmt(n) + '</b></td><td class="muted">' + note + '</td></tr>'; }
    var h = '<div class="dlg-head">' + t('reimp.title') + '</div><div class="dlg-body"><p>' +
      t('reimp.lead', { old: esc(f.name), file: esc(newName), v: (f.version || 1) + 1 }) + '</p>' +
      '<table class="tbl"><thead><tr><th>' + t('reimp.colKind') + '</th><th class="num">' + t('report.segs') + '</th><th>' + t('reimp.colAction') + '</th></tr></thead><tbody>' +
      row(t('reimp.same'), c.same, t('reimp.sameNote')) + row(t('reimp.tgt'), c.tgt, t('reimp.changedNote')) + row(t('reimp.src'), c.src, t('reimp.changedNote')) +
      row(t('reimp.added'), c.added, t('reimp.addedNote')) +
      row(t('reimp.removed'), c.removed, c.removedIssues ? t('reimp.removedNote', { n: fmt(c.removedIssues) }) : t('reimp.removedPlain')) + '</tbody></table>' +
      (c.openIssues ? '<p class="reimp-opt"><label class="chk wrap"><input type="checkbox" id="riResolve" checked><span>' + t('reimp.resolve', { n: fmt(c.openIssues) }) + '</span></label></p>' : '') +
      '<p class="hint">' + t('reimp.backupHint') + '</p></div><div class="dlg-foot"><button class="btn ghost" data-close>' + t('common.cancel') +
      '</button><button class="btn primary" id="riOk">' + t('reimp.do') + '</button></div>';
    return openDialog(h, function (d, close) {
      $('#riOk', d).onclick = function () { var cb = $('#riResolve', d); close({ resolve: !!(cb && cb.checked) }); };
    });
  }

  // ============================================================ status bar / save state
  var updateStatusbar = GQ.debounce(function () {
    var P = GQ.P, el = $('#statusbar');
    if (!P) { el.innerHTML = '<span class="muted">GengoQA ' + GQ.version + '</span><span class="grow"></span><span class="muted">' + t('sb.offline') + '</span>'; return; }
    var s = proj.stats(), pct = s.segs ? (s.done / s.segs * 100) : 0;
    el.innerHTML = '<span>' + t('sb.segs', { n: fmt(s.segs) }) + '</span><span>' + t('sb.words', { n: fmt(s.words) }) + '</span><span>' +
      t('sb.reviewed', { n: fmt(s.done), pct: GQ.fmtDec(pct, 1) }) + '</span><span class="progress"><i style="width:' + pct.toFixed(2) + '%"></i></span><span>' +
      t('sb.errors', { n: fmt(s.issueCount) }) + '</span><span>' + t('sb.penalty', { n: fmt(s.penalty) }) + '</span><span class="score ' +
      (s.pass == null ? '' : s.pass ? 'pass' : 'fail') + '">' + t('sb.score', { n: scoreText(s.score) }) + '</span><span class="grow"></span><span class="muted">' +
      esc(storageLabel(P.st.kind, P.st.h && P.st.h.name)) + '</span>';
  }, 120);
  GQ.on('saveState', function (s, e) {
    var el = $('#saveState');
    el.textContent = t('save.' + s);
    el.className = 'save-state ' + s;
    if (s === 'error') toast(t('err.generic', { msg: (e && e.message) || '' }), 'err');
  });

  // ============================================================ wiring
  GQ.on('seg', function (i) {
    if (i < pxT.length) measureSeg(i);
    if (grid) grid.dirty(i);
    if (i === curIdx && view === 'editor') {
      renderSideStatus(); renderTabs(); renderSideIssues(); renderSideTerms(); renderSideQa(); renderSideChanges();
      if (!$('#sdCx').contains(document.activeElement)) renderSideCx();     // e.g. a check box ticked in the grid; never while typing there
    }
    updateStatusbar();
  });
  GQ.on('qa', function () {
    if (grid) grid.invalidate();
    if (curIdx >= 0) { renderSideQa(); renderTabs(); }
    if (view === 'ph' && page === 'qa') RENDER.qa();
    updateStatusbar();
  });
  GQ.on('data', function () { keyOrderCache = null; applyCols(); measureAll(); fillFilterOptions(); applyFilter(); updateStatusbar(); });
  GQ.on('open', function () {
    var P = GQ.P, keepPage = page;
    curIdx = -1; termIx = null;
    F = newFilter();
    curView = ''; freeF = null; keyOrderCache = null;
    renderViewTabs();
    form.cat = null; form.sev = null;
    $('#fSrc').value = ''; $('#fTgt').value = ''; $('#fRegex').checked = false; $('#fCase').checked = false;
    $('#tabs').hidden = false; $('#btnHome').hidden = false;
    $('#projName').textContent = P.meta.name;
    $('#saveState').textContent = '';
    buildIssueForm(); resetFormEntry(); syncForm();
    applyCols();
    fillFilterOptions();
    measureAll();
    grid.setView(null, P.n);          // drop any view left over from the previously open project
    show('ph', P.n ? (keepPage === 'docs' ? 'docs' : 'overview') : 'docs');
    applyFilter();
    renderSide();
  });
  GQ.on('close', function () {
    curIdx = -1; selDoc = -1; page = 'overview'; termIx = null;
    grid.setView(null, 0);
    $('#tabs').hidden = true; $('#btnHome').hidden = true;
    $('#projName').textContent = ''; $('#saveState').textContent = '';
    show('home');
  });
  GQ.on('lang', function () {
    fillLangSel();
    fillFilterOptions();
    refreshKeyHints();
    renderViewTabs();
    if (GQ.P) { buildIssueForm(); if (grid) { grid.renderHead(); grid.invalidate(); } renderSide(); applyFilter(); }
    show(view);
  });
  function fillLangSel() {
    fillSelect($('#langSel'), GQ.i18n.langs().map(function (l) { return [l.code, l.name]; }), GQ.i18n.lang());
  }
  function setTheme(th) {
    if (th) document.documentElement.setAttribute('data-theme', th); else document.documentElement.removeAttribute('data-theme');
    try { if (th) localStorage.setItem('gq.theme', th); } catch (e) { /* ignore */ }
  }

  function init() {
    GQ.i18n.init();
    GQ.i18n.apply(document);
    fillLangSel();
    try {
      setTheme(localStorage.getItem('gq.theme'));
      var sw = parseInt(localStorage.getItem('gq.sideW'), 10);
      if (sw) $('.split').style.setProperty('--side-w', sw + 'px');
    } catch (e) { /* ignore */ }

    loadKeys();
    loadCols();
    loadColSize();
    applyCols();
    grid = new GQ.Grid($('#grid'), {
      headHtml: headHtml, rowHtml: rowHtml, rowClass: rowClass, estimate: estimate, onResize: onGridResize,
      onSelect: function (idx) { curIdx = idx; closeForm(); renderSide(); $('#side').scrollTop = 0; GQ.emit('cursor', idx); }
    });
    $('#fBtn').innerHTML = ic('funnel');
    refreshKeyHints();
    grid.head.addEventListener('mousedown', startColDrag);
    grid.head.addEventListener('dblclick', resetColSize);
    grid.body.addEventListener('scroll', function () {
      var x = grid.body.scrollLeft;
      if (grid.head.scrollLeft !== x) { grid.head.scrollLeft = x; $('.filter-row').scrollLeft = x; }
    }, { passive: true });
    $('#fCols').addEventListener('change', function (e) {
      var c = e.target.dataset.col;
      if (!c) return;
      var v = viewById(curView);
      if (v) { v.cols = Object.assign({}, curPref()); v.cols[c] = e.target.checked ? 1 : 0; saveViewsLater(); }
      else { colPref[c] = e.target.checked ? 1 : 0; saveCols(); }
      applyCols();
    });
    $('#fCols').addEventListener('click', function (e) {
      if (e.target.id !== 'fColAdd') return;
      $('#fPanel').hidden = true;
      setTab = 'general';
      show('ph', 'settings');
      var card = $('#cxCard');
      if (card) card.scrollIntoView();
    });
    $('#fXCol').addEventListener('change', function () { readFilter(); applyFilter(); });
    $('#fXMode').addEventListener('change', function () { readFilter(); applyFilter(); });
    $('#fSort').addEventListener('change', function () { readFilter(); applyFilter(); });
    $('#vTabs').addEventListener('click', function (e) {
      var x = e.target.closest('[data-vx]');
      if (x) { e.stopPropagation(); deleteView(x.dataset.vx); return; }
      if (view !== 'editor') show('editor');      // the tabs sit in the top bar, next to エディター
      if (e.target.closest('#vAdd')) { addView(); return; }
      var b = e.target.closest('[data-v]');
      if (b) switchView(b.dataset.v);
    });
    $('#vTabs').addEventListener('wheel', function (e) {     // many tabs: the mouse wheel scrolls them sideways
      if (this.scrollWidth <= this.clientWidth || !e.deltaY) return;
      this.scrollLeft += e.deltaY;
      e.preventDefault();
    }, { passive: false });
    $('#vTabs').addEventListener('dblclick', function (e) { var b = e.target.closest('[data-v]'); if (b && b.dataset.v) renameView(b.dataset.v); });
    $('#fXVal').addEventListener('input', GQ.debounce(function () { readFilter(); applyFilter(); }, 220));
    // custom columns in the side panel (the translation itself is never editable)
    $('#sdCx').addEventListener('input', function (e) {
      var id = e.target.dataset.cx;
      if (id && e.target.type === 'text' && curIdx >= 0) proj.setCustom(curIdx, id, e.target.value.trim());
    });
    $('#sdCx').addEventListener('change', function (e) {
      var id = e.target.dataset.cx;
      if (!id || curIdx < 0 || e.target.type === 'text') return;
      proj.setCustom(curIdx, id, e.target.type === 'checkbox' ? (e.target.checked ? 1 : 0) : e.target.value);
    });

    // top bar
    $('#tabs').onclick = function (e) { var b = e.target.closest('.tab'); if (b) show(b.dataset.view); };
    $('#phNav').onclick = function (e) { var b = e.target.closest('button'); if (b) show(b.dataset.page); };
    $('#btnHome').onclick = function () { proj.close().catch(fail); };
    $('#langSel').onchange = function () { GQ.i18n.setLang(this.value); };
    $('#btnKeys').onclick = function () { keysDlg(); };
    $('#btnTheme').onclick = function () {
      var cur = document.documentElement.getAttribute('data-theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
      setTheme(cur === 'dark' ? 'light' : 'dark');
    };

    // editor toolbar + filters
    var onFilter = function () { readFilter(); applyFilter(); };
    $('#fSrc').addEventListener('input', GQ.debounce(onFilter, 220));
    $('#fTgt').addEventListener('input', GQ.debounce(onFilter, 220));
    ['fRegex', 'fCase', 'fStatus', 'fIssue', 'fFile'].forEach(function (id) { $('#' + id).addEventListener('change', onFilter); });
    $('#fClear').onclick = function () { clearFilter(); };
    $('#fQa').onclick = function () { F.qaType = ''; fillFilterOptions(); applyFilter(); };
    $('#fBtn').onclick = function (e) {
      var p = $('#fPanel');
      e.stopPropagation();
      p.hidden = !p.hidden;
      if (!p.hidden) {
        document.addEventListener('mousedown', function h(ev) {
          if (p.contains(ev.target) || $('#fBtn').contains(ev.target)) return;
          p.hidden = true;
          document.removeEventListener('mousedown', h);
        });
      }
    };
    renderToolbar();
    $('#tbStatus').onclick = function (e) { var b = e.target.closest('button'); if (b) setAndNext(+b.dataset.st); };
    $('#tbNext').onclick = nextUnreviewed;
    $('#tbGoto').onclick = gotoDlg;
    $('#tbQa').onclick = function () { runQaNow(); };
    try { qaHl = localStorage.getItem('gq.qaHl') !== '0'; } catch (e) { /* ignore */ }
    $('#qaHl').checked = qaHl;
    // tags: shown as numbered icons, as their full text or not at all, and whether what a pair of tags does is shown in the text between
    var tagView = 'icon', tagFx = true;
    try {
      tagView = localStorage.getItem('gq.tagView') || (localStorage.getItem('gq.tagExpand') === '1' ? 'full' : 'icon');
      tagFx = localStorage.getItem('gq.tagFx') !== '0';
    } catch (e) { /* ignore */ }
    if (tagView !== 'full' && tagView !== 'hide') tagView = 'icon';
    var applyTagView = function () {
      document.body.classList.toggle('tags-icon', tagView === 'icon');
      document.body.classList.toggle('tags-hide', tagView === 'hide');
      document.body.classList.toggle('tags-fx', tagFx);
    };
    applyTagView();
    $('#tagView').value = tagView; $('#tagFx').checked = tagFx;
    $('#tagView').onchange = $('#tagFx').onchange = function () {
      tagView = $('#tagView').value; tagFx = $('#tagFx').checked;
      try { localStorage.setItem('gq.tagView', tagView); localStorage.setItem('gq.tagFx', tagFx ? '1' : '0'); } catch (e) { /* ignore */ }
      applyTagView();
      if (GQ.P && grid) { grid.resetHeights(GQ.P.n); grid.rebuild(0); grid.invalidate(); }     // rows wrap differently now
    };
    $('#qaHl').onchange = function () {
      qaHl = this.checked;
      try { localStorage.setItem('gq.qaHl', qaHl ? '1' : '0'); } catch (e) { /* ignore */ }
      grid.invalidate();
    };
    $('#btnMore').onclick = function () {
      showMenu(this, [
        [t('menu.sample'), sampleDlg],
        [t('menu.sampleClear'), function () { GQ.P.sample.fill(0); proj.touch(); if (F.issue === 'sample') { F.issue = ''; fillFilterOptions(); } applyFilter(); }], null,
        [t('menu.bulkOk'), function () { bulkStatus(1); }], [t('menu.bulkReset'), function () { bulkStatus(0); }], null,
        [t('views.addTip') + '…', addView], [t('views.split'), splitDlg], null,
        [t('keys.title') + '…', keysDlg]
      ]);
    };

    // grid cells: select text to mark an error location, click the status to toggle it
    var rowsEl = grid.rows;
    rowsEl.addEventListener('click', function (e) {
      var row = e.target.closest('.g-row'), chk = e.target.closest('.c-chk');
      if (row && row._pos != null && chk) {        // a check-box custom column: click to tick / untick
        var ci = grid.idxAt(row._pos), cm = GQ.P.cx.get(chk.dataset.cx);
        proj.setCustom(ci, chk.dataset.cx, cm && cm.get(ci) ? 0 : 1);
        return;
      }
      if (!row || row._pos == null || !e.target.closest('.c-st')) return;
      var idx = grid.idxAt(row._pos), P = GQ.P;
      if (P.status[idx] === 0) proj.setStatus(idx, 1);
      else if (P.status[idx] === 1) proj.setStatus(idx, 0);
    });
    rowsEl.addEventListener('mouseup', function () {
      setTimeout(function () {
        var sel = window.getSelection();
        if (!sel || sel.isCollapsed || !sel.anchorNode) return;
        var el = sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentNode, cell = el && el.closest ? el.closest('.tx') : null;
        if (cell && rowsEl.contains(cell)) captureSel(cell);
      }, 0);
    });

    // splitter
    $('#splitter').addEventListener('mousedown', function (e) {
      e.preventDefault();
      var split = $('.split'), right = split.getBoundingClientRect().right;
      function mv(ev) {
        var w = Math.max(300, Math.min(right - 420, right - ev.clientX));
        split.style.setProperty('--side-w', w + 'px');
      }
      function up() {
        document.removeEventListener('mousemove', mv); document.removeEventListener('mouseup', up);
        document.body.classList.remove('dragging');
        try { localStorage.setItem('gq.sideW', parseInt(getComputedStyle(split).getPropertyValue('--side-w'), 10)); } catch (x) { /* ignore */ }
      }
      document.body.classList.add('dragging');
      document.addEventListener('mousemove', mv); document.addEventListener('mouseup', up);
    });

    // side panel
    $('#sdTabs').onclick = function (e) { var b = e.target.closest('button'); if (b) { pane = b.dataset.pane; renderTabs(); if (pane === 'lqa') renderSideIssues(); } };   // folding needs the pane visible to measure
    $('#sdStatus').onclick = function (e) { var b = e.target.closest('button'); if (b) proj.setStatus(curIdx, +b.dataset.st); };
    $('#isCat').onchange = function () { form.cat = this.value; form.sub = ''; syncForm(); };
    $('#isSub').onchange = function () { form.sub = this.value; };
    $('#isSev').onclick = function (e) { var b = e.target.closest('button'); if (b) { form.sev = b.dataset.sev; syncForm(); } };
    $('#isSide').onclick = function (e) { var b = e.target.closest('button'); if (b) { form.side = b.dataset.side; form.q = ''; form.s = form.e = -1; syncForm(); } };
    $('#isQuoteClear').onclick = function () { form.q = ''; form.s = form.e = -1; syncForm(); };
    $('#isForm').onsubmit = function (e) { e.preventDefault(); submitIssue(); };
    $('#isCancel').onclick = closeForm;
    $('#isOpen').onclick = function () { KEY_RUN.addErr(); };
    initSecDrag();
    $('#pane-lqa').addEventListener('mousedown', function (e) { if (e.target.closest('[data-ins]')) e.preventDefault(); });   // keep the cursor in the comment
    $('#pane-lqa').addEventListener('click', function (e) {
      var b = e.target.closest('[data-ins]');
      if (!b) return;
      e.stopPropagation();
      if (formOpen) insertIntoComment(b.dataset.ins);
    }, true);
    $('#sdIssues').onclick = function (e) {
      var b = e.target.closest('[data-act]');
      if (!b) return;
      var id = b.closest('.issue').dataset.id, is = (GQ.P.issues.get(curIdx) || []).filter(function (x) { return x.id === id; })[0];
      if (!is) return;
      if (b.dataset.act === 'more') { if (issueOpen.has(id)) issueOpen.delete(id); else issueOpen.add(id); renderSideIssues(); return; }
      if (b.dataset.act === 'hp') { proj.setIssueHp(curIdx, id, +b.dataset.hp); return; }
      if (b.dataset.act === 'res') { proj.resolveIssue(curIdx, id, !is.r); return; }
      if (b.dataset.act === 'del') { if (form.editId === id) resetFormEntry(); proj.removeIssue(curIdx, id); syncForm(); return; }
      form.editId = id; form.cat = is.cat; form.sub = is.sub || ''; form.sev = is.sev; form.side = is.side || 't';
      form.s = is.s; form.e = is.e; form.q = is.q || ''; form.fromQa = null;
      $('#isComment').value = is.c || '';
      syncForm(); showForm(true); grid.dirty(curIdx); renderSideIssues();
      $('#isComment').focus();
    };
    $('#sdQa').onclick = function (e) {
      if (e.target.id === 'sdRunQa') { runQaNow(); return; }
      if (e.target.id === 'sdIgnAll') {
        sideQa.filter(function (w) { return !w.ignored; }).forEach(function (w) { proj.ignoreQa(curIdx, w.type, w.msg, true); });
        GQ.emit('seg', curIdx);
        return;
      }
      var go = e.target.closest('[data-goto]');
      if (go) { jumpToSegment(+go.dataset.goto, 'qa'); return; }
      var b = e.target.closest('[data-act]');
      if (!b) return;
      var w = sideQa[+b.closest('.qaw').dataset.n];
      if (!w) return;
      if (b.dataset.act === 'ign') proj.ignoreQa(curIdx, w.type, w.msg);
      else if (b.dataset.act === 'unign') proj.unignoreQa(curIdx, w.type, w.msg);
      else qaToLqa(w);
    };
    $('#sdTerms').onclick = function (e) {
      if (e.target.id !== 'sdAddTerm') return;
      // text selected in the grid goes into the matching field (memoQ / Memsource "add term" from the editor)
      termDialog(null, form.q ? (form.side === 's' ? { s: form.q.trim() } : { t: form.q.trim() }) : null);
    };
    $('#sdComment').addEventListener('input', function () {
      if (curIdx < 0) return;
      proj.setComment(curIdx, this.value.trim());
      grid.dirty(curIdx);
      renderTabs();
    });

    // keyboard: the commands and keys are in KEY_ACTS (defaults) / gq.keys (the user's choice), see keysDlg
    //   defaults: 1 OK · 2 NG · 3 要確認 · 4 対象外 — set the status and go to the next segment; 0 — back to 未確認
    //   Ctrl+Enter = OK and next (inside the error form: add the error), Shift+Enter = NG and next, Ctrl+Shift+Enter = 未確認
    //   Keys without Ctrl / Alt (digits, Shift+Enter, …) are typing while the cursor is in a text field, so they do nothing there.
    document.addEventListener('keydown', function (e) {
      if (!GQ.P || view !== 'editor' || $('#dlg').open || !e.key || e.isComposing) return;
      var tgt = e.target, inField = /^(INPUT|TEXTAREA|SELECT)$/.test(tgt.tagName || '');
      if (e.key === 'Escape') { if (formOpen || form.editId || form.q) { closeForm(); e.preventDefault(); } return; }
      var c = comboOf(e);
      if (!c) return;
      var act = (tgt.closest && tgt.closest('#isForm') && keyMap['form ' + c]) || keyMap['ed ' + c];
      if (!act || (inField && !e.ctrlKey && !e.altKey && !/^F\d+$/.test(e.key))) return;
      KEY_RUN[act]();
      e.preventDefault();
    });

    // drag & drop import
    document.addEventListener('dragover', function (e) { if (GQ.P) e.preventDefault(); });
    document.addEventListener('drop', function (e) {
      if (!GQ.P || !e.dataTransfer || !e.dataTransfer.files.length) return;
      e.preventDefault();
      importFiles(Array.prototype.slice.call(e.dataTransfer.files));
    });

    document.addEventListener('visibilitychange', function () { if (document.hidden && GQ.P) proj.flush(); });
    window.addEventListener('beforeunload', function (e) {
      if (proj.isDirty()) { proj.flush(); e.preventDefault(); e.returnValue = ''; }
    });

    buildPluginPanes();
    show('home');
  }

  GQ.ui = { openDialog: openDialog, confirmDlg: confirmDlg, toast: toast, fail: fail, busy: busy, idle: idle, pickFiles: pickFiles, rb: rb, ic: ic, kv: kv,
    ensurePerm: ensurePerm, newProjectDlg: newProjectDlg, show: show, renderHome: renderHome, renderSettings: function () { RENDER.settings(); }, updateStatusbar: updateStatusbar,
    refresh: function () { if (view === 'home') renderHome(); else if (view === 'ph' && GQ.P) RENDER[page](); else if (view === 'editor' && GQ.P) renderSide(); } };
  GQ.app = { importFiles: importFiles, reimportFile: reimportFile, show: show, applyFilter: applyFilter, grid: function () { return grid; },
    current: function () { return GQ.P && curIdx >= 0 && curIdx < GQ.P.n ? curIdx : -1; },
    jumpTo: function (i, paneId) { jumpToSegment(i, paneId ? 'pl-' + paneId : null); } };
  // plugins register before the screens are drawn and before the worker is made, so both know every plugin
  function start() { (GQ.plugin ? GQ.plugin.ready : Promise.resolve()).then(init, init); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})(window.GQ);
