# テスト結果（GOAL 06 LIVE FINAL）

実施: 2026-12-05（Asia/Tokyo）

## フル npm test（G06LF-E）

```
npm test
→ 86 passed / 0 failed
```

含む: scc01 / g01–g05f / g06a / g06-drive / g06l-b / g06l / g06l-final / g06lf-dpapi

## Bundle / smoke

- `npm run package` → `dist/release/SmartCleaner_Setup_Bundle.zip`
  - size: 43071291
  - sha256: `c0f97d5ad3f7d67c4e9aa25af5e74fe7fc2cab13e1df2324ef7e29fd0680c5f6`
- `npm run smoke:setup` → PASS（phase=GOAL-06-LIVE, realOrganizeEnabled=False）
- `npm run smoke:read-safety` → PASS（realFolderPick=NOT_RUN）

## NOT RUN

- 実 Google OAuth（資格情報なし）
- GCP プロジェクト作成
- 実ユーザーフォルダ選択・実クラウド比較
- CLEAN / GOAL 07
- 50k 再試験
