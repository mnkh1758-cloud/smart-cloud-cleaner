# テスト結果

最終実行: 2026-12-05（Asia/Tokyo）

```
npm run seed:testdata
npm test
```

## 集計

| 区分 | 件数 |
|------|------|
| PASS | 22 |
| FAIL | 0 |
| BLOCKED | 0 |
| NOT RUN | 0 |

内訳: SCC-01 5 + R1/画像 3 + G01 4 + G02 10

## 主な検証

- pathPolicy: トラバーサル拒否、testdata 外内容拒否、書き込み境界、DB 境界
- HTTP: Host/Origin/CSRF
- confidence: SHA / ピクセル分離、類似は確定削減外、二重計上防止、類似ペアのみ
- モード A–D・範囲確認・実データ解析ゲート
- ジョブ二重実行 409、削除常時拒否、testdata サムネのみ
- ランチャー／ICO ファイル存在
- 既存回帰（模擬Web・エンジン・重大安全）

## 手動／環境

- デスクトップショートカット: **HOLD**（Desktop = OneDrive 同期）
- UI スクリーンショット: 本自動化では未取得（testdata のみ方針はコードで担保）
