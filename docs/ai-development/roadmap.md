# Smart Cleaner — ロードマップ

基準コミット: `8567196`（GOAL 04 完了）→ GOAL 05 で更新

## GOAL 04（完了）

規模対応・testdata 隔離・推奨（SHA のみ）。

## GOAL 05（実施中）

| 単位 | 内容 |
|------|------|
| G05-A | 隔離: keep/remove SHA・実行直前再ハッシュ・path-only 拒否・履歴整合・未解決 realpath 拒否・容量 SHA≠pixel・推奨強化 |
| G05-B | 索引類似の軽微修正・デコード 100/1k・`npm test` と `test:perf` 分離・正直な N |
| G05-C | 同梱 Node + VBS/ランチャー（Electron なし）・二重起動/ポート安全・JP かんたん UI 維持 |
| G05-D | `SmartCleaner_Setup.exe` → `dist/release/`・per-user LOCALAPPDATA データ・開発 API 除去 |
| G05-E | 隔離インストールスモーク・更新/アンインストール手順・未署名明記 |
| G05-F | 最終報告・docs・main push。GOAL 06 / 実整理は承認待ちで停止 |

## GOAL 06 以降

定義・開始は GOAL 05 最終報告のユーザー承認後。本ファイルでは着手しない。
