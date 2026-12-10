import SwiftUI
import PhotosUI
import CryptoKit

struct HomeView: View {
    @AppStorage("scc-text-size") private var textSize = "standard"
    @AppStorage("scc-help-seen") private var helpSeen = false
    @State private var picks: [PhotosPickerItem] = []
    @State private var step = "home"
    @State private var notice = ""
    @State private var names: [String] = []
    @State private var digests: [(name: String, sha: String, size: Int)] = []
    @State private var busy = false
    @State private var scanId = 0
    @State private var started = Date()

    private var scale: CGFloat {
        switch textSize {
        case "large": return 1.15
        case "xlarge": return 1.35
        default: return 1
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text("Smart Cleaner").font(.title.bold())
                Text("かんたん写真・ファイル整理").font(.body)
                content
            }
            .padding(20)
            .frame(maxWidth: 720, alignment: .leading)
        }
        .background(Color(red: 0.956, green: 0.969, blue: 0.984))
        .dynamicTypeSize(scale > 1.2 ? .accessibility2 : (scale > 1 ? .xxxLarge : .xLarge))
    }

    @ViewBuilder private var content: some View {
        switch step {
        case "confirm": confirm
        case "progress": progress
        case "results": results
        case "cloud": cloud
        case "settings": settings
        default: home
        }
    }

    private var home: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("何を調べますか？").font(.largeTitle.bold())
            if !helpSeen {
                helpCard
            }
            if !notice.isEmpty { Text(notice).font(.title3) }
            PhotosPicker(selection: $picks, maxSelectionCount: 100, matching: .any(of: [.images, .videos])) {
                Label("写真・動画を調べる", systemImage: "photo")
                    .font(.title2.bold())
                    .frame(maxWidth: .infinity, minHeight: 72)
            }
            .buttonStyle(.borderedProminent)
            .onChange(of: picks) { _, items in
                names = []
                notice = items.isEmpty ? "写真が選ばれませんでした。もう一度選んでください。" : ""
                if !items.isEmpty { step = "confirm" }
            }
            Button("フォルダ・書類を調べる") { notice = "このソースでは、写真の選択までです。フォルダ選択は Mac でビルドしたあとに確認します。" }
                .frame(maxWidth: .infinity, minHeight: 64)
            Button("クラウドを調べる") { step = "cloud" }
                .frame(maxWidth: .infinity, minHeight: 64)
            Text("調べるだけなので、写真やファイルは消えません。")
                .font(.title3)
            HStack {
                Button("使い方") { helpSeen = false }
                Button("設定") { step = "settings" }
            }
            .font(.title3)
        }
    }

    private var helpCard: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("1. 調べる場所を選ぶ")
            Text("2. 確認して調べはじめる")
            Text("3. 結果を見る")
            Button("閉じる") { helpSeen = true }
        }
        .font(.title3)
    }

    private var confirm: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("この内容で調べます").font(.largeTitle.bold())
            Text("\(picks.count)件を選びました。").font(.title2)
            Text("調べるだけなので、写真やファイルは消えません。").font(.title3)
            Button("調べはじめる") { Task { await scan() } }
                .font(.title2.bold())
                .frame(maxWidth: .infinity, minHeight: 72)
            Button("ホームへ戻る") { step = "home" }
                .frame(maxWidth: .infinity, minHeight: 64)
        }
    }

    private var progress: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("いま調べています").font(.largeTitle.bold())
            if busy { ProgressView() }
            Text("経過時間: \(Int(Date().timeIntervalSince(started)))秒").font(.title3)
            Text("残り時間は出しません。").font(.title3)
            Button("調査を中断する") {
                scanId += 1
                busy = false
                notice = "調査を中断しました。写真やファイルは変更していません。"
                step = "home"
            }
            .frame(maxWidth: .infinity, minHeight: 72)
        }
    }

    private var results: some View {
        let report = PhoneJudgment.group(files: digests.enumerated().map { index, item in
            PhoneFact(id: "\(index)", name: item.name, size: Int64(item.size), sha256: item.sha, readable: true)
        })
        return VStack(alignment: .leading, spacing: 12) {
            Text("結果").font(.largeTitle.bold())
            Text("写真やファイルは消していません。").font(.title3)
            if report.exactKeep.isEmpty {
                Text("同じファイルは見つかりませんでした。").font(.title2)
            } else {
                Text("完全に同じファイル \(report.exactKeep.count)組").font(.title2.bold())
                Text("まだ消していません。似ている写真の判定は、このソースだけでは確定しません。").font(.title3)
            }
            Button("ホームへ戻る") { step = "home" }
                .frame(maxWidth: .infinity, minHeight: 64)
        }
    }

    private var cloud: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("クラウドを調べる").font(.largeTitle.bold())
            Text("ワンドライブ：まだ使えません")
            Text("Googleドライブ：未接続")
            Text("Googleフォト：まだ使えません")
            Text("iCloud上だけの写真は、取得できなければ調べられなかったものにします。ここでは未確認です。")
            Button("ホームへ戻る") { step = "home" }.frame(maxWidth: .infinity, minHeight: 64)
        }
        .font(.title3)
    }

    private var settings: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("設定").font(.largeTitle.bold())
            Picker("文字の大きさ", selection: $textSize) {
                Text("標準").tag("standard")
                Text("大きい").tag("large")
                Text("特大").tag("xlarge")
            }
            Text("写真やファイルを消す機能はありません。")
            Button("ホームへ戻る") { step = "home" }.frame(maxWidth: .infinity, minHeight: 64)
        }
        .font(.title3)
    }

    private func scan() async {
        scanId += 1
        let id = scanId
        busy = true
        started = Date()
        step = "progress"
        var found: [(String, String, Int)] = []
        for item in picks {
            if scanId != id { return }
            // File bytes only. A failed load stays unreadable and is not treated as a cloud download success.
            if let data = try? await item.loadTransferable(type: Data.self) {
                let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
                found.append(("写真", digest, data.count))
            }
        }
        if scanId != id { return }
        digests = found
        busy = false
        step = "results"
    }
}
