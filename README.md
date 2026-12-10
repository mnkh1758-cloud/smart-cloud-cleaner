# Smart Cleaner（かんたん写真・ファイル整理）

Windows のローカルアプリ。デスクトップのアイコンから、URL 欄のない専用画面が開く。調べる場所を選ぶまで調査は始まらない。実データの削除・移動・改名・実整理はしない。

Android 版は `mobile/android` の読み取り専用アプリです。Windows の画面には接続しません。選んだ写真とファイルだけを調べ、消しません。テスト用 APK の置き場所は `dist/release/android`（git には入れない）です。

Apple 版のソースは `mobile/apple` です。この開発機には Mac が無いので、ビルドも実機確認もしていません。

## 起動

デスクトップの「Smart Cleaner」を押す。開発フォルダでは次でも同じ。

```bat
scripts\SmartCleaner.vbs
```

画面が開く前に、このアプリの内部サーバーだけが起動する。アドレスを自分で入力する必要はない。失敗したときは日本語の案内が出る。

開発用にコンソールへ出す場合だけ `npm start` を使う。

## インストール

利用者向けの短い説明は `INSTALL.txt`。

```bat
npm run package
```

出力（git には入れない）: `dist\release\SmartCleaner_Setup_Bundle.zip`  
中の `SmartCleaner_Setup.exe` を実行する。Node.js の個別導入は不要。

- プログラム: `%LOCALAPPDATA%\Programs\SmartCleaner`
- データ: `%LOCALAPPDATA%\SmartCleaner`
- 開発用 `SmartCloudCleaner` と、既存の「Smart Cleaner.lnk」は上書きしない
- 配布版のアイコン名は「Smart Cleaner (配布版)」（チェックしたときだけ作成）
- コード署名なし

インストールの確認:

```bat
npm run smoke:setup
```

## テスト

```bat
npm run seed:testdata
npm test
npm run test:perf
```

## 安全の要点

- 待受は `127.0.0.1` のみ
- 起動だけでは調査しない
- 整理は testdata 隔離のみ（keep/remove SHA 必須・実行直前再ハッシュ）
- 実データ整理は無効（GOAL 07 / CLEAN 承認待ち）
- Google「接続する」= 実 OAuth（client 未設定時は準備案内）／「お試し」= モック明示
- Drive 調査はメタデータのみ（内容ダウンロードなし）。実認証時にモックへ黙って落とさない
- 削除 API は常時拒否

詳細は `SAFETY.md` / `AGENTS.md` / `docs/ai-development/` を参照。
