# GOAL 01 テスト結果

実行日時: 2026-12-05（Asia/Tokyo）

```powershell
cd $env:LOCALAPPDATA\SmartCloudCleaner
npm run seed:testdata
npm test
```

結果: **12 passed / 0 failed**

| ファイル | 内容 | 結果 |
|----------|------|------|
| `test/scc01.test.js` | 正規化・オンライン判定・ゲート・L1/L3・LocalFolder・容量分離フィールド | PASS |
| `test/scc01r1-02.test.js` | 重大安全（固定 true なし）・BMP+JPEG/PNG/WebP 類似 | PASS |
| `test/g01.test.js` | 名称・破壊操作プローブ・模擬Web・エンジン統合 | PASS |

重大安全: A〜E すべて実プローブ PASS。
