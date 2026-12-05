# Smart Cloud Cleaner

Windows 上の OneDrive メタデータ列挙と、localhost 日本語管理画面（Phase 1）。

## 起動

```powershell
cd $env:LOCALAPPDATA\SmartCloudCleaner
npm start
```

ブラウザ: [http://127.0.0.1:8787/](http://127.0.0.1:8787/)

CLI スキャンのみ:

```powershell
npm run scan
```

## Phase 1 の範囲

- StorageProvider + OneDriveProvider
- SQLite 索引（`data/app.sqlite`）
- メタデータ列挙とオンライン専用スキップ
- 日本語ダッシュボード

## やらないこと

削除・移動・改名・内容読み取り・本格ハッシュ・Google 接続・外部公開。

詳細は `AGENTS.md` / `SAFETY.md` を参照。
