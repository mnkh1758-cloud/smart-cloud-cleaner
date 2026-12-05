# 安全ルール（GOAL-01 / Smart Cleaner）

## 許可されていること

- OneDrive ルート配下のディレクトリ列挙（`readdir`）と属性取得
- Win32 `GetFileAttributesW` / `GetCompressedFileSizeW`（内容未読）
- ファイル名正規化キー生成（実改名なし）
- L1 重複候補（サイズ + 正規化名）の DB 生成
- **専用 `testdata/` 配下のみ** SHA-256
- **専用 `testdata/` 人工画像のみ** BMP/JPEG/PNG/WebP のメタ・ピクセル SHA・aHash（L4）
- **専用 `testdata/mock-web` のみ** HTML/CSS 参照抽出と保護登録
- 保護対象パスの手動登録
- 容量集計レポート（論理／オンディスク／保護／削減見込み分離）の `reports/` 書き出し
- SQLite への索引書き込み（作業フォルダ内のみ）
- `http://127.0.0.1:8787` の日本語管理画面

## 禁止されていること

- 起動時の自動調査開始（`AUTO_SCAN_ON_START = false`）
- 実 OneDrive ファイルへの `fs.readFile` / `createReadStream` / ハッシュ / 画像解析
- 個人・業務の実画像の解析
- 実ホームページ／他プロジェクトの参照抽出・改変
- 削除・移動・改名・上書き
- Google API 呼び出し
- `0.0.0.0` や LAN IP への bind
- 作業フォルダ外への書き込み
- 有料・外部通信ライブラリの無断導入
- 重大安全チェックリストの固定 `true`

## オンライン専用の扱い（強化）

次のいずれかに該当する場合は `online_only` または `unknown` とし、内容処理しない。

- `FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS` / `RECALL_ON_OPEN`
- `FILE_ATTRIBUTE_OFFLINE`
- 論理サイズ > 0 かつディスク上サイズ = 0
- reparse/unpinned かつ on-disk が論理サイズの 5% 未満（大きいファイル）
- 属性取得失敗や on-disk 不明 + unpinned/reparse（`unknown`）

## 書き込み制御

書き込み許可ルート: `data/` / `logs/` / `reports/` / `testdata/` のみ。

## 画像解析（GOAL-01）

- 形式: 人工 BMP（純 JS）＋ JPEG/PNG/WebP（sharp・無料ローカル OSS）
- ゲート: `assertImageAnalysisAllowed`（testdata 以外は拒否）
- 類似: aHash + 色バケット + 寸法許容 + Hamming 距離（既定閾値 5）

## 模擬Web参照保護

- 対象: `testdata/mock-web` のみ
- 抽出: `src` / `href` / `url(...)`
- ルート外への相対パス脱出は保護対象にしない（missing）

## 監査

スキャン開始・完了・L1/L3/L4 生成・保護登録・レポート保存・破壊操作拒否・エンジン実行は `audit_log` に残す。
