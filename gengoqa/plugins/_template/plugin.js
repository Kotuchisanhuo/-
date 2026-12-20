/* GengoQA plugin template. Copy this folder to plugins\<your-id>\, rename the id below, delete what you do not need,
   and add '<your-id>/plugin.js' to plugins\plugins.js. The rules are in plugins\README.md.
   Everything here is optional except id, apiVersion, name. */
(function () {
  'use strict';
  // Code at this level runs once when the file loads. It may define helpers for the main-thread parts (ui, hooks),
  // but NOT for checks / workers: those are copied into the worker as text and see nothing outside themselves.

  GQ.plugin.register({
    id: 'my-plugin',                       // lowercase letters, digits and -; same as the folder name
    apiVersion: 1,                         // the plugin API this was written for
    version: '0.1.0',
    minHost: '0.1.0',                      // oldest GengoQA this works with (optional)
    name: { ja: 'マイプラグイン', en: 'My plugin' },
    description: { ja: '…', en: '…' },

    // Words for api.t(key, params). Keys not found here fall back to GengoQA's own (common.cancel, status.1 …).
    i18n: {
      ja: { hello: 'こんにちは、{name}' },
      en: { hello: 'Hello, {name}' }
    },

    // Styles, added to the page once. Prefix every class with pl-<id>- and use GengoQA's colours
    // (var(--text) var(--muted) var(--line) var(--surface) var(--surface2) var(--accent) var(--ok) var(--ng) var(--warn)).
    css: '.pl-my-plugin-box { border: 1px solid var(--line); padding: 6px; }',

    // ---- QA checks: run inside the worker with the built-in checks, once per segment
    checks: [{
      id: 'example',                       // the warning type becomes 'p:my-plugin.example'
      name: { ja: 'サンプルチェック', en: 'Example check' },
      defaultOn: false,                    // switched on/off per project on the QA page
      when: { tgt: '^ja' },                // optional: language codes (regular expressions) the check applies to
      categories: [['typo']],              // optional: LQA [category, subcategory] candidates for "add as error"
      setup: function (opts) {             // once per QA run: opts = { srcLang, tgtLang, glossary, tagPattern }
        return { re: /!!/ };               // returned value = ctx
      },
      run: function (src, tgt, ctx, seg) { // seg = { index, key, note }
        // return null for no warning, a string for one warning (its text is what "ignore" remembers),
        // or an array of strings for several
        return ctx.re.test(tgt) && !ctx.re.test(src) ? '!!' : null;
      }
    }],

    // ---- background tasks: run inside the worker, called with api.work('index', data)
    workers: {
      index: function (data, S, progress) {  // S: GengoQA's worker helpers (S.termIndex, S.TAG_SRC …); progress(0..1)
        return { words: String(data.text || '').split(/\s+/).length };
      }
    },

    // ---- screens
    ui: {
      // buttons: onClick(api)
      homeRibbon: [{ id: 'hello', name: { ja: 'こんにちは', en: 'Hello' }, icon: 'link', onClick: function (api) { api.toast(api.t('hello', { name: 'GengoQA' })); } }],
      overviewRibbon: [],
      // lines in the overview's project card: [[label, text]]
      overviewInfo: function (api) { return []; },
      // a tab in the project's settings page: render(el, api) draws into el every time the tab is shown
      settingsTab: { name: { ja: 'マイプラグイン', en: 'My plugin' }, render: function (el, api) { el.innerHTML = '<div class="card">' + api.esc(api.project().name) + '</div>'; } },
      // a tab in the editor's side panel: render once, onSegment every time the current segment changes
      editorPane: {
        name: { ja: 'マイ', en: 'Mine' },
        render: function (el, api) { el.innerHTML = '<div class="pl-my-plugin-box"></div>'; },
        onSegment: function (el, api, index) {
          var s = index >= 0 ? api.segment(index) : null;
          el.firstChild.textContent = s ? s.tgt : '';
        }
      }
    },

    // ---- events (read only)
    hooks: {
      'project:open': function (api) {},
      'project:close': function (api) {},      // stop timers and watchers here
      'qa:done': function (api, summary) {},   // summary = { count, ms }
      'segment:activate': function (api, index) {},
      'review:status': function (api, index, status) {},   // single changes from the reviewer (not bulk changes)
      'issue:change': function (api, index) {}
    }
  });
})();
