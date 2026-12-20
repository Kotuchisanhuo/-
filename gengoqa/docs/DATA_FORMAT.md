# GengoQA 数据格式

一个项目就是一组 JSON 文件。保存位置有两种，内容完全相同：

- **PC 上的文件夹**：文件直接放在用户选择的文件夹里。
- **浏览器内**：存在 IndexedDB 数据库 `gengoqa` 的 `files` 表里，键为 `<项目ID>/<文件名>`。

所有文件都是 UTF-8 编码的 JSON。格式版本号字段为 `v`，当前为 `1`。

| 文件 | 内容 | 何时写入 |
|---|---|---|
| `project.json` | 项目设置、文档列表、LQA 模型、QA 设置、术语库 | 设置变更、导入、再导入时 |
| `seg_<文档ID>.json` | 一个文档的全部段落（原文、译文等） | 导入或再导入时写一次，之后不再改动 |
| `review.json` | 评审人产生的全部数据：状态、LQA 错误、评论 | 每次修改后自动保存 |
| `qa.json` | 最近一次自动 QA 检查的结果（缓存，可删除） | 执行 QA 检查后 |

把"大而不变"的段落数据和"小而常变"的评审数据分开，是为了让 20 万行的项目也能在每次修改后即时保存。

## project.json

```jsonc
{
  "v": 1,
  "id": "项目ID",
  "name": "项目名",
  "srcLang": "en",
  "tgtLang": "ja",
  "created": "2026-11-15T10:00:00.000Z",
  "scoreBasis": "reviewed",        // 计分分母："reviewed" = 已评审的词数，"all" = 全部词数
  "files": [                        // 文档列表，顺序即显示顺序
    {
      "id": "文档ID",               // 对应 seg_<id>.json；再导入后会换成新 ID
      "name": "manual.xlf",
      "format": "xlf",              // 导入时的扩展名
      "count": 1234,                // 段落数
      "words": 5678,                // 原文词数
      "importedAt": "…",
      "version": 2                  // 再导入次数 + 1；首次导入时没有此字段，视为 1
    }
  ],
  "model": { … },                   // LQA 模型，见下
  "qa": { "empty": true, "tags": true, … },   // 各项 QA 检查的开关；另有 "inconsTags": true = 只差 tag 的译文也算不统一（省略时不算）
  "glossary": [                    // 用語ベース
    { "s": "原文术语", "t": "译文术语", "n": "备注", "f": 0 }   // f: 1 = 禁用词（原文出现该术语时，译文不得使用这个译法）；n、f 可省略
  ],
  "tagPatterns": [                 // 项目自定义的 tag；省略或空数组时只用内置的 tag
    { "o": "\\[color=(\\w+)\\]", "c": "\\[/color\\]", "e": "color" }
    // o = 开始 tag（或单独 tag）的正则，c = 结束 tag 的正则（没有则为 ""），
    // e = 效果："" 无 / b 粗体 / i 斜体 / u 下划线 / s 删除线 / color 颜色（取 o 的第一个括号）/ br 换行。
    // 旧数据里是纯字符串（正则），等同于 { "o": 该字符串, "c": "", "e": "" }
  ],
  "termOpts": { "suffix": true },   // 术语匹配选项：suffix = 允许词尾变化（file 可命中 files）；省略时视为 true
  "views": [                       // エディターのタブ（ビュー）：保存したフィルター。数据本身不复制；旧项目没有此字段，视为 []
    { "id": "…", "name": "Battle", "f": { "xcol": "x:Scope", "xmode": "eq", "xval": "Battle", "sort": "key" },
      "cols": { "x:Scope": 1 } }      // f 只保存与默认值不同的项：src tgt regex cs status issue file qaType xcol xmode xval sort
    // xcol: "key"（ID）、"x:<列名>"、"c:<列ID>"；xmode: "" 包含（xval 为空 = 有值）/ "eq" 一致 / "pre" 前方一致 / "empty" 无值
    // file: 文档在 files 里的序号（字符串）；sort: "" 段落号顺序 / "key" ID 顺序（自然排序）
    // cols: 可省略；在这个タブ里改过「表示する列」时才有，格式同 localStorage 的 gq.cols
  ],
  "customCols": [                  // カスタム列：评审人自己建的列（值在 review.json 的 cx 里）；旧项目没有此字段，视为 []
    { "id": "列ID", "name": "修正要否", "type": "select", "opts": ["要修正", "OK"] }
    // type: "text" 文本 / "select" 选项（opts 为选项列表，只有 select 才有）/ "check" 勾选（值为 1）
  ],
  "plugins": {                      // 各插件在本项目里的数据（api.projectData），键为插件 id，每个最大 64 KB
    "flowdesk": {                   // FlowDesk 插件：关联的 FlowDesk 言語行；未关联时没有这个键
      "workspaceId": "…", "rowId": "言語行的 ID",
      "titleId": "…", "versionId": "…", "taskId": "…",
      "title": "タイトルA", "version": "v1.0", "task": "LQA", "language": "日本語",   // 名称只用于显示，以 ID 为准
      "linkedAt": "…",
      "lastExport": { "at": "…", "date": "2026-12-10", "file": "gengoqa_….json", "how": "written" }   // how: written = 直接写入，downloaded = 下载
    }
  }
  // 旧版本把 FlowDesk 的关联存在顶层的 "flowdesk" 里；打开项目时会自动移到 plugins.flowdesk，并删除旧键。
}
```

