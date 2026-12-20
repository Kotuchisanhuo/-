/* FlowDesk connection, as a GengoQA plugin. By files only (FlowDesk's own guide: <FlowDesk>\docs\exchange\).
     read   <data folder>\_Export\structure.json     titles > versions > tasks > language rows, with their ids
     write  <data folder>\_Import\日報\*.json         one file per day: progress and counts of a language row
   One GengoQA project is linked to one FlowDesk language row (the plugin's project data). GengoQA never creates folders
   there and touches nothing else in the data folder.
   The connection (folder handle + last structure read) is app-wide and kept in the plugin settings ('conn'). Where
   folder access is not available, structure.json is loaded by hand and the daily file is downloaded instead.
   This plugin is also the reference for plugin authors: it uses nothing but the api object (see plugins/README.md). */
(function () {
  'use strict';
  var I18N = {
    ja: {
      'rb.fromFlowdesk': 'FlowDesk から作成',
      'rb.flowdesk': 'FlowDesk 接続',
      'rb.fdExport': 'FlowDesk へ出力',
      'new.flowdesk': 'FlowDesk の言語行',
      'fd.title': 'FlowDesk 連携',
      'fd.connTitle': 'FlowDesk との接続',
      'fd.connLead': 'FlowDesk のデータフォルダー (_Export と _Import があるフォルダー) を選択すると、構成 (structure.json) の読み込みと、毎日のファイルの出力を GengoQA が直接行います。',
      'fd.manualHint': 'フォルダーへのアクセスが使えない場合は、structure.json を選んで読み込みます。出力はファイルのダウンロードになるので、取り込みフォルダーへ手動で保存してください。',
      'fd.none': 'まだ接続されていません。',
      'fd.modeDir': 'データフォルダー「{name}」',
      'fd.modeFile': 'structure.json を手動で読み込み',
      'fd.conn': '接続',
      'fd.generatedAt': 'FlowDesk の書き出し日時',
      'fd.loadedAt': '読み込み日時',
      'fd.contents': '内容',
      'fd.rowsCount': 'タイトル {t} 件 · 言語行 {n} 件',
      'fd.importFolder': '取り込みフォルダー',
      'fd.pickFolder': 'データフォルダーを選択',
      'fd.pickFile': 'structure.json を選択',
      'fd.reload': '再読み込み',
      'fd.disconnect': '接続を解除',
      'fd.close': '閉じる',
      'fd.pickTitle': 'FlowDesk の言語行を選択',
      'fd.search': 'タイトル・バージョン・タスク・言語で絞り込み',
      'fd.archived': 'アーカイブ済み',
      'fd.confidential': '秘匿',
      'fd.noRows': '該当する言語行がありません。',
      'fd.linked': '連携先の言語行',
      'fd.notLinked': 'このプロジェクトは、まだ FlowDesk の言語行に連携されていません。',
      'fd.link': '言語行を選択',
      'fd.change': '言語行を変更',
      'fd.unlink': '連携を解除',
      'fd.rowId': '言語行 ID',
      'fd.linkedAt': '連携日時',
      'fd.lastExport': '最終出力',
      'fd.never': 'まだ出力していません',
      'fd.connSettings': '接続の設定',
      'fd.exportTitle': 'FlowDesk へ出力',
      'fd.exportLead': '{date} の終わりの値として、次の内容を渡します。件数はすべて累計です。',
      'fd.item': '項目',
      'fd.value': '値',
      'fd.progress': '進捗 (%)',
      'fd.g.bug': 'BUG の等級・意見',
      'fd.g.cause': 'BUG の原因',
      'fd.g.hpSubmit': 'HP提出',
      'fd.g.hpFix': 'HP修正',
      'fd.g.hpCause': 'HP提出BUGの種類',
      'fd.g.check': 'テキストチェック',
      'fd.g.volume': '物量',
      'fd.volume': '物量 (セグメント数)',
      'fd.opinion': '意見数',
      'fd.checkOk': 'チェックOK',
      'fd.dest': '出力先',
      'fd.destDownload': 'ファイルをダウンロードします。次のフォルダーに保存してください:',
      'fd.doExport': '出力',
      'fd.exported': '「{file}」を FlowDesk の取り込みフォルダーに出力しました。',
      'fd.downloaded': '「{file}」をダウンロードしました。FlowDesk の取り込みフォルダーに保存してください。',
      'fd.warnSev': 'このプロジェクトの重大度が S・A・B・Q・V・意見 と対応していないため、BUG と HP の件数は出力しません。',
      'fd.warnOtherSev': 'S・A・B・Q・V・意見 以外の重大度のエラーが {n} 件あります。件数には含まれません。',
      'fd.warnCat': 'FlowDesk の原因 (誤訳・誤字脱字・不統一・仕様確認・作成基準) に対応しないカテゴリのエラーが {n} 件あります。原因別の件数には含まれません。',
      'fd.warnGone': 'この言語行が FlowDesk の structure.json に見つかりません。FlowDesk で削除された可能性があります。',
      'fd.warnArchived': 'この言語行はアーカイブ済みです。FlowDesk は値を取り込みません。',
      'fd.warnWorkspace': '接続中の FlowDesk は、このプロジェクトを連携したときとは別のデータです。',
      'fd.errNotStructure': 'FlowDesk の structure.json ではありません。',
      'fd.errNoExport': 'このフォルダーに _Export\\structure.json が見つかりません。FlowDesk のデータフォルダーを選択してください。',
      'fd.errFolder': '取り込みフォルダーにアクセスできなかったため、ファイルをダウンロードしました。'
    },
    en: {
      'rb.fromFlowdesk': 'New from FlowDesk',
      'rb.flowdesk': 'FlowDesk connection',
      'rb.fdExport': 'Export to FlowDesk',
      'new.flowdesk': 'FlowDesk language row',
      'fd.title': 'FlowDesk',
      'fd.connTitle': 'Connection to FlowDesk',
      'fd.connLead': 'Select the FlowDesk data folder (the one that holds _Export and _Import). GengoQA then reads the structure (structure.json) and writes the daily files itself.',
      'fd.manualHint': 'If folder access is not available, load structure.json by hand. Exports are then downloaded and you save them into the import folder yourself.',
      'fd.none': 'Not connected yet.',
      'fd.modeDir': 'Data folder “{name}”',
      'fd.modeFile': 'structure.json loaded by hand',
      'fd.conn': 'Connection',
      'fd.generatedAt': 'Written by FlowDesk at',
      'fd.loadedAt': 'Loaded at',
      'fd.contents': 'Contents',
      'fd.rowsCount': '{t} titles · {n} language rows',
      'fd.importFolder': 'Import folder',
      'fd.pickFolder': 'Select data folder',
      'fd.pickFile': 'Select structure.json',
      'fd.reload': 'Reload',
      'fd.disconnect': 'Disconnect',
      'fd.close': 'Close',
      'fd.pickTitle': 'Select a FlowDesk language row',
      'fd.search': 'Filter by title, version, task or language',
      'fd.archived': 'archived',
      'fd.confidential': 'confidential',
      'fd.noRows': 'No matching language rows.',
      'fd.linked': 'Linked language row',
      'fd.notLinked': 'This project is not linked to a FlowDesk language row yet.',
      'fd.link': 'Select language row',
      'fd.change': 'Change language row',
      'fd.unlink': 'Unlink',
      'fd.rowId': 'Language row ID',
      'fd.linkedAt': 'Linked at',
      'fd.lastExport': 'Last export',
      'fd.never': 'not exported yet',
      'fd.connSettings': 'Connection settings',
      'fd.exportTitle': 'Export to FlowDesk',
      'fd.exportLead': 'The following is handed over as the values at the end of {date}. All counts are running totals.',
      'fd.item': 'Item',
      'fd.value': 'Value',
      'fd.progress': 'Progress (%)',
      'fd.g.bug': 'BUG grades / opinions',
      'fd.g.cause': 'BUG causes',
      'fd.g.hpSubmit': 'HP submitted',
      'fd.g.hpFix': 'HP fixed',
      'fd.g.hpCause': 'Kinds of HP-submitted BUGs',
      'fd.g.check': 'Text check',
      'fd.g.volume': 'Volume',
      'fd.volume': 'Volume (segments)',
      'fd.opinion': 'Opinions',
      'fd.checkOk': 'Check OK',
      'fd.dest': 'Destination',
      'fd.destDownload': 'The file is downloaded. Save it into this folder:',
      'fd.doExport': 'Export',
      'fd.exported': 'Wrote “{file}” into the FlowDesk import folder.',
      'fd.downloaded': 'Downloaded “{file}”. Save it into the FlowDesk import folder.',
      'fd.warnSev': 'The severities of this project do not correspond to S / A / B / Q / V / opinion, so BUG and HP counts are not exported.',
      'fd.warnOtherSev': '{n} errors have a severity other than S / A / B / Q / V / opinion and are not counted.',
      'fd.warnCat': '{n} errors are in categories FlowDesk has no cause for; they are left out of the counts by cause.',
      'fd.warnGone': 'This language row is not in FlowDesk\'s structure.json. It may have been deleted in FlowDesk.',
      'fd.warnArchived': 'This language row is archived. FlowDesk will not take the values.',
      'fd.warnWorkspace': 'The connected FlowDesk is a different data set from the one this project was linked to.',
      'fd.errNotStructure': 'This is not a FlowDesk structure.json.',
      'fd.errNoExport': '_Export\\structure.json was not found in that folder. Select the FlowDesk data folder.',
      'fd.errFolder': 'The import folder could not be reached, so the file was downloaded instead.'
    }
  };
  function N(key) { return { ja: I18N.ja[key], en: I18N.en[key] }; }
  function q(sel, root) { return root.querySelector(sel); }
  function qa(sel, root) { return Array.prototype.slice.call(root.querySelectorAll(sel)); }

  var S = { mode: null, handle: null, source: '', structure: null, loadedAt: null }, loaded = null;

  // severity id -> suffix of FlowDesk's count keys (bugS, hpSubmitS, hpFixS …; the opinion count is opinionCount)
  var SEV_KEY = { s: 'S', a: 'A', b: 'B', q: 'Q', v: 'V', opinion: 'Opinion' };
  // category id -> suffix of the cause counts (bugMistranslation, hpMistranslation …)
  var CAUSE_KEY = { mistranslation: 'Mistranslation', typo: 'Typo', inconsistency: 'Inconsistency', specQuestion: 'SpecQuestion', creationStandard: 'CreationStandard' };
  var LANG_GUESS = [[/日本語|japanese/i, 'ja'], [/簡体|简体|simplified/i, 'zh-CN'], [/繁体|繁體|traditional/i, 'zh-TW'], [/中国語|中文|chinese/i, 'zh-CN'],
    [/韓国語|korean/i, 'ko'], [/英語|english/i, 'en'], [/ドイツ語|german/i, 'de'], [/フランス語|french/i, 'fr'], [/スペイン語|spanish/i, 'es'],
    [/イタリア語|italian/i, 'it'], [/ポルトガル語|portuguese/i, 'pt-BR'], [/ロシア語|russian/i, 'ru'], [/タイ語|thai/i, 'th'],
    [/ベトナム語|vietnamese/i, 'vi'], [/インドネシア語|indonesian/i, 'id']];

  // ============================================================ connection
  function init(api) {
    if (!loaded) loaded = api.settings.get('conn').then(function (v) { if (v && v.structure) S = v; }, function () { /* no saved connection */ });
    return loaded;
  }
  function persist(api) {
    return api.settings.set('conn', S.structure ? { mode: S.mode, handle: S.handle, source: S.source, structure: S.structure, loadedAt: S.loadedAt } : null)
      .catch(function () { /* the connection then simply lasts for this session only */ });
  }
  function parse(api, text) {
    var d;
    try { d = JSON.parse(String(text).replace(/^\ufeff/, '')); } catch (e) { d = null; }
    if (!d || !Array.isArray(d.titles)) throw new Error(api.t('fd.errNotStructure'));
    return d;
  }
  function readFromFolder(api, handle) {
    return handle.getDirectoryHandle('_Export').then(function (h) { return h.getFileHandle('structure.json'); })
      .then(function (fh) { return fh.getFile(); }, function (e) { if (e && e.name === 'NotFoundError') throw new Error(api.t('fd.errNoExport')); throw e; })
      .then(function (f) { return f.text(); }).then(function (txt) { return parse(api, txt); });
  }
  // h: the FlowDesk data folder (the one that holds _Export and _Import)
  function useFolder(api, h) {
    return readFromFolder(api, h).then(function (st) {
      S = { mode: 'dir', handle: h, source: h.name, structure: st, loadedAt: new Date().toISOString() };
      return persist(api);
    });
  }
  function connectFolder(api) { return api.pickFolder('readwrite').then(function (h) { return useFolder(api, h); }); }
  function connectFile(api) {
    return api.pickFiles('.json', false).then(function (files) {
      if (!files.length) return;
      return files[0].text().then(function (txt) {
        S = { mode: 'file', handle: null, source: files[0].name, structure: parse(api, txt), loadedAt: new Date().toISOString() };
        return persist(api);
      });
    });
  }
  function disconnect(api) { S = { mode: null, handle: null, source: '', structure: null, loadedAt: null }; return persist(api); }
  // FlowDesk rewrites structure.json whenever something changes, so it is read again before every use.
  function refresh(api) {
    if (S.mode !== 'dir' || !S.handle) return Promise.resolve(S.structure);
    return api.ensurePermission(S.handle, 'readwrite').then(function () { return readFromFolder(api, S.handle); }).then(function (st) {
      S.structure = st; S.loadedAt = new Date().toISOString();
      return persist(api).then(function () { return st; });
    });
  }
  function quietRefresh(api) {
    if (S.mode !== 'dir') return Promise.resolve();
    api.busy(api.t('busy.reading', { name: 'structure.json' }));
    return refresh(api).then(function () { api.idle(); }, function (e) { api.idle(); console.warn(e); api.toast(api.t('err.generic', { msg: e.message }), 'err'); });
  }
  function dailyFolder() { return String(((S.structure || {}).importFolders || {}).daily || ''); }
  function isoShort(s) { return s ? String(s).replace('T', ' ').slice(0, 16) : ''; }

  // every language row with the names of the rows above it
  function rows() {
    var out = [];
    ((S.structure || {}).titles || []).forEach(function (ti) {
      (ti.versions || []).forEach(function (ve) {
        (ve.tasks || []).forEach(function (ta) {
          (ta.languages || []).forEach(function (la) {
            out.push({ id: la.id, title: ti.name, version: ve.name, task: ta.name, language: la.name, titleId: ti.id, versionId: ve.id, taskId: ta.id,
              archived: !!(la.archived || ta.archived || ve.archived || ti.archived), confidential: !!ti.confidential, status: la.status, owner: la.owner || ta.owner || '' });
          });
        });
      });
    });
    return out;
  }
  function findRow(id) { return rows().filter(function (r) { return r.id === id; })[0] || null; }
  function linkOf(row) {
    return { workspaceId: (S.structure || {}).workspaceId || '', rowId: row.id, titleId: row.titleId, versionId: row.versionId, taskId: row.taskId,
      title: row.title, version: row.version, task: row.task, language: row.language, linkedAt: new Date().toISOString(), lastExport: null };
  }
  function pathText(l) { return [l.title, l.version, l.task, l.language].join(' › '); }

  function connSummary(api) {
    if (!S.structure) return api.t('fd.none');
    return (S.mode === 'dir' ? api.t('fd.modeDir', { name: S.source }) : api.t('fd.modeFile') + ' (' + S.source + ')') + ' · ' + isoShort(S.structure.generatedAt);
  }
  function connectDialog(api) {
    return init(api).then(function () {
      var t = api.t, esc = api.esc, kv = api.kv, st = S.structure, h = '<div class="dlg-head">' + t('fd.connTitle') + '</div><div class="dlg-body form"><p>' + t('fd.connLead') + '</p>';
      if (!st) h += '<div class="empty box">' + t('fd.none') + '</div>';
      else {
        h += '<dl class="kv">' + kv(t('fd.conn'), esc(S.mode === 'dir' ? t('fd.modeDir', { name: S.source }) : t('fd.modeFile') + ' (' + S.source + ')')) +
          kv(t('fd.generatedAt'), esc(isoShort(st.generatedAt))) + kv(t('fd.loadedAt'), esc(api.fmtDate(S.loadedAt))) +
          kv(t('fd.contents'), esc(t('fd.rowsCount', { t: st.titles.length, n: rows().length }))) +
          kv(t('fd.importFolder'), '<span class="fd-dest">' + esc(dailyFolder() || '–') + '</span>') + '</dl>';
      }
      h += '<p class="hint">' + t('fd.manualHint') + '</p></div><div class="dlg-foot">' +
        (st ? '<button class="btn ghost" data-do="off">' + t('fd.disconnect') + '</button>' + (S.mode === 'dir' ? '<button class="btn ghost" data-do="reload">' + t('fd.reload') + '</button>' : '') : '') +
        '<span class="grow"></span>' +
        (api.canUseFolders() ? '<button class="btn' + (st ? '' : ' primary') + '" data-do="folder">' + t('fd.pickFolder') + '</button>' : '') +
        '<button class="btn" data-do="file">' + t('fd.pickFile') + '</button><button class="btn ghost" data-close>' + t('fd.close') + '</button></div>';
      return api.dialog(h, function (d, close) {
        qa('[data-do]', d).forEach(function (b) { b.onclick = function () { close(b.dataset.do); }; });
      }).then(function (act) {
        if (!act) return;
        var p = act === 'folder' ? connectFolder(api) : act === 'file' ? connectFile(api) : act === 'reload' ? refresh(api) : disconnect(api);
        return p.then(null, function (e) { api.fail(e); }).then(function () { api.idle(); return connectDialog(api); });   // show the new state
      });
    });
  }
  function ensure(api) {
    return init(api).then(function () { return S.structure ? null : connectDialog(api); }).then(function () {
      if (!S.structure) return false;
      return quietRefresh(api).then(function () { return true; });
    });
  }

  // ============================================================ choosing a language row
  function pickRow(api, currentId) {
    return ensure(api).then(function (ok) {
      if (!ok) return null;
      var t = api.t, esc = api.esc, all = rows(), byId = {};
      all.forEach(function (r) { byId[r.id] = r; });
      var h = '<div class="dlg-head">' + t('fd.pickTitle') + '</div><div class="dlg-body fd-pick"><input class="inp fd-q" type="search" placeholder="' + esc(t('fd.search')) +
        '" autocomplete="off"><div class="fd-list"></div></div><div class="dlg-foot"><span class="hint grow">' + esc(connSummary(api)) +
        '</span><button class="btn ghost" data-close>' + t('common.cancel') + '</button></div>';
      return api.dialog(h, function (d, close) {
        var inp = q('.fd-q', d), list = q('.fd-list', d);
        function draw() {
          var qs = inp.value.trim().toLowerCase(), out = '', last = '';
          all.forEach(function (r) {
            var group = [r.title, r.version, r.task].join(' › ');
            if (qs && (group + ' ' + r.language).toLowerCase().indexOf(qs) < 0) return;
            if (group !== last) { out += '<div class="fd-group">' + esc(group) + (r.confidential ? ' · ' + t('fd.confidential') : '') + '</div>'; last = group; }
            out += '<button class="fd-row' + (r.id === currentId ? ' on' : '') + '" data-id="' + esc(r.id) + '"' + (r.archived ? ' disabled' : '') + '><b>' + esc(r.language) + '</b><span class="muted">' +
              esc(r.owner || '') + '</span><span class="grow"></span><span class="muted">' + (r.archived ? t('fd.archived') : esc(r.status || '')) + '</span></button>';
          });
          list.innerHTML = out || '<div class="empty">' + t('fd.noRows') + '</div>';
        }
        draw();
        inp.oninput = draw;
        list.onclick = function (e) {
          var b = e.target.closest('.fd-row');
          if (b && !b.disabled) close(byId[b.dataset.id]);
        };
        setTimeout(function () { inp.focus(); }, 30);
      });
    });
  }
  function guessLang(name) {
    for (var i = 0; i < LANG_GUESS.length; i++) if (LANG_GUESS[i][0].test(name || '')) return LANG_GUESS[i][1];
    return '';
  }
  function createFromFlowdesk(api) {
    pickRow(api, null).then(function (row) {
      if (!row) return;
      var l = linkOf(row);
      api.newProject({ name: [row.title, row.version, row.task, row.language].join(' / '), tgtLang: guessLang(row.language), modelId: 'flowdesk',
        info: [[api.t('new.flowdesk'), pathText(l)]], data: l });
    }).catch(api.fail);
  }
  function linkProject(api) {
    var old = api.projectData();
    return pickRow(api, old ? old.rowId : null).then(function (row) {
      if (!row) return false;
      var l = linkOf(row);
      if (old && old.rowId === row.id) { l.linkedAt = old.linkedAt; l.lastExport = old.lastExport; }
      return api.saveProjectData(l).then(function () { return true; });
    });
  }

  // ============================================================ the daily file
  function today() {
    var d = new Date();
    function z(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + '-' + z(d.getMonth() + 1) + '-' + z(d.getDate());
  }
  // What this project hands to FlowDesk: running totals as of now, for the language row it is linked to.
  // Only base values — FlowDesk works out the totals (累計NG数 = S+A+B+Q+V+意見) itself.
  function buildDaily(api, l) {
    var t = api.t, s = api.stats(), model = api.model(), sevIx = {}, catIx = {}, counts = {}, groups = [], warnings = [], k;
    model.severities.forEach(function (x) { sevIx[x.id] = x; });
    model.categories.forEach(function (x) { catIx[x.id] = x; });
    var sevOk = Object.keys(SEV_KEY).every(function (id) { return sevIx[id]; });
    var causeOk = Object.keys(CAUSE_KEY).some(function (id) { return catIx[id]; });
    var bug = {}, sub = {}, fix = {}, cause = {}, hpCause = {}, otherSev = 0, otherCat = 0;
    for (k in SEV_KEY) { bug[SEV_KEY[k]] = 0; sub[SEV_KEY[k]] = 0; fix[SEV_KEY[k]] = 0; }
    for (k in CAUSE_KEY) { cause[CAUSE_KEY[k]] = 0; hpCause[CAUSE_KEY[k]] = 0; }
    api.issues().forEach(function (is) {          // resolved errors are counted too: the numbers are cumulative
      var sk = SEV_KEY[is.sev], ck = CAUSE_KEY[is.cat];
      if (!sk) { otherSev++; return; }
      bug[sk]++;
      if (is.hp >= 1) sub[sk]++;
      if (is.hp === 2) fix[sk]++;
      if (sk === 'Opinion') return;        // the causes describe BUGs, not opinions
      if (!ck) { otherCat++; return; }
      cause[ck]++;
      if (is.hp >= 1) hpCause[ck]++;
    });
    function group(titleKey, items) { groups.push({ title: t(titleKey), items: items }); items.forEach(function (it) { counts[it[0]] = it[2]; }); }
    var sevs = ['S', 'A', 'B', 'Q', 'V'];
    if (sevOk) {
      group('fd.g.bug', sevs.map(function (x) { return ['bug' + x, 'BUG ' + x, bug[x]]; }).concat([['opinionCount', t('fd.opinion'), bug.Opinion]]));
    } else warnings.push(t('fd.warnSev'));
    if (sevOk && otherSev) warnings.push(t('fd.warnOtherSev', { n: otherSev }));
    var causeNames = {}, fdModel = api.builtinModel('flowdesk');
    (fdModel ? fdModel.categories : []).forEach(function (c) { causeNames[CAUSE_KEY[c.id]] = api.L(c.name); });
    if (sevOk && causeOk) {
      group('fd.g.cause', Object.keys(cause).map(function (x) { return ['bug' + x, causeNames[x], cause[x]]; }));
      if (otherCat) warnings.push(t('fd.warnCat', { n: otherCat }));
    }
    if (sevOk) {
      var hpItems = function (pre, src) {
        return sevs.map(function (x) { return [pre + x, x, src[x]]; }).concat([[pre + 'Opinion', api.L(sevIx.opinion.name), src.Opinion]]);
      };
      group('fd.g.hpSubmit', hpItems('hpSubmit', sub));
      group('fd.g.hpFix', hpItems('hpFix', fix));
      if (causeOk) group('fd.g.hpCause', Object.keys(hpCause).map(function (x) { return ['hp' + x, causeNames[x], hpCause[x]]; }));
    }
    group('fd.g.check', [['checkOk', t('fd.checkOk'), s.ok], ['checkReview', t('status.4'), s.ask],
      ['checkPending', t('status.0'), s.segs - s.done], ['checkExcluded', t('status.5'), s.excluded]]);
    group('fd.g.volume', [['volume', t('fd.volume'), s.segs]]);
    var date = today(), progress = s.segs ? Math.floor(s.done / s.segs * 100) : 0;
    return {
      date: date, progress: progress, groups: groups, warnings: warnings,
      fileName: 'gengoqa_' + date + '_' + String(l.rowId).replace(/[^A-Za-z0-9-]/g, '') + '.json',
      data: { formatVersion: 2, date: date, rows: [{ id: l.rowId, name: pathText(l), progress: progress, counts: counts }] }
    };
  }
  // Into the folder structure.json names, when the data folder is connected; otherwise as a download.
  // Edge writes to a temporary file (*.crswap) and swaps it in on close, so FlowDesk, which reads *.json only,
  // never sees a half-written file.
  function writeDaily(api, d) {
    var text = JSON.stringify(d.data, null, 2), parts = dailyFolder().split(/[\\/]+/).filter(Boolean), n = parts.length;
    function download() { api.download(d.fileName, [text], 'application/json'); return 'downloaded'; }
    if (S.mode !== 'dir' || !S.handle || n < 2) return Promise.resolve(download());
    return api.ensurePermission(S.handle, 'readwrite')
      .then(function () { return S.handle.getDirectoryHandle(parts[n - 2]); })      // existing folders only: never created here
      .then(function (h) { return h.getDirectoryHandle(parts[n - 1]); })
      .then(function (h) { return h.getFileHandle(d.fileName, { create: true }); })
      .then(function (fh) { return fh.createWritable(); })
      .then(function (w) { return w.write(text).then(function () { return w.close(); }); })
      .then(function () { return 'written'; }, function (e) { console.warn(e); api.toast(api.t('fd.errFolder'), 'err'); return download(); });
  }
  function exportDialog(api) {
    return init(api).then(function () {
      return api.projectData() ? true : linkProject(api);
    }).then(function (ok) {
      if (!ok) return;
      return (S.structure ? quietRefresh(api) : Promise.resolve()).then(function () {
        var t = api.t, esc = api.esc, l = api.projectData(), d = buildDaily(api, l), warn = d.warnings.slice(), row = S.structure ? findRow(l.rowId) : null;
        if (S.structure) {
          if (S.structure.workspaceId && l.workspaceId && S.structure.workspaceId !== l.workspaceId) warn.push(t('fd.warnWorkspace'));
          else if (!row) warn.push(t('fd.warnGone'));
          else {
            if (row.archived) warn.push(t('fd.warnArchived'));
            l.title = row.title; l.version = row.version; l.task = row.task; l.language = row.language;      // follow renames in FlowDesk
            d.data.rows[0].name = pathText(l);
          }
        }
        var toFolder = S.mode === 'dir' && dailyFolder();
        var h = '<div class="dlg-head">' + t('fd.exportTitle') + '</div><div class="dlg-body fd-pick"><p class="fd-path">' + esc(pathText(l)) + '</p><p>' +
          t('fd.exportLead', { date: d.date }) + '</p>' + warn.map(function (w) { return '<div class="fd-warn">' + esc(w) + '</div>'; }).join('') +
          '<table class="tbl fd-vals"><thead><tr><th>' + t('fd.item') + '</th><th class="num">' + t('fd.value') + '</th><th>JSON</th></tr></thead><tbody>' +
          '<tr><td>' + t('fd.progress') + '</td><td class="num"><b>' + d.progress + '</b></td><td class="mono muted">progress</td></tr>';
        d.groups.forEach(function (g) {
          h += '<tr class="grp"><td colspan="3">' + esc(g.title) + '</td></tr>';
          g.items.forEach(function (it) { h += '<tr><td>' + esc(it[1]) + '</td><td class="num"><b>' + api.fmt(it[2]) + '</b></td><td class="mono muted">' + it[0] + '</td></tr>'; });
        });
        h += '</tbody></table><div class="sd-label">' + t('fd.dest') + '</div>' + (toFolder ? '' : '<p class="hint">' + t('fd.destDownload') + '</p>') +
          '<div class="fd-dest">' + esc((dailyFolder() || '…\\_Import\\日報') + '\\' + d.fileName) + '</div></div><div class="dlg-foot"><button class="btn ghost" data-close>' +
          t('common.cancel') + '</button><button class="btn primary" data-go>' + t('fd.doExport') + '</button></div>';
        return api.dialog(h, function (dl, close) { q('[data-go]', dl).onclick = function () { close(true); }; }).then(function (go) {
          if (!go) return;
          return writeDaily(api, d).then(function (how) {
            l.lastExport = { at: new Date().toISOString(), date: d.date, file: d.fileName, how: how };
            return api.saveProjectData(l).then(function () {
              api.toast(t(how === 'written' ? 'fd.exported' : 'fd.downloaded', { file: d.fileName }));
              api.refresh();
            });
          });
        });
      });
    }).catch(api.fail);
  }

  // ============================================================ the project's settings tab
  function renderSettings(el, api) {
    init(api).then(function () {
      var t = api.t, esc = api.esc, kv = api.kv, l = api.projectData(), h = '<div class="card"><div class="card-title">' + t('fd.linked') + '</div>';
      if (!l) h += '<p>' + t('fd.notLinked') + '</p><div class="row"><button class="btn primary" data-do="link">' + t('fd.link') + '</button></div>';
      else {
        h += '<dl class="kv">' + kv('FlowDesk', '<span class="fd-path">' + esc(pathText(l)) + '</span>') + kv(t('fd.rowId'), '<span class="mono">' + esc(l.rowId) + '</span>') +
          kv(t('fd.linkedAt'), esc(api.fmtDate(l.linkedAt))) +
          kv(t('fd.lastExport'), l.lastExport ? esc(api.fmtDate(l.lastExport.at)) + ' · <span class="mono">' + esc(l.lastExport.file) + '</span>' : '<span class="muted">' + t('fd.never') + '</span>') +
          '</dl><div class="row"><button class="btn primary" data-do="export">' + t('rb.fdExport') + '</button><button class="btn" data-do="link">' + t('fd.change') +
          '</button><span class="grow"></span><button class="btn ghost" data-do="unlink">' + t('fd.unlink') + '</button></div>';
      }
      h += '</div><div class="card"><div class="card-title">' + t('fd.connTitle') + '</div><p>' + esc(connSummary(api)) + '</p><div class="row"><button class="btn" data-do="conn">' +
        t('fd.connSettings') + '</button></div></div>';
      el.innerHTML = h;
      el.onclick = function (e) {
        var b = e.target.closest('[data-do]');
        if (!b) return;
        var act = b.dataset.do;
        if (act === 'link') linkProject(api).then(function (ok) { if (ok) api.refresh(); }).catch(api.fail);
        else if (act === 'conn') connectDialog(api).then(function () { api.refresh(); }).catch(api.fail);
        else if (act === 'export') exportDialog(api);
        else if (act === 'unlink') api.saveProjectData(null).then(function () { api.refresh(); }).catch(api.fail);
      };
    });
  }

  GQ.plugin.register({
    id: 'flowdesk',
    apiVersion: 1,
    version: '1.0.0',
    name: N('fd.title'),
    description: { ja: 'FlowDesk のデータフォルダーと連携し、言語行への紐付けと日報ファイルの出力を行います。', en: 'Links projects to FlowDesk language rows and writes the daily files FlowDesk imports.' },
    i18n: I18N,
    css: [
      '.fd-path { font-weight: 600; overflow-wrap: anywhere; }',
      '.dlg-body.fd-pick { min-width: min(720px, 90vw); }',
      '.dlg-body.fd-pick .inp { width: 100%; }',
      '.fd-list { max-height: 52vh; overflow: auto; border: 1px solid var(--line); border-radius: 6px; margin-top: 10px; }',
      '.fd-group { padding: 6px 12px; font-size: 12px; font-weight: 600; color: var(--muted); background: var(--surface2); border-bottom: 1px solid var(--line); position: sticky; top: 0; }',
      '.fd-row { display: flex; align-items: center; gap: 10px; width: 100%; border: 0; border-bottom: 1px solid var(--line); background: none; color: var(--text); font: inherit; text-align: left; padding: 8px 12px 8px 24px; cursor: pointer; }',
      '.fd-row:hover { background: var(--accent-soft); }',
      '.fd-row.on { background: var(--accent-soft); box-shadow: inset 3px 0 0 var(--accent); }',
      '.fd-row:disabled { opacity: .5; cursor: default; background: none; }',
      '.fd-row b { min-width: 120px; }',
      '.fd-warn { background: var(--warn-soft); color: var(--warn); border-radius: 6px; padding: 7px 10px; margin: 8px 0; }',
      '.fd-dest { font-family: var(--mono); font-size: 12px; overflow-wrap: anywhere; background: var(--surface2); border-radius: 5px; padding: 6px 9px; }',
      '.tbl.fd-vals td, .tbl.fd-vals th { padding: 4px 10px; }',
      '.tbl.fd-vals .grp td { background: var(--surface2); font-size: 12px; font-weight: 600; color: var(--muted); }'
    ].join('\n'),
    ui: {
      homeRibbon: [
        { id: 'fromFlowdesk', name: N('rb.fromFlowdesk'), icon: 'link', onClick: createFromFlowdesk },
        { id: 'connection', name: N('rb.flowdesk'), icon: 'gear', onClick: function (api) { connectDialog(api).catch(api.fail); } }
      ],
      overviewRibbon: [{ id: 'export', name: N('rb.fdExport'), icon: 'upload', onClick: exportDialog }],
      overviewInfo: function (api) { var l = api.projectData(); return l ? [['FlowDesk', pathText(l)]] : []; },
      settingsTab: { name: N('fd.title'), render: renderSettings }
    }
  });
})();
