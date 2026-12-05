# 安全ルール（SCC-01）

## 許可されていること

- OneDrive ルート配下のディレクトリ列挙（`readdir`）と属性取得
- Win32 `GetFileAttributesW` / `GetCompressedFileSizeW`（内容未読）
- ファイル名正規化キー生成（実改名なし）
- L1 重複候補（サイズ + 正規化名）の DB 生成
- **専用 `testdata/` 配下のみ** SHA-256
- 保護対象パスの手動登録
- 容量集計レポートの `reports/` 書き出し
- SQLite への索引書き込み（作業フォルダ内のみ）
- `http://127.0.0.1:8787` の日本語管理画面

## 禁止されていること

- 実 OneDrive ファイルへの `fs.readFile` / `createReadStream` / ハッシュ
- 画像類似解析
- 削除・移動・改名・上書き
- Google API 呼び出し
- `0.0.0.0` や LAN IP への bind
- 作業フォルダ外への書き込み

## オンライン専用の扱い（強化）

次のいずれかに該当する場合は `online_only` または `unknown` とし、内容処理しない。

- `FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS` / `RECALL_ON_OPEN`
- `FILE_ATTRIBUTE_OFFLINE`
- 論理サイズ > 0 かつディスク上サイズ = 0
- reparse/unpinned かつ on-disk が論理サイズの 5% 未満（大きいファイル）
- 属性取得失敗や on-disk 不明 + unpinned/reparse（`unknown`）

## 書き込み制御

書き込み許可ルート: `data/` / `logs/` / `reports/` / `testdata/` のみ。

## 監査

スキャン開始・完了・L1/L3 生成・保護登録・レポート保存は `audit_log` に残す。
