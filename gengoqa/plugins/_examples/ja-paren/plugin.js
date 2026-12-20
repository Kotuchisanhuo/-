/* Example plugin: a QA check. Japanese targets should use full-width brackets（）; this flags half-width ( ) that
   the source does not have. Shows: checks, setup/run, the `when` language filter, categories for "add as LQA error". */
GQ.plugin.register({
  id: 'ja-paren',
  apiVersion: 1,
  version: '1.0.0',
  name: { ja: '半角括弧チェック', en: 'Half-width bracket check' },
  description: { ja: '日本語の訳文で、原文にない半角括弧を検出します (サンプル)。', en: 'Flags half-width brackets in Japanese targets that the source does not have (example).' },
  checks: [{
    id: 'halfParen',
    name: { ja: '半角括弧', en: 'Half-width brackets' },
    defaultOn: true,
    when: { tgt: '^ja' },
    // candidates for the LQA category when the reviewer turns the warning into an error: [category id, subcategory id]
    categories: [['style', 'style-org'], ['notation'], ['typo']],
    // runs once per QA run, inside the worker; whatever it returns is ctx
    setup: function (opts) {
      return { paren: /[()]/g, tag: new RegExp(opts.tagPattern, 'g') };
    },
    // runs once per segment; must not use anything outside itself (it is copied into the worker as text)
    run: function (src, tgt, ctx) {
      var s = src.replace(ctx.tag, ''), t = tgt.replace(ctx.tag, '');
      var ns = (s.match(ctx.paren) || []).length, nt = (t.match(ctx.paren) || []).length;
      return nt > ns ? '( )' : null;
    }
  }]
});
