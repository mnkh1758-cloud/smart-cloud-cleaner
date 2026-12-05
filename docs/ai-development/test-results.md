# テスト結果（GOAL 05）

実施: 2026-12-05（Asia/Tokyo）

## npm test

47 passed / 0 failed

主な数値:
- scale 1k: files=1000 / hashed=1000
- decode (fixtures): decoded=14
- decode-100: **decoded=100**

## npm run test:perf

- decode-1k: **PASS decoded=1000**
- 10k: PASS
- 50k: NOT RUN（中断）

## パッケージスモーク

- SmartCleaner-portable.zip + Install-SmartCleaner.ps1
- SMOKE PASS（installMode=true）
- SmartCleaner_Setup.exe: NOT RUN
- 同梱 Node: NOT RUN / PARTIAL
