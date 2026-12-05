# Smart Cloud Cleaner

Windows 上の OneDrive メタデータ列挙、重複判定基盤、人工 BMP 画像類似（testdata のみ）、localhost 日本語管理画面（SCC-02）。

## 起動

```powershell
cd $env:LOCALAPPDATA\SmartCloudCleaner
npm start
```

ブラウザ: [http://127.0.0.1:8787/](http://127.0.0.1:8787/)

起動だけでは調査を開始しません。ボタン操作が必要です。

## 便利コマンド

```powershell
npm run seed:testdata   # 専用フィクスチャ生成（テキスト + 人工 BMP）
npm run scan            # OneDrive メタデータスキャン
npm run scan -- testdata
npm test                # 自動テスト（SCC-01 + R1 + SCC-02）
```

## SCC-02 の範囲

- StorageProvider + OneDriveProvider + LocalFolderProvider
- オンライン専用判定強化
- ファイル名正規化
- L1（サイズ + 正規化名）候補
- SHA-256（**testdata のみ**）
- L4 画像類似（**testdata 人工 BMP のみ**、純 JS aHash）
- 保護対象の手動登録
- 容量集計レポート
- 重大安全回帰（起動自動調査なし・破壊 API 拒否・内容ゲート）

## やらないこと

削除・移動・改名・実 OneDrive 内容ハッシュ・実画像解析・Google 接続・外部公開・UI 全面改修・SCC-03。

詳細は `AGENTS.md` / `SAFETY.md` を参照。
