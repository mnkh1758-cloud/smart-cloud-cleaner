# Smart Cleaner — ロードマップ

一つの製品、一つのリポジトリ。Windows 版を作り直さない。Apple / Android の本格実装は承認まで開始しない。

## 完了

| 単位 | 内容 | 結果 |
|------|------|------|
| GOAL 05 | 同梱 Node + Setup.exe | PASS |
| GOAL 06 LIVE | Drive 読み取り専用、横断比較、かんたん UI、DPAPI | PASS |
| GOAL 06 DESKTOP | 専用ウィンドウ、起動時の接続拒否を利用者が踏まない、配布更新 | 今回 |

## 共通にするもの

判定仕様とテストデータは OS が違っても同じ結果を目指す。

- そのまま使える: ファイル名正規化、コピー連番、SHA-256 とピクセルと類似の分類ルール、容量の分け方、保護と未確認と保留、残す候補の基準、調査履歴の形、`testdata` の期待値
- 仕様だけ共通: 画像特徴量、大量処理（サイズで候補を絞る、索引、総当たりしない、途中保存）。実行コードは OS ごとに別でよい
- Windows に残す: フォルダ選択（Koffi）、Edge の専用ウィンドウ、同梱 Node、Express UI、SQLite のこの配置、DPAPI、Setup.exe、プレースホルダー判定
- クラウド: OneDrive と Google Drive は別。Google フォトは Drive と混ぜない。公式 API と権限の範囲だけ

## OS ごとの違い

ファイル選択、写真ライブラリ、権限、認証の保存、ウィンドウ、インストール、削除と復元は OS 固有。取得できない項目は推測して表示しない。

## GOAL 07-A Apple（未着手）

候補は Swift / SwiftUI と PhotoKit。写真ライブラリ、HEIC、Live Photos、iCloud 上だけの原本を誤って取得しないことを優先する。Node サーバーや Edge ウィンドウは iPhone では使わない。

開始条件: 利用者の承認。Mac またはクラウド Mac、Apple Developer Program（有料）、署名、TestFlight または App Store は別承認。今回は未加入・未購入。

工程: A 技術と配布の確定 → B 読み取り専用 → C 共通判定 → D 日本語 UI → E 性能 → F 実機と署名 → G 整理はさらに別承認。

## GOAL 07-B Android（未着手）

候補は Kotlin。Photo Picker、MediaStore、Storage Access Framework。全ストレージ権限は最初から要求しない。Apple 版で確定した判定仕様とテストデータを再利用し、同じ機能を理由なく書き直さない。Flutter や React Native は今回導入しない。

開始条件: 利用者の承認。Google Play 開発者登録（有料）と公開は別承認。今回は未契約。

## GOAL 07-C クラウド拡張（未着手）

Google フォトは Google Drive と別サービス。Photos Picker 等の公式手段を確認してから。無断のアップロード、ダウンロード、移行はしない。

## GOAL 06 CLEAN（未着手）

読み取り専用の確認が済んでから。完全一致でも役割が不明なら保留。類似や名前一致だけの一括削除はしない。実ファイル操作は対象と復元方法を示した別承認。

## 操作性（Windows かんたん画面。Apple / Android もこの意味を引き継ぐ）

ホームは「写真・動画を調べる」「フォルダ・書類を調べる」「クラウドを調べる」の3つ。手順は、場所を選ぶ、確認して調べる、結果を見る。解析方式は利用者に選ばせない。文字の大きさは標準・大きい・特大をこの端末に保存する。似ている写真の容量は消してよい量と表示しない。実整理は無効のまま。Apple / Android の画面そのものは、それぞれの端末向けに別に作る。Android は `mobile/android`。Apple のソースは `mobile/apple` にあり、Mac が無い間はビルドしない。

## 今回やらないこと

Windows 解析エンジンの作り直し、フォルダの大移動、リポジトリ分割、実フォルダ調査、実 OAuth、コード署名やストア登録の購入、開発機の再起動、実整理。
