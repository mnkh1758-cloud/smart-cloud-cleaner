# Smart Cloud Cleaner

Windows 上の OneDrive メタデータ列挙と重複判定基盤、localhost 日本語管理画面（SCC-01）。

## 起動

```powershell
cd $env:LOCALAPPDATA\SmartCloudCleaner
npm start
```

ブラウザ: [http://127.0.0.1:8787/](http://127.0.0.1:8787/)

## 便利コマンド

```powershell
npm run seed:testdata   # 専用フィクスチャ生成
npm run scan            # OneDrive メタデータスキャン
npm run scan -- testdata
npm test                # 自動テスト
```

## SCC-01 の範囲

- StorageProvider + OneDriveProvider + LocalFolderProvider
- オンライン専用判定強化
- ファイル名正規化
- L1（サイズ + 正規化名）候補
- SHA-256（**testdata のみ**）
- 保護対象の手動登録
- 容量集計レポート
- 自動テスト

## やらないこと

削除・移動・改名・実 OneDrive 内容ハッシュ・画像類似・Google 接続・外部公開・UI 全面改修。

詳細は `AGENTS.md` / `SAFETY.md` を参照。
