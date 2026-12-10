# Apple版（iPhone / iPad）

Xcode プロジェクトは `SmartCleaner.xcodeproj` です。表示名は Smart Cleaner、Bundle ID は `app.smartcleaner.ios`、対象は iOS 17 以上の iPhone と iPad です。

写真は、利用者が選んだものか、許可したライブラリだけを調べます。iCloud 上だけの原本は `isNetworkAccessAllowed = false` で取得せず、開けなかったものは未調査にします。フォルダは、利用者が選んだ場所だけを読みます。クラウド上にあって端末に無いファイルはダウンロードしません。

この開発機には Mac がありません。ビルドは公開リポジトリの標準 macOS ランナー（無料）で、シミュレーター向けに行います。2026-12-10 の実行は成功しています（Xcode 16.4、iPhone 16 Pro、iPad Pro 11-inch (M4)、署名なし）。この成果物は iPhone 本体にはインストールできません。

実機に入れるには、Apple Developer Program（年額 99 米ドル）か、本人の Mac と無料の Apple アカウントによる開発用インストールが必要です。パスワードや鍵はリポジトリに置きません。
