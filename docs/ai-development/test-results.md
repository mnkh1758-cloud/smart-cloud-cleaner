# テスト結果（GOAL 06 LIVE FINAL）

実施: 2026-12-05（Asia/Tokyo）

## フォーカス（本スライス）

```
node --test test/g06l-final.test.js test/g06l.test.js test/g06-drive.test.js
→ 27 passed / 0 failed
```

- g06l-final: OAuth tokenExchanger / trial vs real / CredMan stub / DriveMetadataApi / surveyStore / identity / JP UI
- g06l / g06-drive: 既存 LIVE + Drive 比較を維持

## フル npm test

Windows 実機で実施（Bundle は Windows 所有）。本 Cloud スライスでは installer / package-release / smoke-setup 未変更。

## NOT RUN

- 実 Google OAuth（資格情報なし）
- GCP プロジェクト作成
- CLEAN / GOAL 07
- 50k 再試験
