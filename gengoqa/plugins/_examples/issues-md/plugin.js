/* Example plugin: a button on the project overview that downloads the LQA errors as a Markdown table.
   Shows: ui.overviewRibbon, the read-only api (project, issues, segment, model), api.download, i18n. */
(function () {
  'use strict';
  function cell(s) { return String(s == null ? '' : s).replace(/\|/g, '\\|').replace(/\r?\n/g, ' '); }

  GQ.plugin.register({
    id: 'issues-md',
    apiVersion: 1,
    version: '1.0.0',
    name: { ja: '指摘 Markdown 出力', en: 'Issues as Markdown' },
    description: { ja: 'LQA エラーの一覧を Markdown の表として書き出します (サンプル)。', en: 'Downloads the LQA errors as a Markdown table (example).' },
    i18n: {
      ja: { colSeg: '#', colSev: '重大度', colCat: 'カテゴリ', colSrc: '原文', colTgt: '訳文', colComment: 'コメント', none: 'LQA エラーはありません。' },
      en: { colSeg: '#', colSev: 'Severity', colCat: 'Category', colSrc: 'Source', colTgt: 'Target', colComment: 'Comment', none: 'There are no LQA errors.' }
    },
    ui: {
      overviewRibbon: [{
        id: 'download',
        name: { ja: '指摘を Markdown で出力', en: 'Issues as Markdown' },
        icon: 'doc',
        onClick: function (api) {
          var issues = api.issues().filter(function (x) { return !x.resolved; });
          if (!issues.length) { api.toast(api.t('none')); return; }
          var m = api.model(), sev = {}, cat = {};
          m.severities.forEach(function (x) { sev[x.id] = api.L(x.name); });
          m.categories.forEach(function (x) { cat[x.id] = api.L(x.name); });
          var rows = ['| ' + ['colSeg', 'colSev', 'colCat', 'colSrc', 'colTgt', 'colComment'].map(function (k) { return api.t(k); }).join(' | ') + ' |', '|---|---|---|---|---|---|'];
          issues.forEach(function (x) {
            var s = api.segment(x.seg);
            rows.push('| ' + [x.seg + 1, sev[x.sev] || x.sev, cat[x.cat] || x.cat, s.src, s.tgt, x.comment].map(cell).join(' | ') + ' |');
          });
          api.download(api.project().name + '_issues.md', [rows.join('\n') + '\n'], 'text/markdown');
        }
      }]
    }
  });
})();
