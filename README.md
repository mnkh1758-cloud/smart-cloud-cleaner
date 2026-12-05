# Smart Cleaner（かんたん写真・ファイル整理）

Windows ローカルの重複整理アプリ。GOAL-05 では **隔離安全強化・索引類似の軽微修正・最小パッケージ（PATH Node + zip）** まで。「どこを調べますか？」かんたん UI は維持。実データの削除・移動・改名・実整理はしません。

## 起動（開発）

```bat
scripts\SmartCleaner.vbs
```

または:

```bat
npm start
```

かんたん画面: http://127.0.0.1:8787/  
詳細画面: http://127.0.0.1:8787/admin.html

## パッケージ（GOAL 05）

```bat
npm run package
```

出力（git 非追跡）: `dist\release\SmartCleaner-portable.zip` + `Install-SmartCleaner.ps1`  
- PATH 上の Node が必要（同梱 runtime / `SmartCleaner_Setup.exe` は未完了・NOT RUN）
- インストール先: `%LOCALAPPDATA%\Programs\SmartCleaner`
- データ: `%LOCALAPPDATA%\SmartCleaner`（開発用 `SmartCloudCleaner` は上書きしない）

```bat
npm run smoke:install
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
- 実データ整理は無効（GOAL 06 承認待ち）
- 削除 API は常時拒否

詳細は `SAFETY.md` / `AGENTS.md` / `docs/ai-development/` を参照。
