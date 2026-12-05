# 安全ルール（GOAL-02 / Smart Cleaner）

## 許可されていること

- OneDrive ルート配下のディレクトリ列挙（`readdir`）と属性取得
- Win32 `GetFileAttributesW` / `GetCompressedFileSizeW`（内容未読）
- ファイル名正規化キー生成（実改名なし）
- L1 重複候補（サイズ + 正規化名）の DB 生成
- **専用 `testdata/` 配下のみ** SHA-256
- **専用 `testdata/` 人工画像のみ** BMP/JPEG/PNG/WebP のメタ・ピクセル SHA・aHash（L4）
- **専用 `testdata/mock-web` のみ** HTML/CSS 参照抽出と保護登録
- **testdata 限定**のサムネイル配信（`/api/thumb`・絶対パス直出し禁止）
- 任意パスの**選択・確認・メタデータ一覧**（内容解析は testdata 以外拒否）
- 保護対象パスの手動登録
- 容量集計レポート（論理／オンディスク／保護／確定削減／類似未確定の分離）
- SQLite への索引書き込み（作業フォルダ内のみ・`SCC_DB_PATH` も境界検査）
- `http://127.0.0.1:8787` のかんたん画面／詳細画面
- ランチャーによる既存プロセス再利用・ポート競合時の退避

## 禁止されていること

- 起動時の自動調査開始（`AUTO_SCAN_ON_START = false`）
- 実 OneDrive / 実データファイルへの `fs.readFile` / ハッシュ / 画像解析（GOAL 03 まで）
- 個人・業務の実画像の解析
- 実ホームページ／他プロジェクトの参照抽出・改変
- 削除・移動・改名・上書き（`/api/delete` も常時拒否）
- Google API 呼び出し
- `0.0.0.0` や LAN IP への bind
- 作業フォルダ外への書き込み／ジャンクション経由の脱出書き込み
- Host/Origin が localhost 以外の API 利用
- 有料・外部通信ライブラリの無断導入
- 重大安全チェックリストの固定 `true`
- デスクトップが OneDrive 同期のときのショートカット強制作成

## パス境界（GOAL-02 強化）

- `realpath` / ジャンクション / リパースで許可ルート外へ出る参照は拒否
- パストラバーサル（`..`）・NTFS 代替データストリームは拒否
- 書き込み先: `data/` / `logs/` / `reports/` / `testdata/` のみ
- `SCC_DB_PATH` も上記境界内であること

## HTTP 境界

- Host: `127.0.0.1` / `localhost`（ポート一致）
- 変更系: CSRF 必須 + Origin/Referer がローカル
- 破壊操作 API は常に 403

## 判定・容量

- SHA-256 とピクセル完全一致は別バケット
- **確定削減見込みに類似を含めない**
- 保護を推奨より優先（保護メンバーは削減から除外）
- レベル横断の二重計上防止
- 類似グループはペアのみ（連鎖なし）
- アルファ付き／過大 EXIF は類似判定スキップ

## オンライン専用の扱い

次のいずれかに該当する場合は `online_only` または `unknown` とし、内容処理しない。

- `FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS` / `RECALL_ON_OPEN`
- `FILE_ATTRIBUTE_OFFLINE`
- 論理サイズ > 0 かつディスク上サイズ = 0
- reparse/unpinned かつ on-disk が論理サイズの 5% 未満（大きいファイル）
- 属性取得失敗や on-disk 不明 + unpinned/reparse（`unknown`）

## 監査

スキャン開始・完了・L1/L3/L4・保護・レポート・破壊操作拒否・ジョブ開始/取消/完了は `audit_log` に残す。
