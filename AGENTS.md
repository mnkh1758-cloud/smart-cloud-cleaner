# Smart Cloud Cleaner — Agent 向けルール

## 目的

OneDrive（将来は他クラウド）の重複整理を支援するローカルツール。  
SCC-01 時点では **メタデータ列挙・正規化・L1 候補・testdata 限定 SHA-256・保護登録・容量レポート** まで。

## 絶対禁止

- ファイルの削除・移動・改名・上書き
- クラウドへのアップロード・移行・同期設定変更
- オンライン専用ファイルの内容読み取り（ダウンロード誘発）
- 実 OneDrive 上での SHA-256 / 画像解析
- Google Drive / Google Photos への接続
- 既存ホームページ・開発プロジェクトの変更
- `127.0.0.1` 以外への bind / 管理画面の外部公開
- 有料 AI API や外部への個人・業務データ送信
- 作業フォルダ外へのアプリ書き込み（data/logs/reports/testdata 以外）

## 作業場所

- アプリ本体: `C:\Users\super\AppData\Local\SmartCloudCleaner`
- OneDrive 配下や既存プロジェクト内にツールを置かない
- 内容ハッシュは `testdata/` のみ

## 実装原則

1. StorageProvider 抽象経由でストレージ操作を行う（OneDrive / LocalFolder 分離）
2. 危険操作はプラン作成と実行を分離し、実行は明示承認後
3. 未確認は「未確認」と記録する
4. スキャン既定はメタデータのみ（属性・サイズ・mtime・パス）
5. UI 全面改修は SCC-04 まで禁止（最小変更のみ）
