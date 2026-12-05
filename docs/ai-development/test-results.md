# Test results (GOAL 04)

日時: 2026-12-05（Asia/Tokyo）

```
npm test
→ 42 passed / 0 failed
```

## 規模

| N | enum | index | 判定 |
|---|------|-------|------|
| 1k | 351ms / 1000 files | 856ms / hashed 1000 | PASS |
| 10k | 453ms / 10000 files | 27331ms / hashed 10000 | PASS |
| 50k | 9276ms / 50001 files | 535765ms / hashed 50000 | PASS |

## デコード

- 実デコード N = **14**（testdata images）。100k デコードは未実施・非主張。

## 整理

- testdata 隔離/復元 PASS
- 実パス拒否 PASS
- 実データ試行 NOT RUN