### LQA 模型（`model`）

每个项目保存一份自己的模型副本，可在「設定 → LQA 設定」里修改。

```jsonc
{
  "id": "mqm-core",
  "name": { "ja": "MQM Core", "en": "MQM Core" },   // 名称可以是字符串，也可以是按语言区分的对象
  "passScore": 95,                                   // 合格线（%）
  "severities": [
    { "id": "s", "name": "S", "weight": 10, "color": "#d92d20" }      // 内置模型的重大度为 S / A / B / Q / V / 意見
  ],
  "categories": [
    {
      "id": "accuracy",
      "name": { "ja": "正確性", "en": "Accuracy" },
      "subs": [ { "id": "mistranslation", "name": { … } } ],
      "weights": { "serious": 5, "minor": 2 }        // 可选：该分类专用的扣分（SAE J2450 用）
    }
  ]
}
```

**分数的算法**：扣分合计 = 所有未解决错误的 `weight` 之和；分数 = `max(0, 100 − 扣分合计 ÷ 词数 × 100)`。

## seg_<文档ID>.json

按列存放，各数组长度相同，下标即段落在该文档内的序号（从 0 开始）。

```jsonc
{
  "v": 1,
  "src":   ["原文1", "原文2"],
  "tgt":   ["译文1", "译文2"],        // 文件里原本的译文，永不修改
  "key":   ["STR_1", "STR_2"],        // 段落 ID（XLIFF 的 resname 或 id；没有则为空字符串）
  "note":  ["备注", ""],              // 文件里带的备注
  "words": [3, 5],                    // 每段的原文词数（CJK 每字算 1，其他按单词算）
  "ext": {                            // 可省略。「ファイルの列」：从文件读到的其他信息，列名 -> 每段一个值（没有值为 ""）
    "maxwidth": ["20", ""],           //   XLIFF：trans-unit / unit / segment / target 的属性（id、resname 等标识类除外）
    "context:x-screen": ["Top", ""],  //   XLIFF 1.2 的 <context context-type="…">
    "Owner": ["Tanaka", "Sato"]       //   CSV / TSV / Excel：导入时勾选「他の列も…取り込む」后，未指定用途的列（列名取表头，没有表头时为列字母）
  },                                  //   所有段值都相同的列不保存；最多 30 列，每个值最多 1000 字

  // 以下两项只在再导入后存在，记录"相对上一版本改了什么"
  "upd":  "0130",                     // 每段一个字符：0 未变，1 译文变更，2 原文变更，3 新增
  "prev": {                           // 只包含 upd 为 1 或 2 的段
    "1": ["上一版本的译文", null, "上一版本的原文（仅原文变更时）或 null"]   // 第 2 项已不使用，固定为 null
  }
}
```

**内联标签**：导入时把 XLIFF 的内联元素转换成带编号的文本标记，`<g>`、`<bpt>/<ept>` 成对的变成 `<1>…</1>`，`<ph>`、`<x/>` 这类单个的变成 `<2/>`。同一段的原文和译文里，同一个标签编号相同。Memsource 的 `{1>…<1}` 原样保留。

## review.json

