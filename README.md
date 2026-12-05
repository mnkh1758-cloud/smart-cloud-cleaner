# Smart Cleaner（かんたん写真・ファイル整理）

Windows ローカルの重複整理アプリ。GOAL-03 では「どこを調べますか？」かんたん UI・厳密な選択範囲・セッション同意付きの実データ内容解析・デスクトップショートカットまで。削除・移動・改名はしません。

## 起動

```bat
scripts\SmartCleaner.vbs
```

または:

```bat
npm start
```

かんたん画面: http://127.0.0.1:8787/  
詳細画面: http://127.0.0.1:8787/admin.html

ランチャーは既存サーバーがあれば再利用し、無ければ起動してブラウザを開きます。起動だけでは調査しません。

## デスクトップショートカット

```bat
npm run shortcut
```

同名ショートカットが既にある場合は**上書きしません**。Desktop が OneDrive 同期でも GOAL 03 例外として 1 件作成できます（同期設定は変更しません）。

## テスト

```bat
npm run seed:testdata
npm test
```

## 安全の要点

- 待受は `127.0.0.1` のみ（Host/Origin/CSRF 検査）
- 起動だけでは調査しない
- 選択した範囲だけを調べる（testdata 全体への勝手な拡大なし）
- 実データの内容解析は重大安全通過＋セッション同意時のみ
- オンライン専用ファイルは内容を読まない
- サムネは `scanRunId`+`fileId`（またはゲート済み path）
- 削除 API は常に無効

詳細は `SAFETY.md` / `AGENTS.md` / `docs/ai-development/` を参照。
