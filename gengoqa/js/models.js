/* Built-in LQA models. A project stores its own editable copy of the chosen model.
   All of them use the house severity scale (S / A / B / Q / V / 意見) except SAE J2450, whose two levels and
   per-category weights are defined by that standard.
   weight = penalty points per error; a category may override weights per severity (SAE J2450). */
(function (GQ) {
  'use strict';
  function N(ja, en) { return { ja: ja, en: en }; }
  function subs(list) { return list.map(function (x) { return { id: x[0], name: N(x[1], x[2]) }; }); }

  // House severity scale, in the order it is shown. The penalty points are defaults: each project keeps its own
  // copy of the model and can change them under 設定 → LQA 設定.
  var SEV = [
    { id: 's', name: 'S', weight: 10, color: '#d92d20' },
    { id: 'a', name: 'A', weight: 5, color: '#e8590c' },
    { id: 'b', name: 'B', weight: 1, color: '#d99a00' },
    { id: 'q', name: 'Q', weight: 0, color: '#2563eb' },
    { id: 'v', name: 'V', weight: 0, color: '#7c3aed' },
    { id: 'opinion', name: N('意見', 'Opinion'), weight: 0, color: '#8a94a6' }
  ];
  function sev() {
    return SEV.map(function (s) { return { id: s.id, name: s.name, weight: s.weight, color: s.color }; });
  }

  GQ.models = [
    {
      // Category ids are the names FlowDesk uses for its "BUG の原因" counts (bug<Id> / hp<Id>), so the
      // numbers of a project that uses this model can be handed to FlowDesk as they are (js/flowdesk.js).
      id: 'flowdesk', name: N('FlowDesk 連携', 'FlowDesk'), passScore: 95,
      severities: sev(),
      categories: [
        { id: 'mistranslation', name: N('誤訳', 'Mistranslation'), subs: [] },
        { id: 'typo', name: N('誤字脱字', 'Typo / omission'), subs: [] },
        { id: 'inconsistency', name: N('不統一', 'Inconsistency'), subs: [] },
        { id: 'specQuestion', name: N('仕様確認', 'Spec question'), subs: [] },
        { id: 'creationStandard', name: N('作成基準', 'Creation standard'), subs: [] }
      ]
    },
    {
      id: 'mqm-core', name: N('MQM Core', 'MQM Core'), passScore: 95,
      severities: sev(),
      categories: [
        { id: 'terminology', name: N('用語', 'Terminology'), subs: subs([
          ['term-tb', '用語集との不一致', 'Inconsistent with terminology resource'],
          ['term-incons', '用語の不統一', 'Inconsistent use of terminology'],
          ['term-wrong', '不適切な用語', 'Wrong term']]) },
        { id: 'accuracy', name: N('正確性', 'Accuracy'), subs: subs([
          ['mistranslation', '誤訳', 'Mistranslation'],
          ['overtranslation', '過剰訳', 'Overtranslation'],
          ['undertranslation', '訳不足', 'Undertranslation'],
          ['addition', '付け足し', 'Addition'],
          ['omission', '訳抜け', 'Omission'],
          ['dnt', '翻訳不要箇所の翻訳', 'Do not translate'],
          ['untranslated', '未翻訳', 'Untranslated']]) },
        { id: 'linguistic', name: N('言語規範', 'Linguistic conventions'), subs: subs([
          ['grammar', '文法', 'Grammar'],
          ['punctuation', '句読点', 'Punctuation'],
          ['spelling', 'スペル・誤字脱字', 'Spelling'],
          ['unintelligible', '意味不明', 'Unintelligible'],
          ['encoding', '文字化け', 'Character encoding']]) },
        { id: 'style', name: N('スタイル', 'Style'), subs: subs([
          ['style-org', '組織のスタイルガイド違反', 'Organizational style'],
          ['style-3rd', '外部スタイルガイド違反', 'Third-party style'],
          ['register', '文体・敬体の不適切', 'Register'],
          ['awkward', 'ぎこちない表現', 'Awkward style'],
          ['unidiomatic', '不自然な表現', 'Unidiomatic style'],
          ['style-incons', 'スタイルの不統一', 'Inconsistent style']]) },
        { id: 'locale', name: N('ロケール規約', 'Locale conventions'), subs: subs([
          ['number', '数値の形式', 'Number format'],
          ['currency', '通貨の形式', 'Currency format'],
          ['measurement', '単位の形式', 'Measurement format'],
          ['datetime', '日付・時刻の形式', 'Date/time format'],
          ['address', '住所・電話番号の形式', 'Address/telephone format'],
          ['shortcut', 'ショートカットキー', 'Shortcut key']]) },
        { id: 'audience', name: N('対象読者への適切性', 'Audience appropriateness'), subs: subs([
          ['culture', '文化固有の表現', 'Culture-specific reference'],
          ['offensive', '不快な表現', 'Offensive']]) },
        { id: 'design', name: N('デザインとマークアップ', 'Design and markup'), subs: subs([
          ['layout', 'レイアウト', 'Layout'],
          ['markup', 'タグ・マークアップ', 'Markup tag'],
          ['truncation', '文字切れ・文字数超過', 'Truncation/text expansion'],
          ['missing-text', 'テキストの欠落', 'Missing text'],
          ['link', 'リンク・相互参照', 'Link/cross-reference']]) },
        { id: 'other', name: N('その他', 'Other'), subs: [] }
      ]
    },
    {
      id: 'simple', name: N('シンプル (汎用)', 'Simple (general)'), passScore: 95,
      severities: sev(),
      categories: [
        { id: 'mistranslation', name: N('誤訳', 'Mistranslation'), subs: [] },
        { id: 'omission', name: N('訳抜け・付け足し', 'Omission / addition'), subs: [] },
        { id: 'terminology', name: N('用語', 'Terminology'), subs: [] },
        { id: 'grammar', name: N('文法・誤字脱字', 'Grammar / spelling'), subs: [] },
        { id: 'notation', name: N('表記・句読点', 'Notation / punctuation'), subs: [] },
        { id: 'style', name: N('スタイル', 'Style'), subs: [] },
        { id: 'consistency', name: N('不統一', 'Inconsistency'), subs: [] },
        { id: 'tags', name: N('タグ・書式', 'Tags / formatting'), subs: [] },
        { id: 'other', name: N('その他', 'Other'), subs: [] }
      ]
    },
    {
      id: 'lisa', name: N('LISA QA Model', 'LISA QA Model'), passScore: 95,
      severities: sev(),
      categories: [
        { id: 'mistranslation', name: N('誤訳', 'Mistranslation'), subs: [] },
        { id: 'accuracy', name: N('正確性', 'Accuracy'), subs: subs([
          ['omission', '訳抜け', 'Omission'], ['addition', '付け足し', 'Addition'], ['xref', '相互参照', 'Cross-references']]) },
        { id: 'terminology', name: N('用語', 'Terminology'), subs: subs([
          ['glossary', '用語集の不順守', 'Glossary adherence'], ['context', '文脈に不適切', 'Context']]) },
        { id: 'language', name: N('言語', 'Language'), subs: subs([
          ['grammar', '文法', 'Grammar'], ['semantics', '意味', 'Semantics'],
          ['punctuation', '句読点', 'Punctuation'], ['spelling', 'スペル', 'Spelling']]) },
        { id: 'style', name: N('スタイル', 'Style'), subs: subs([
          ['general', '一般的なスタイル', 'General style'], ['register', '文体・トーン', 'Register/tone']]) },
        { id: 'country', name: N('国・地域', 'Country'), subs: subs([
          ['standards', '国の規格', 'Country standards'], ['local', 'ローカルへの適合', 'Local suitability']]) },
        { id: 'consistency', name: N('一貫性', 'Consistency'), subs: [] },
        { id: 'formatting', name: N('書式', 'Formatting'), subs: [] }
      ]
    },
    {
      id: 'taus-dqf', name: N('TAUS DQF', 'TAUS DQF'), passScore: 95,
      severities: sev(),
      categories: [
        { id: 'accuracy', name: N('正確性', 'Accuracy'), subs: subs([
          ['addition', '付け足し', 'Addition'], ['omission', '訳抜け', 'Omission'],
          ['mistranslation', '誤訳', 'Mistranslation'], ['over', '過剰訳', 'Over-translation'],
          ['under', '訳不足', 'Under-translation'], ['untranslated', '未翻訳', 'Untranslated'],
          ['tm', '不適切なTM一致', 'Improper exact TM match']]) },
        { id: 'fluency', name: N('流暢さ', 'Fluency'), subs: subs([
          ['punctuation', '句読点', 'Punctuation'], ['spelling', 'スペル', 'Spelling'],
          ['grammar', '文法', 'Grammar'], ['register', '文法的レジスター', 'Grammatical register'],
          ['inconsistency', '不統一', 'Inconsistency'], ['link', 'リンク・相互参照', 'Link/cross-reference'],
          ['encoding', '文字化け', 'Character encoding']]) },
        { id: 'terminology', name: N('用語', 'Terminology'), subs: subs([
          ['termbase', '用語集との不一致', 'Inconsistent with termbase'], ['incons', '用語の不統一', 'Inconsistent use of terminology']]) },
        { id: 'style', name: N('スタイル', 'Style'), subs: subs([
          ['awkward', 'ぎこちない', 'Awkward'], ['company', '社内スタイル', 'Company style'],
          ['incons', 'スタイルの不統一', 'Inconsistent style'], ['third', '外部スタイル', 'Third-party style'],
          ['unidiomatic', '不自然', 'Unidiomatic']]) },
        { id: 'design', name: N('デザイン', 'Design'), subs: subs([
          ['length', '長さ', 'Length'], ['formatting', 'ローカル書式', 'Local formatting'],
          ['markup', 'マークアップ', 'Markup'], ['missing', 'テキストの欠落', 'Missing text'],
          ['truncation', '文字切れ', 'Truncation/text expansion']]) },
        { id: 'locale', name: N('ロケール規約', 'Locale convention'), subs: [] },
        { id: 'verity', name: N('内容の妥当性', 'Verity'), subs: [] },
        { id: 'other', name: N('その他', 'Other'), subs: [] }
      ]
    },
    {
      id: 'j2450', name: N('SAE J2450', 'SAE J2450'), passScore: 95,
      severities: [
        { id: 'minor', name: N('軽微', 'Minor'), weight: 1, color: '#d99a00' },
        { id: 'serious', name: N('重大', 'Serious'), weight: 4, color: '#d92d20' }
      ],
      categories: [
        { id: 'wt', name: N('用語の誤り (WT)', 'Wrong term (WT)'), subs: [], weights: { serious: 5, minor: 2 } },
        { id: 'se', name: N('構文の誤り (SE)', 'Syntactic error (SE)'), subs: [], weights: { serious: 4, minor: 2 } },
        { id: 'om', name: N('訳抜け (OM)', 'Omission (OM)'), subs: [], weights: { serious: 4, minor: 2 } },
        { id: 'sa', name: N('語形・一致の誤り (SA)', 'Word structure / agreement (SA)'), subs: [], weights: { serious: 4, minor: 2 } },
        { id: 'sp', name: N('スペルミス (SP)', 'Misspelling (SP)'), subs: [], weights: { serious: 3, minor: 1 } },
        { id: 'pe', name: N('句読点の誤り (PE)', 'Punctuation error (PE)'), subs: [], weights: { serious: 2, minor: 1 } },
        { id: 'me', name: N('その他 (ME)', 'Miscellaneous (ME)'), subs: [], weights: { serious: 3, minor: 1 } }
      ]
    }
  ];

  GQ.modelById = function (id) {
    for (var i = 0; i < GQ.models.length; i++) if (GQ.models[i].id === id) return GQ.models[i];
    return GQ.models[0];
  };
  GQ.cloneModel = function (m) { return JSON.parse(JSON.stringify(m)); };

  // Lookup helpers working on a project's model copy.
  GQ.modelIndex = function (m) {
    var ix = { sev: {}, sevOrder: {}, cat: {}, sub: {} };
    m.severities.forEach(function (s, i) { ix.sev[s.id] = s; ix.sevOrder[s.id] = i; });
    m.categories.forEach(function (c) {
      ix.cat[c.id] = c;
      (c.subs || []).forEach(function (s) { ix.sub[c.id + '/' + s.id] = s; });
    });
    return ix;
  };
  GQ.issueWeight = function (ix, is) {
    var c = ix.cat[is.cat], s = ix.sev[is.sev];
    if (c && c.weights && c.weights[is.sev] != null) return Number(c.weights[is.sev]) || 0;
    return s ? Number(s.weight) || 0 : 0;
  };
})(window.GQ);