```jsonc
{
  "v": 1,
  "saved": "2026-11-15T10:30:00.000Z",
  "files": {
    "文档ID": {
      "st": "0124…",                  // 每段一个字符：0 未確認，1 OK，2 NG，4 要確認，5 対象外；全部为 0 时是空字符串（3 曾是「保留」，读取时按 4 处理）
      "cm": { "12": "段落评论" },
      "sm": [3, 40, 77],              // 抽样选中的段落序号
      "cx": { "列ID": { "12": "要修正" } }   // 可省略。カスタム列的值：列 ID -> { 段落序号: 值 }；勾选类型的值为 1，未填写的不保存
    }
  },
  "issues": [                         // 全部 LQA 错误
    {
      "id": "错误ID",
      "f": "文档ID", "i": 12,         // 所在文档和段落序号
      "cat": "accuracy", "sub": "mistranslation", "sev": "major",   // 对应模型里的 id；sub 可为空字符串
      "side": "t",                    // 标在译文（t）还是原文（s）上
      "s": 4, "e": 7, "q": "340",     // 划词范围和被标记的文字；未划词时 s、e 为 -1，q 为空字符串
      "c": "评论",
      "at": "2026-11-15T10:20:00.000Z",
      "r": 0,                         // 1 = 解決済み（保留记录但不计分）
      "hp": 0                         // HP 记录：0 无，1 HP提出，2 HP修正（已修正的也算已提出）
    }
  ],
  // 被忽略的 QA 警告由三项共同决定：
  "qaIgnored": ["文档ID:12:numbers\u0001− 30  + 3"],   // 逐条忽略的警告：文档ID:段落序号:检查项 + U+0001 + 说明（旧数据没有说明部分，表示该段该检查项全部忽略）
  "qaRules":   ["inconsTgt", "term\u0001file → ファイル"],  // 批量规则："检查项" = 该种类全部忽略；"检查项 + U+0001 + 说明" = 相同说明的全部忽略
  "qaKeep":    ["文档ID:12:term\u0001file → ファイル"]    // 从批量规则里单独排除的警告（格式同 qaIgnored）
}
```

本工具只校对、不修改译文。早期版本曾在每个文档下保存 `ed`（评审人修正的译文）和 `prev` 的第 2 项，现在读取时一律忽略，也不再写入。

`files` 里如果出现 `project.json` 的文档列表中没有的文档 ID，读取时会被忽略，下次保存时自动清除。再导入正是靠这一点做到中途失败也不丢数据：先写新的 `seg` 文件和 `review.json`，最后才改 `project.json`。

## qa.json

```jsonc
{
  "sig": "文档ID:段落数|…",           // 生成时的文档构成；与当前不一致时整份缓存作废
  "ranAt": "…", "ms": 612,
  "seg":  [0, 0, 15],                 // 全项目范围的段落序号（各文档按列表顺序接续）
  "type": ["tags", "numbers", "empty"],   // 检查项
  "msg":  ["− <1> </1>", "− 30  + 3", ""], // 详细信息；不统一检查为"本段的说法 ↔ 另一种说法"（差异过长时为说法的种数）
  "x":    { "17": [0, 2, 1, 5, 2, 40, 2] }  // 仅不统一检查有：警告序号 → [差异起点, 本段差异长度, 用本说法的段数, 用另一说法的段数,
                                          //   说法种数, 用另一说法的一个段落序号, 另一说法的差异长度]。旧缓存没有此项
}
```

检查项一览：`empty` `same` `tags` `tagOrder` `tagNest` `tagSpace` `numbers` `term` `termForbidden` `inconsTgt` `inconsSrc` `endPunct` `brackets` `leadSpace` `trailSpace` `doubleSpace` `doubleWord` `hankana` `zenalnum`。

## 备份文件（`*.gqa.json`）

「バックアップ」导出的单个文件，把上面的内容合在一起：

```jsonc
{
  "gengoqa": 1,
  "project": { … },                   // project.json 的内容
  "review":  { … },                   // review.json 的内容
  "segs":    { "文档ID": { … } }      // 各 seg 文件的内容
}
```

恢复时会生成新的项目 ID，所以同一份备份可以恢复多次而互不影响。

## 和 FlowDesk 的联动

