# 01. FlowDesk からデータを読む

FlowDesk は、いまの構成を1つのファイルに書き出します。連携ツールはこのファイルを読むだけで、タイトル・バージョン・タスクを自分の側に作れます。

```text
<データフォルダー>\_Export\structure.json
```

- 形式：JSON、UTF-8
- 連携ツールは**読むだけ**です。書き換えても FlowDesk には反映されません（次に書き出すときに上書きされます）。
- 見本：`templates/structure.sample.json`

## 1. いつ書き出されるか

- FlowDesk を起動したとき
- 行を作成・名前変更・移動・複製・削除・アーカイブしたとき
- 言語候補、利用者、タイトルのフォルダーの設定を変えたとき
- 作業フォルダーを作ったとき

続けて変更があるときは、数秒に1度にまとめて書き出します。FlowDesk は別の名前で書いてから置き換えるので、書きかけのファイルを読むことはありません。

先頭の `generatedAt` が書き出した日時です。連携ツールは、毎回このファイルを読み直してください（前に読んだ内容を使い続けないでください）。

## 2. 全体の形

```json
{
  "formatVersion": 2,
  "generatedAt": "2026-11-20T09:00:00+09:00",
  "workspaceId": "…",
  "titleFolder": "\\\\server\\share\\Titles",
  "importFolders": { "daily": "…\\_Import\\日報" },
  "members": [ … ],
  "titles": [
    { …タイトル…, "versions": [
      { …バージョン…, "tasks": [
        { …タスク…, "languages": [ { …言語行… } ] }
      ] }
    ] }
  ]
}
```

### 先頭の項目

| 項目 | 内容 |
| --- | --- |
| `formatVersion` | この形の版。いまは `2`（2026-11-20：`importFolders` が `daily` だけになりました。`1` のときは `bug`・`overview` もありました） |
| `generatedAt` | 書き出した日時 |
| `workspaceId` | FlowDesk のデータの ID。別のデータと取り違えていないかの確認に使えます |
| `titleFolder` | タイトルのフォルダー（人が作業ファイルを置く場所）の場所 |
| `importFolders.daily` | 毎日のファイルを置くフォルダー（`02-write-to-flowdesk.md`） |
| `members` | 使用中の利用者 |
| `titles` | タイトルの一覧。総覧の並び順です |

### `members`（利用者）

```json
{ "id": "…", "name": "山田 太郎", "loginName": "yamada" }
```

| 項目 | 内容 |
| --- | --- |
| `id` | 利用者の ID |
| `name` | 利用者名 |
| `loginName` | ログインID。設定していない利用者は `null` |

毎日のファイルの `work` では、`name` と `loginName` で利用者を指定します。

### タイトル

```json
{ "id": "…", "name": "タイトルA", "confidential": false, "archived": false,
  "folder": "\\\\server\\share\\Titles\\タイトルA", "versions": [ … ] }
```

### バージョン

```json
{ "id": "…", "name": "v1.0", "status": "progress", "leader": "田中",
  "startDate": "2026-11-20", "dueDate": "2026-12-10",
  "noTouchDate": null, "master1Date": null, "master2Date": null, "bugCloseDate": null,
  "archived": false, "folder": "…\\タイトルA\\v1.0", "tasks": [ … ] }
```

### タスク

```json
{ "id": "…", "name": "LQA", "status": "todo", "owner": "山田 太郎",
  "startDate": null, "dueDate": null,
  "archived": false, "folder": "…\\タイトルA\\v1.0\\LQA", "languages": [ … ] }
```

### 言語行

```json
{ "id": "…", "name": "日本語", "status": "todo", "owner": null,
  "startDate": null, "dueDate": null, "archived": false,
  "folder": "…\\タイトルA\\v1.0\\LQA\\日本語",
  "bugFolder": "…\\タイトルA\\v1.0\\LQA\\日本語\\BUG" }
```

## 3. 行の項目

