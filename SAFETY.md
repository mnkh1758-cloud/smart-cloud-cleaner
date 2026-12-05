# 安全ルール（Phase 1）

## 許可されていること

- OneDrive ルート配下のディレクトリ列挙（`readdir`）
- Win32 属性取得（`GetFileAttributesW`）と圧縮サイズ取得（`GetCompressedFileSizeW`）
- SQLite への索引書き込み（作業フォルダ内のみ）
- `http://127.0.0.1:8787` の日本語管理画面表示
- オンライン専用と判定したファイルの **スキップ記録**

## 禁止されていること

- `fs.readFile` / `createReadStream` 等による OneDrive ファイル内容の読み取り
- ハッシュ計算・画像解析
- 削除・移動・改名・上書き
- Google API 呼び出し
- `0.0.0.0` や LAN IP への bind
- 作業フォルダ外への書き込み（スキャン対象は読み取り専用）

## オンライン専用の扱い

次のいずれかに該当する場合は `online_only` または `unknown` とし、内容処理しない。

- `FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS`
- `FILE_ATTRIBUTE_RECALL_ON_OPEN`
- 論理サイズ > 0 かつディスク上サイズ ≈ 0
- 属性取得失敗（`unknown`）

## 監査

スキャン開始・完了・エラーは `scan_runs` / `audit_log` に残す。
