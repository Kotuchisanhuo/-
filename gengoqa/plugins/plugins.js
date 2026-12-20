/* GengoQA: the plugins to load, in this order. Paths are relative to this folder (plugins\).
   To add a plugin: put its folder here, add its plugin.js below, reload the page.
   To switch a plugin off without removing it: ホーム > プラグイン.
   How to write a plugin: plugins\README.md */
GQ.plugin.load([
  'flowdesk/plugin.js'

  // examples (see plugins\_examples\); remove the // to try one:
  // , '_examples/ja-paren/plugin.js'
  // , '_examples/issues-md/plugin.js'
]);