联动只通过文件进行，规则以 FlowDesk 自带的说明为准（FlowDesk 的 `docs\exchange\`）。

- **读**：`<FlowDesk 数据文件夹>\_Export\structure.json`，取得 タイトル > バージョン > タスク > 言語行 的结构和 ID。
- **写**：`<FlowDesk 数据文件夹>\_Import\日報\gengoqa_<日期>_<言語行ID>.json`，每个项目每天一个文件，同一天再次导出会覆盖。

导出的内容都是截至当时的累计值，只写基础值，合计由 FlowDesk 自己算：

| FlowDesk 的键 | GengoQA 里的来源 |
|---|---|
| `progress` | 不是「未確認」的段数 ÷ 全部段数（向下取整） |
| `bugS` `bugA` `bugB` `bugQ` `bugV` `opinionCount` | 各重大度的错误件数（含「解決済み」的） |
| `bugMistranslation` `bugTypo` `bugInconsistency` `bugSpecQuestion` `bugCreationStandard` | 各分类的错误件数，不含「意見」 |
| `hpSubmit*` / `hpFix*` | 标了 HP提出 / HP修正 的错误，按重大度统计 |
| `hpMistranslation` 等 | 标了 HP提出 的错误，按分类统计，不含「意見」 |
| `checkOk` `checkReview` `checkPending` `checkExcluded` | 状态为 OK / 要確認 / 未確認 / 対象外 的段数（NG 不单独传，FlowDesk 从 BUG 件数算） |
| `volume` | 全部段数 |

只有当项目的重大度是 S / A / B / Q / V / 意見、分类是 FlowDesk 的五种原因时，对应的件数才会导出；否则只导出能对应上的部分，并在导出前提示。

FlowDesk 联动由插件 `plugins/flowdesk/` 实现。连接信息（文件夹句柄和上次读到的 `structure.json`）保存在 IndexedDB 的 `settings` 表里，键为 `pl.flowdesk.conn`，所有项目共用（旧键 `flowdesk` 会在启动时复制过来，不会删除）。

## 插件

- 插件的 QA 检查开关存在 `meta.qa` 里，键为 `p:<插件id>.<检查id>`；它们的警告也写进 `qa.json`，类型同样是 `p:<插件id>.<检查id>`，“忽略”规则照常保存在 `review.json` 里。插件被停用或删除后，这些数据会保留，只是不再运行。
- 插件在项目里的数据：`project.json` 的 `plugins.<插件id>`（见上文）。
- 插件在这台电脑上的设置：IndexedDB `settings` 表，键为 `pl.<插件id>.<键>`。
- 哪些插件被停用：localStorage 的 `gq.plugins.off`（`{ "<插件id>": 1 }`）。

## 这台电脑上的界面设置（localStorage）

只影响显示和操作，不属于项目数据，所有项目共用：

- `gq.keys`：键盘快捷键，`{ "<命令>": ["键", "键"] }`，每个命令最多两个键，键写成 `Ctrl+Alt+Shift+键` 的形式（字母大写、数字按物理键，如 `Ctrl+Enter`、`1`、`F8`、`Alt+ArrowDown`）。命令 id 见 `js/app.js` 的 `KEY_ACTS`；缺少的命令用默认键。
- `gq.cols`：编辑器表格显示哪些列，`{ "<列id>": 1 或 0 }`；列 id：`key`（ID）、`file`（文書）、`is`（指摘）、`hp`（HP）、`len`（文字数）、`words`（ワード数）、`note`（コンテキストノート）、`cm`（コメント），以及 `x:<列名>`（ファイルの列，默认不显示）、`c:<列ID>`（カスタム列，默认显示）。`#`、原文、訳文、ステータス 始终显示。
- `gq.colW`：拖动调整过的列宽，`{ "<列id>": 宽度px, "srcRatio": 原文列占原文+译文宽度的比例×2（0.2–1.8，默认 1）}`；双击表头分隔线即删除对应项。
- 其他：`gq.lang`、`gq.theme`、`gq.sideW`、`gq.qaHl`、`gq.tagView`、`gq.tagFx`。

## 浏览器内保存时的项目列表

IndexedDB 的 `projects` 表保存仪表板上显示的项目列表，每个项目一条：`id`、`name`、`kind`（`dir` 或 `idb`）、`handle`（文件夹句柄，仅 `dir`）、`srcLang`、`tgtLang`、`updated`、`segs`、`issues`、`reviewed`。它只是索引，丢失后可以用「フォルダーから開く」重新找回文件夹里的项目。
