# Smart Cleaner

（旧称 Smart Cloud Cleaner）

Windows 上の重複判定エンジン、人工画像類似（BMP/JPEG/PNG/WebP・testdata のみ）、模擬Web参照保護、localhost 日本語管理画面（GOAL-01）。

## 起動

```powershell
cd $env:LOCALAPPDATA\SmartCloudCleaner
npm start
```

ブラウザ: [http://127.0.0.1:8787/](http://127.0.0.1:8787/)

起動だけでは調査を開始しません。ボタン操作が必要です。

## 便利コマンド

```powershell
npm run seed:testdata   # 専用フィクスチャ生成（テキスト + 人工画像 + mock-web）
npm run scan            # OneDrive メタデータスキャン
npm run scan -- testdata
npm test                # 自動テスト（SCC-01 + R1/SCC-02 + G01）
```

## GOAL-01 の範囲

- 製品名 Smart Cleaner への名称更新とロードマップ文書
- 重大安全の実プローブ（固定 true 廃止）
- JPEG/PNG/WebP（無料ローカル OSS: sharp）＋既存 BMP
- 判定信頼度バケットと容量分離レポート
- 模擬Web参照保護（testdata/mock-web のみ・実HP禁止）
- エンジン一括実行 API / 最小 UI

## やらないこと

削除・移動・改名・実 OneDrive 内容ハッシュ・実画像解析・実ホームページ参照抽出・Google 接続・外部公開・UI 全面改修・GOAL 02。

詳細は `AGENTS.md` / `SAFETY.md` / `docs/ai-development/` を参照。
