# Smart Cleaner（かんたん写真・ファイル整理）

Windows ローカルの重複整理アプリ。GOAL-02 ではかんたん UI・フォルダ／ファイル選択・確認後の自動調査・結果比較・ランチャーまで。**内容のくわしい解析は testdata のみ**（実データは GOAL 03 まで拒否）。削除・移動・改名はしません。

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

ランチャーは既存サーバーがあれば再利用し、無ければ起動してブラウザを開きます。

## デスクトップショートカット

```bat
npm run shortcut
```

デスクトップが OneDrive 同期配下、または同名ショートカットが既にある場合は**作成を保留**します（上書きしません）。

## テスト

```bat
npm run seed:testdata
npm test
```

## 安全の要点

- 待受は `127.0.0.1` のみ（Host/Origin/CSRF 検査）
- 起動だけでは調査しない
- 実データの内容ハッシュ／画像解析は拒否（GOAL 03 まで）
- サムネは testdata のみ配信
- 削除 API は常に無効

詳細は `SAFETY.md` / `AGENTS.md` / `docs/ai-development/` を参照。
