# GengoQA 插件规范（apiVersion 1）

这份文档写给 GengoQA 插件的作者。遵守这里的规则写出来的插件，GengoQA 升级后也能继续使用。

- 模板：`plugins/_template/plugin.js`（把所有能用的字段都列出来了，复制后删掉用不到的部分即可）
- 示例：`plugins/_examples/ja-paren/`（QA 检查）、`plugins/_examples/issues-md/`（按钮 + 只读 api + 下载）
- 参考实现：`plugins/flowdesk/`（GengoQA 自带的 FlowDesk 连接，只用了 api）

## 1. 安装与文件

- 每个插件一个文件夹：`plugins/<插件id>/`，入口文件叫 `plugin.js`，可以附带 `README.md`。
- 安装：把文件夹放进 `plugins/`，在 `plugins/plugins.js` 里加一行 `'<插件id>/plugin.js'`，然后刷新页面。如果需要多个 .js 文件，就在清单里按顺序全部列出，`plugin.js` 放在最后。
- 停用：在首页点「プラグイン」，取消勾选后刷新页面。停用状态按电脑保存，不按项目。
- 插件 id 只能用小写字母、数字和 `-`，必须全局唯一，并且和文件夹同名，例如 `ocr-link`。
- 一个插件只调用一次 `GQ.plugin.register({...})`。

GengoQA 是从 `file://` 打开的，并且有 CSP 限制。所以插件只能是放在 `plugins/` 里的普通脚本（classic script）：不能用 ES module（`import`），不能用 CDN，也不能从文件选择框临时加载。

## 2. register 的字段

| 字段 | 必须 | 说明 |
| --- | --- | --- |
| `id` | ✓ | 见上文 |
| `apiVersion` | ✓ | 现在固定为 `1` |
| `name` | ✓ | `{ ja: '…', en: '…' }` |
| `version` | | 插件版本，`x.y.z` |
| `minHost` | | 需要的 GengoQA 最低版本，比 GengoQA 版本（`GQ.version`）新的话插件不会加载 |
| `description` | | `{ ja, en }` |
| `i18n` | | `{ ja: { key: '…' }, en: { … } }`，供 `api.t(key, params)` 使用，`{name}` 会被替换成参数值。插件里找不到的 key 会退回到 GengoQA 自己的词条（例如 `common.cancel`、`status.1`） |
| `css` | | 样式字符串，在页面上注入一次 |
| `checks` | | QA 检查（第 4 节） |
| `workers` | | 后台任务（第 4 节） |
| `ui` | | 界面入口（第 3 节） |
| `hooks` | | 事件（第 3 节） |

所有显示给用户的文字都至少要提供 `ja` 和 `en` 两种语言。

## 3. 界面与事件（在主线程运行）

### ui

| 入口 | 写法 | 显示位置 |
| --- | --- | --- |
| `homeRibbon` | `[{ id, name, icon, onClick(api) }]` | 首页（项目列表）的工具栏 |
| `overviewRibbon` | 同上 | 项目概览页的工具栏 |
| `overviewInfo` | `function (api) { return [[标签, 文本], …]; }` | 概览页「项目」卡片里的信息行 |
| `settingsTab` | `{ name, render(el, api) }` | 项目设置页的一个标签页。每次显示这个标签页时都会调用 `render` |
| `editorPane` | `{ name, render(el, api), onSegment(el, api, index) }` | 编辑器侧栏的一个标签。`render` 只在启动时调用一次，之后每次切换句段都会调用 `onSegment` |

`icon` 可以用的值：`plus open folder restore trash import editor all play report gear home book check save funnel doc upload link html table plug`。

插件的界面只能画在宿主传进来的 `el` 里，或者画在 `api.dialog()` 打开的对话框里。

自己定义的 CSS class 一律用 `pl-<插件id>-` 开头。另外可以直接使用 GengoQA 的通用样式：`card card-title row grow btn btn primary btn ghost btn small inp sel kv tbl hint muted mono empty sd-label`；对话框里用 `dlg-head dlg-body dlg-foot`，给按钮加上 `data-close` 属性，点击就会关闭对话框。颜色请用 CSS 变量（`var(--text)` `var(--muted)` `var(--line)` `var(--surface)` `var(--surface2)` `var(--accent)` `var(--ok)` `var(--ng)` `var(--warn)`），这样深色模式会自动适配。

