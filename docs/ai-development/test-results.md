# テスト結果（GOAL 07 FINAL / シミュレーター）

2026-12-10: GitHub Actions の `apple-simulator`（run 48467724867、HEAD `440239d`）は **success**。Xcode 16.4、iOS Simulator 18.5、署名なし。

- シミュレーター向けビルド: **PASS**
- iPhone 16 Pro: 判定テスト 4、画面テスト 1、失敗 0。**TEST SUCCEEDED**
- iPad Pro 11-inch (M4): 画面テスト 1、失敗 0。**TEST SUCCEEDED**
- 実機用の署名済みファイル: 作っていない。iPhone / iPad 実機は **NOT RUN**
- Android エミュレーターと実機: **NOT RUN**
- 5万枚の実画像解析: **NOT RUN**（Android の 1,000 件は人工のメタデータ）
- 70〜80代の本人による利用テスト: **NOT RUN**
- 実整理: 無効

# テスト結果（GOAL 07 FINAL）

2026-12-10: Android 0.11.1 の判定ユニットテストは 5 passed / 0 failed。デバッグ APK をビルドした。エミュレーターと実機は **NOT RUN**。Apple の Xcode プロジェクトを追加し、署名なしのシミュレータービルドは GitHub Actions の標準 macOS ランナーで行う。実機用の署名済みファイルは作っていない。70〜80代の本人による利用テストは **NOT RUN**。実整理は無効。

# テスト結果（GOAL 07 読み取り専用）

2026-12-10: Windows の `npm test` は **96 passed / 0 failed**。Android の判定ユニットテストは 4 passed / 0 failed。デバッグ APK はビルドできた。エミュレーターと実機は **NOT RUN**。Apple のビルドは Mac が無いため **BLOCKED**。70〜80代の本人による利用テストは **NOT RUN**。実整理は無効。

# テスト結果（GOAL 06 DESKTOP / かんたん画面）

2026-12-10 追記: ホームを「写真・動画」「フォルダ・書類」「クラウド」の3つにした。文字の大きさ（標準・大きい・特大）を保存。人工データの調査で、進捗画面、結果カード、写真の並べ替えを確認。npm test は 90 passed / 0 failed。70〜80代の本人による利用テストは **NOT RUN**。

# テスト結果（GOAL 06 DESKTOP FINAL）

実施: 2026-12-09（Asia/Tokyo）  
バージョン: 0.10.0  
HEAD 作業前: `0cefed18325b6621d2501687aff9563e35a93579`

## npm test

```
npm test
→ 89 passed / 0 failed
```

追加: `test/g06-desktop.test.js`（専用ウィンドウの起動脚本、停止トークン、Google 許可 URL の拒否）

## 起動（開発アイコンと同じ VBS）

PASS

- 停止状態から `scripts\SmartCleaner.vbs` で起動
- health: `phase=GOAL-06-DESKTOP` `desktopWindow=true` `realOrganizeEnabled=false` `bind=127.0.0.1:8787`
- ウィンドウ題名: `Smart Cleaner — かんたん写真・ファイル整理`
- プロセスは `msedge --app=http://127.0.0.1:8787/` と専用プロファイル `scc-edge-*`
- 二度目の起動はサーバーを増やさず、ログは「二重起動: 既存の画面を前面にします」
- 画面を閉じると、その起動で上げた node だけが停止（LISTENING なし）
- かんたん画面の「テスト用フォルダで試す」は `testdata` だけを選択

## 配布

`npm run package` PASS  
`npm run smoke:setup` PASS（phase=GOAL-06-DESKTOP, installMode=True, realOrganizeEnabled=False, testdata scan total=61, 更新, アンインストール, 開発用 lnk と開発フォルダは不変）

配布版のサイレントインストール（`/S /Shortcut`）PASS

- 追加アイコン: `Smart Cleaner (配布版).lnk`（既存の `Smart Cleaner.lnk` はハッシュ不変）
- アイコン: `public\icons\app.ico`
- 同梱 Node で専用ウィンドウが開く。`appRoot` は `%LOCALAPPDATA%\Programs\SmartCleaner`
- 閉じるとサーバー停止。アンインストールでプログラムと配布版アイコンだけを削除。ユーザーデータは残す。利用者の別 Edge ウィンドウは残った

## 配布ファイル

| 項目 | 値 |
|------|----|
| ファイル | `dist\release\SmartCleaner_Setup_Bundle.zip` |
| サイズ | 43079076 bytes |
| SHA-256 | `f23fa481b531849b472aa4ae3f61f439b12409990548133be9a36858348687c3` |
| 中の Setup.exe SHA-256 | `6202947d79f9fada4b476ee946164f373c3004d4d00aabb6f461c22d85aac3c8`（18944 bytes） |
| 同梱 Node | 22.21.1 win-x64 |
| 署名 | なし |
| 対応 | 64-bit Windows（Microsoft Edge が入っていること。Windows 10/11 の標準構成） |

payload に sqlite、`.env`、認証情報は含まれない。

## NOT RUN

- 実フォルダの調査（利用者が対象を指定していない）
- 実 Google OAuth / 実クラウド比較
- 他の Windows パソコン
- 開発機の再起動後の起動
- コード署名
- Apple 版 / Android 版の実装
