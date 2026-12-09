# 更新・アンインストール（GOAL 06 DESKTOP）

## インストール先

| 用途 | パス |
|------|------|
| プログラム | `%LOCALAPPDATA%\Programs\SmartCleaner` |
| ユーザーデータ（DB/logs/reports） | `%LOCALAPPDATA%\SmartCleaner` |
| 開発用チェックアウト（触らない） | `%LOCALAPPDATA%\SmartCloudCleaner` |

インストーラは開発用フォルダへの上書きを拒否します。

## 起動

`scripts\SmartCleaner.vbs`（同梱 Node `runtime\node.exe`）。  
先に内部サーバーを起動し、Microsoft Edge のアプリモードで URL 欄のない画面を開く。  
画面を閉じると、その起動で上げたサーバーだけを止める。  
別インスタンスが 8787 を使っているときはポートをずらす。開発版と配布版はデータを共有しない。

## 更新

1. Smart Cleaner を終了
2. 新しい `SmartCleaner_Setup.exe` と `SmartCleaner-payload.zip` を同じフォルダに置き実行
3. プログラムは上書き、データ（`%LOCALAPPDATA%\SmartCleaner`）は保持

## アンインストール

1. アプリを終了
2. インストール先の `UNINSTALL.txt` / `Uninstall.ps1` を実行
3. データ削除は確認プロンプト後のみ
4. 開発用 `SmartCloudCleaner` は削除しません

## 署名

本リリースの Setup.exe は**コード署名なし**（SmartScreen 警告の可能性）。購入署名はスコープ外。

## 実データ整理

出荷状態では実データ整理は**無効**（testdata 隔離のみ）。GOAL 06 CLEAN の実整理は別承認。