| 項目 | ある行 | 内容 |
| --- | --- | --- |
| `id` | 全部 | **行の ID。この値で行を覚えてください。** 名前を変えても変わりません |
| `name` | 全部 | いまの名前。言語行は言語の名前 |
| `status` | バージョン・タスク・言語行 | `todo`（未着手）/ `progress`（進行中）/ `hold`（保留）/ `done`（完了） |
| `leader` | バージョン | リーダー |
| `owner` | タスク・言語行 | 担当者の利用者名。未設定は `null` |
| `startDate` / `dueDate` | バージョン・タスク・言語行 | 開始予定日 / 終了予定日。`yyyy-MM-dd`、未設定は `null`。タスクの値は、その下の言語行のいちばん早い開始予定日といちばん遅い終了予定日（言語行に予定日がないタスクは、タスク自身の予定日） |
| `noTouchDate` / `master1Date` / `master2Date` / `bugCloseDate` | バージョン | ノータッチ日 / 1st Master日 / 2nd Master日 / BUG締切日 |
| `confidential` | タイトル | 秘匿のタイトルなら `true` |
| `archived` | 全部 | この行、または上位の行がアーカイブ済みなら `true`。アーカイブ済みの行は変更できません |
| `folder` | 全部 | 作業フォルダー（人が資料を置く場所）のフルパス。まだフォルダーがなければ `null` |
| `bugFolder` | 言語行 | 作業フォルダーの中の `BUG` フォルダーのフルパス。まだなければ `null`。**資料置き場です。件数は、毎日のファイルの `counts` に書いて `importFolders.daily` に置きます** |

## 4. 読むときの注意

1. **ID で対応を取ってください。** 連携ツール側のプロジェクトなどに FlowDesk の `id` を保存しておき、次に読んだときは `id` で同じ行を探します。名前で探すと、FlowDesk で名前を変えたときに別の行として扱ってしまいます。
2. **同じ名前の行があります。** 同じタスクの下に、同じ言語の行を2つ作れます。`id` とフォルダーは別です（2つめのフォルダーは「日本語 (2)」のようになります）。
3. **削除した行は出てきません。** 前に読んだ `id` がなくなっていたら、FlowDesk で削除された行です。
4. **アーカイブ済みの行と秘匿のタイトルも出てきます。** `archived` と `confidential` で区別してください。
5. **`folder` / `bugFolder` は使わなくても連携できます。** データの受け渡しに必要なのは、行の `id` と先頭の `importFolders` だけです。`folder` / `bugFolder` は、資料のファイルを置きたいときに使います（`null` の行はフォルダーがまだありません）。
6. **パスは、書き出した PC から見たパスです。** データフォルダーを `\\サーバー\共有\…` で開いていれば、どの PC が書き出しても同じパスになります。

## 5. 読み方の例（Python）

```python
import json

with open(r"\\server\share\FlowDesk\_Export\structure.json", encoding="utf-8-sig") as file:
    structure = json.load(file)

rows = []
for title in structure["titles"]:
    if title["archived"]:
        continue
    for version in title["versions"]:
        for task in version["tasks"]:
            # title["id"] / version["id"] / task["id"] を自分の側のプロジェクトに保存する
            print(title["name"], ">", version["name"], ">", task["name"])
            for language in task["languages"]:
                if language["archived"]:
                    continue
                # language["id"] ごとに、自分の側のその日の進捗・件数・作業を集める
                print("   ", language["name"], language["id"])
                rows.append({
                    "id": language["id"],
                    "progress": 45,
                    "counts": {"bugS": 0, "bugA": 0, "bugB": 0, "bugQ": 0, "bugV": 0, "opinionCount": 0},
                    "work": [{"loginName": "yamada", "hours": 2.5, "completedToday": "用語チェック 40件"}],
                })

# その日のファイルを渡す：別の名前で書き終えてから *.json に変える
import os
day = "2026-11-20"
folder = structure["importFolders"]["daily"]
temporary = os.path.join(folder, f"daily_{day}.json.tmp")
with open(temporary, "w", encoding="utf-8") as file:
    json.dump({"formatVersion": 2, "date": day, "rows": rows}, file, ensure_ascii=False, indent=2)
os.replace(temporary, os.path.join(folder, f"daily_{day}.json"))
```