### hooks

| 事件 | 参数 | 什么时候触发 |
| --- | --- | --- |
| `project:open` | `(api)` | 打开或新建项目之后 |
| `project:close` | `(api)` | 关闭项目之后。定时器、文件监视等要在这里停掉 |
| `qa:done` | `(api, { count, ms })` | 自动 QA 运行完之后 |
| `segment:activate` | `(api, index)` | 编辑器里的当前句段变化时 |
| `review:status` | `(api, index, status)` | 审校者修改单个句段的状态时（批量修改不会触发）。status：0 未確認、1 OK、2 NG、4 要確認、5 対象外 |
| `issue:change` | `(api, index)` | 某个句段的 LQA 错误被新增、修改、删除或解决时 |

## 4. QA 检查与后台任务（在 Worker 里运行）

```js
checks: [{
  id: 'halfParen',                         // 警告类型为 'p:<插件id>.halfParen'
  name: { ja: '…', en: '…' },
  defaultOn: true,                         // 每个项目可以在 QA 页单独开关
  when: { src: '^en', tgt: '^ja' },        // 可选：语言代码（正则），不符合时这个检查会被灰掉
  categories: [['style', 'style-org'], ['typo']],   // 可选：把警告登记为 LQA 错误时，候选的类别
  setup: function (opts) { return ctx; },  // 每次 QA 运行时调用一次。opts = { srcLang, tgtLang, glossary, tagPattern }
  run: function (src, tgt, ctx, seg) { … } // 每个句段调用一次。seg = { index, key, note }
}]
```

- `run` 返回 `null` 或 `''` 表示没有问题；返回字符串表示一条警告；返回字符串数组表示多条警告。
- 警告文本就是“忽略”时记住的内容，所以要写成稳定的数据，比如出问题的字符，不要放时间之类每次都会变的东西。
- `tagPattern` 是项目标签正则的源码，用 `new RegExp(opts.tagPattern, 'g')` 就能去掉标签。
- 原文和译文都为空的句段不会调用 `run`。

```js
workers: {
  index: function (data, S, progress) { return result; }   // 主线程用 api.work('index', data, onProgress) 调用
}
```

**自给自足规则**：`checks` 里的 `setup`/`run` 和 `workers` 里的函数，是作为源码复制进 Worker 的。它们看不到函数外面的任何东西，插件文件顶层的变量、辅助函数、`GQ`、`api`、`window`、`document` 都用不了。需要的正则、词表、辅助函数，请放在 `setup` 里创建，作为 ctx 的属性返回。违反这条规则的检查，第一次运行时就会报错并被停用，错误会显示在插件列表里。

## 5. api（只读视图 + 少量操作）

宿主把 `api` 传给 `onClick`、`render`、`onSegment` 和 `hooks`。插件只能通过它访问 GengoQA。

