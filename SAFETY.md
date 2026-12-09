# 安全ルール（GOAL-06 / Smart Cleaner）

## 許可されていること

- OneDrive ルート配下のディレクトリ列挙（`readdir`）と属性取得
- Google Drive **モック**メタデータ列挙（`drive.metadata.readonly` 想定・実 OAuth なし）
- OneDrive ↔ Google Drive のメタデータ横断比較（削除・移行なし）
- Win32 `GetFileAttributesW` / `GetCompressedFileSizeW`（内容未読）
- ファイル名正規化キー生成（実改名なし）
- L1 重複候補（サイズ + 正規化名）の DB 生成
- **専用 `testdata/` 配下**の SHA-256 / 画像解析 / サムネ
- **セッション同意あり**の実ローカル／OneDrive 内容解析（重大安全 PASS 時のみ・選択範囲内・開始時は保存同意を検証）
- **専用 `testdata/mock-web` のみ** HTML/CSS 参照抽出と保護登録
- **testdata のみ**の隔離（`.quarantine`）と復元（ごみ箱は使わない）
  - keep/remove は SHA 一致必須（path-only 計画拒否）
  - 実行直前の再ハッシュ
  - 履歴整合性チェック
- 任意パスの**選択・確認・メタデータ一覧**
- 保護対象パスの手動登録
- 容量集計レポート（論理／オンディスク／保護／確定削減／類似未確定の分離・SHA≠pixel）
- SQLite への索引書き込み（作業フォルダ内、またはインストール時は `%LOCALAPPDATA%\SmartCleaner`）
- `http://127.0.0.1:8787` のかんたん画面／詳細画面（専用ウィンドウの中だけ。利用者が URL を入力しない）
- ランチャーによる既存プロセス再利用・ポート競合時の退避・同梱 Node
- 専用ウィンドウを閉じたとき、そのランチャーが起動したサーバーだけをトークン付き `/api/desktop/shutdown` で止める
- Google の許可画面は `https://accounts.google.com/` だけを、専用ウィンドウの外の通常ブラウザで開く
- Desktop への `Smart Cleaner.lnk` 1 件作成（既存上書きなし）
- ポータブル同梱 Node + Setup.exe による per-user インストール（開発用 `SmartCloudCleaner` 上書き禁止）

## 禁止されていること

- 起動時の自動調査開始（`AUTO_SCAN_ON_START = false`）
- 同意なし／重大安全未通過での実データ内容読み取り
- オンライン専用（`online_only`）ファイルの内容読み取り
- 個人・業務の実画像の無断解析（Agent が実フォルダを選ぶ試行を含む）
- 実ホームページ／他プロジェクトの参照抽出・改変
- 実データでの削除・移動・改名・上書き（`/api/delete` も常時拒否。整理は testdata 隔離のみ）
- **実データ整理の有効化**（`realOrganizeEnabled = false` 固定）
- 実 Google OAuth / 実 Google API 呼び出し（モック以外）・書き込み／削除スコープ
- クラウド専用ファイルの内容ダウンロード（画像類似のための無断取得を含む）
- かんたん UI からの整理実行（推奨表示のみ）
- `0.0.0.0` や LAN IP への bind
- 作業フォルダ外への書き込み／ジャンクション経由の脱出書き込み
- 未解決 realpath（存在するパスで realpath 失敗）の黙認
- Host/Origin が localhost 以外の API 利用
- 有料・外部通信ライブラリの無断導入
- 重大安全チェックリストの固定 `true`
- 選択範囲外の列挙（testdata 全体への勝手な拡大、ファイルモードでの親列挙）
- インストーラによる開発用 DB / `SmartCloudCleaner` 上書き

## パス境界

- `realpath` / ジャンクション / リパースで許可ルート外へ出る参照は拒否
- 存在するパスで realpath 未解決なら拒否（`REALPATH_UNRESOLVED`）
- パストラバーサル（`..`）・NTFS 代替データストリームは拒否
- 書き込み先: `data/` / `logs/` / `reports/` / `testdata/`（インストール時 data/logs/reports は `%LOCALAPPDATA%\SmartCleaner`）
- `SCC_DB_PATH` も上記境界内であること
- 実データ内容読取はアクティブ同意コンテキストの roots/files/reference 内のみ

## HTTP 境界

- Host: `127.0.0.1` / `localhost`
- 変更系: CSRF 必須 + Origin/Referer がローカル
- 破壊操作 API は常に 403
- `/api/job/start` はサーバ側で確認を再構築（クライアントフラグ不信）
- インストール版では開発用 `/api/engine/run` を無効化

## 判定・容量

- SHA-256 とピクセル完全一致は別バケット
- **確定削減見込みに類似を含めない**
- 保護を推奨より優先（保護メンバーは削減から除外）
- レベル横断の二重計上防止
- 類似グループはペアのみ（連鎖なし）
- 推奨は SHA 完全一致＋ keep/remove SHA 明示のみ（path-only 不可）
- アルファ付き／過大 EXIF は類似判定スキップ

## オンライン専用の扱い

次のいずれかに該当する場合は `online_only` または `unknown` とし、内容処理しない。

- `FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS` / `RECALL_ON_OPEN`
- `FILE_ATTRIBUTE_OFFLINE`
- 論理サイズ > 0 かつディスク上サイズ = 0
- reparse/unpinned かつ on-disk が論理サイズの 5% 未満（大きいファイル）
- 属性取得失敗や on-disk 不明 + unpinned/reparse（`unknown`）

## 監査

スキャン開始・完了・L1/L3/L4・保護・レポート・破壊操作拒否・ジョブ開始/取消/完了・同意発行・整理計画/隔離/復元は `audit_log` に残す。