| 方法 | 说明 |
| --- | --- |
| `api.t(key, params)` `api.lang()` `api.L(v)` `api.esc(s)` `api.fmt(n)` `api.fmtDate(iso)` | 文字和格式化工具。`L` 从 `{ja, en}` 里取当前界面语言的值 |
| `api.project()` | `{ id, name, srcLang, tgtLang, created, segments, files: [{id, name, count}] }`；没有打开项目时返回 `null` |
| `api.count()` | 句段数 |
| `api.segment(i)` | `{ index, src, tgt, key, note, status, file, comment, issues: [...], qa: [{type, msg, ignored}] }` |
| `api.issues()` | 全部 LQA 错误：`[{ seg, id, sev, cat, sub, comment, side, quote, resolved, hp, at }]` |
| `api.qa()` | 上一次自动 QA 的结果：`{ ranAt, ms, warnings: [{seg, type, msg, ignored}] }`，没跑过时返回 `null` |
| `api.stats()` | 进度和统计（项目概览页显示的数字） |
| `api.model()` `api.builtinModel(id)` | 项目的 LQA 模型（严重度、类别）、内置模型 |
| `api.current()` `api.jumpTo(i, toMyPane)` | 编辑器的当前句段（没有时返回 -1）；跳转到某个句段，第二个参数为 true 时同时打开本插件的侧栏标签 |
| `api.addIssue(i, { category, sub, severity, comment, side, quote })` | 登记一条 LQA 错误，走的是和手动登记相同的路径。**这是插件唯一能改变审校结果的方法。没有修改译文的方法** |
| `api.projectData()` `api.saveProjectData(v)` | 插件在当前项目里的数据（JSON，最大 64 KB），保存在 `project.json` 的 `plugins.<id>` 里 |
| `api.settings.get(k)` `api.settings.set(k, v)` | 这台电脑上插件自己的设置（IndexedDB），可以保存文件夹句柄 |
| `api.canUseFolders()` `api.pickFolder(mode)` `api.ensurePermission(handle, mode)` | 文件夹访问（File System Access API）。mode 为 `'read'` 或 `'readwrite'` |
| `api.pickFiles(accept, multiple)` `api.download(name, parts, mime)` | 选择文件、下载文件 |
| `api.dialog(html, setup)` `api.confirm(msg, okLabel)` | 模态对话框。`setup(dialogEl, close)`，返回的 Promise 会得到 `close(value)` 传入的值 |
| `api.toast(msg, 'err'?)` `api.fail(error)` `api.busy(msg)` `api.idle()` | 提示、显示错误、忙碌遮罩 |
| `api.refresh()` | 重新绘制当前画面（比如插件数据变了之后） |
| `api.newProject({ name, srcLang, tgtLang, modelId, info: [[标签, 文本]], data })` | 打开新建项目对话框。`data` 会成为新项目的 `projectData()` |
| `api.work(name, data, onProgress)` | 运行本插件的后台任务（Promise） |
| `api.kv(label, html)` | 生成一行 `<dl class="kv">` 用的 HTML |

`GQ.P`、`GQ.proj`、`GQ.ui`、`GQ.store`、`GQ.app`、`GQ.wk`，以及 GengoQA 自己的 DOM 元素，都属于内部实现，随时可能改变，插件不能使用。插件唯一能直接用的全局对象是 `GQ.plugin.register`。

## 6. 硬性规则（违反就不收录）

1. **不修改译文。** GengoQA 是只审不改的工具。插件只能用 `api.addIssue` 登记问题。
2. **不联网。** `index.html` 的 CSP 禁止一切网络请求（`connect-src 'none'`）。将来真的需要联网时，会另外规定申请方式，在那之前不要尝试。
3. 不用 `eval`、`new Function`、ES module、CDN。第三方库只能作为普通 .js 文件放在插件文件夹里，并在插件的 README 里写明许可证。
4. `checks` 和 `workers` 里的函数必须自给自足（第 4 节）。
5. 性能：对 20 万句跑一次 QA，一个插件增加的时间不超过 2 秒；在主线程上，单次处理不超过 50 毫秒，更重的计算请放进 `workers`。插件列表里能看到每个检查实际花了多少时间。
6. 数据只存到 `api.projectData` 和 `api.settings` 里。不要自己写 localStorage 或 IndexedDB。
7. 所有显示给用户的文字都至少提供 `ja` 和 `en`。
8. 异步代码要自己 catch 错误，然后用 `api.toast` 或 `api.fail` 告诉用户，不能让未处理的异常冒出去。宿主会兜底记录，但兜底不能代替插件自己的错误处理。

一个检查最多记录 50,000 条警告，超过后会停止，插件列表里会提示“已达到上限”。

## 7. 版本

- `apiVersion` 现在是 `1`。宿主只增加新功能时不改版本号；删除或改变已有行为时会升到 `2`，并且至少在一个 GengoQA 版本内同时支持 `1`。
- 插件自己的 `version` 用 `x.y.z` 格式，会显示在插件列表里。

## 8. 交付前的检查

- [ ] `node dev/check.js` 通过。它会检查 `plugins/` 下的每个文件能否解析、i18n 的 ja/en 是否齐全、有没有用到内部对象或被禁止的写法，并用示例文本在一个隔离环境里试跑每个 `checks` 函数。
- [ ] 在开发服务器下和直接用 Edge 以 `file://` 打开时各试一次，插件列表里显示「読み込み済み」，并且没有错误。
- [ ] 在浅色和深色、日语和英语界面下都看过一遍。
- [ ] 交付一个 zip 文件，里面只放插件文件夹。
