import Combine
import Photos
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

struct HomeView: View {
    @AppStorage("scc-text-size") private var textSize = "standard"
    @AppStorage("scc-help-seen") private var helpSeen = false
    @AppStorage("scc-history") private var historyRaw = ""
    @State private var step = "home"
    @State private var notice = ""
    @State private var mode = ""
    @State private var assetIds: [String] = []
    @State private var fileURLs: [URL] = []
    @State private var facts: [PhoneFact] = []
    @State private var pendingCount = 0
    @State private var capped = false
    @State private var done = 0
    @State private var busy = false
    @State private var scanId = 0
    @State private var started = Date()
    @State private var showPicker = false
    @State private var showFiles = false
    @State private var tick = 0

    private var scale: DynamicTypeSize {
        switch textSize {
        case "large": return .xxxLarge
        case "xlarge": return .accessibility2
        default: return .xLarge
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text("Smart Cleaner").font(.title.bold())
                Text("かんたん写真・ファイル整理")
                content
            }
            .padding(20)
            .frame(maxWidth: 900, alignment: .leading)
        }
        .background(Color(red: 0.956, green: 0.969, blue: 0.984))
        .dynamicTypeSize(scale)
        .sheet(isPresented: $showPicker) {
            LibraryPicker { ids in
                assetIds = ids
                pendingCount = ids.count
                capped = false
                mode = "picker"
                notice = ids.isEmpty ? "写真の識別ができないため、取得しませんでした。許可を確認して、もう一度選んでください。" : ""
                if !ids.isEmpty { step = "confirm" }
            }
        }
        .fileImporter(isPresented: $showFiles, allowedContentTypes: [.folder, .item], allowsMultipleSelection: true) { result in
            switch result {
            case .success(let urls):
                fileURLs = urls
                pendingCount = urls.count
                mode = "files"
                notice = ""
                step = "confirm"
            case .failure:
                notice = "このフォルダを調べられませんでした。別の場所を選んでください。写真やファイルは変更していません。"
            }
        }
        .onReceive(Timer.publish(every: 1, on: .main, in: .common).autoconnect()) { _ in
            if step == "progress" { tick += 1 }
        }
    }

    @ViewBuilder private var content: some View {
        switch step {
        case "photos": photoChoice
        case "confirm": confirm
        case "progress": progress
        case "results": results
        case "cloud": cloud
        case "settings": settings
        case "history": history
        case "help": helpPage
        default: home
        }
    }

    private var home: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("何を調べますか？").font(.largeTitle.bold())
            if !helpSeen { helpCard }
            if !notice.isEmpty { Text(notice).font(.title3) }
            actionButton("写真・動画を調べる", id: "home-photos") { step = "photos" }
            actionButton("フォルダ・書類を調べる", id: "home-files") { showFiles = true }
            actionButton("クラウドを調べる", id: "home-cloud") { step = "cloud" }
            actionButton("前回と同じ場所を調べる", id: "home-last", filled: false) { replay() }
            Text("調べるだけなので、写真やファイルは消えません。").font(.title3)
            HStack {
                Button("調査履歴") { step = "history" }
                Button("使い方") { step = "help" }
                Button("設定") { step = "settings" }
            }
            .font(.title3)
        }
    }

    private var photoChoice: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("写真・動画を調べる").font(.largeTitle.bold())
            Text("選んだものだけを調べます。起動しただけでは調べません。").font(.title3)
            actionButton("写真を選ぶ", id: "pick-photos") { showPicker = true }
            Text("選択画面の枚数には、端末の上限があります。").font(.body)
            actionButton("許可した写真をまとめて調べる", id: "scan-library") { Task { await prepareLibrary() } }
            Text("iCloud上だけの原本は取得しません。開けなかった写真は未調査にします。").font(.body)
            Text("調べるだけなので、写真やファイルは消えません。").font(.title3)
            backHome()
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

    private var helpPage: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("使い方").font(.largeTitle.bold())
            helpCard
            Text("解析の細かい方式を選ぶ必要はありません。").font(.title3)
            backHome()
        }
    }

    private var confirm: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("この内容で調べます").font(.largeTitle.bold())
            Text("\(pendingCount)件です。").font(.title2)
            if capped { Text("1万件までです。残りは未調査です。").font(.title3) }
            if PHPhotoLibrary.authorizationStatus(for: .readWrite) == .limited && mode == "library" {
                Text("一部の写真だけが許可されています。その範囲だけ調べます。").font(.title3)
            }
            Text("調べるだけなので、写真やファイルは消えません。").font(.title3)
            if !notice.isEmpty { Text(notice).font(.title3) }
            actionButton("調べはじめる", id: "start-scan") { Task { await scan() } }
            backHome()
        }
    }

    private var progress: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("いま調べています").font(.largeTitle.bold())
            if pendingCount > 0 { Text("\(done) / \(pendingCount) 件").font(.title2) }
            Text("経過時間: \(Int(Date().timeIntervalSince(started)))秒").font(.title3)
            Text("残り時間は出しません。止まって見えても、故障とは限りません。").font(.title3)
            Text("途中の結果は、まだ保存していません。").font(.title3)
            let _ = tick
            actionButton("調査を中断する", id: "cancel-scan") {
                scanId += 1
                busy = false
                notice = "調査を中断しました。写真やファイルは変更していません。"
                step = "home"
            }
        }
    }

    private var results: some View {
        let report = PhoneJudgment.group(files: facts)
        return VStack(alignment: .leading, spacing: 12) {
            Text("結果").font(.largeTitle.bold())
            Text("写真やファイルは消していません。").font(.title3)
            if !report.unreadable.isEmpty {
                Text("調べられなかったものが\(report.unreadable.count)件あります。クラウド上だけの場合は取得していません。").font(.title3)
            }
            if report.exactKeep.isEmpty && report.unreadable.isEmpty {
                Text("同じファイルは見つかりませんでした。").font(.title2)
            } else if report.exactKeep.isEmpty {
                Text("同じファイルとは確定できませんでした。").font(.title2)
            } else {
                Text("完全に同じファイル \(report.exactKeep.count)組").font(.title2.bold())
                Text("重なっている分は目安です。まだ消していません。").font(.title3)
            }
            if !report.similar.isEmpty {
                Text("似ている写真 \(report.similar.count)組。参考です。消してよい量ではありません。").font(.title3)
            }
            if report.similarSkipped {
                Text("件数が多いので、見た目の近い写真は今回は確定しません。").font(.title3)
            }
            if !report.large.isEmpty {
                Text("容量が大きい動画・ファイル").font(.title3.bold())
                ForEach(Array(report.large.enumerated()), id: \.offset) { _, item in
                    Text(item.name).font(.body)
                }
            }
            Text("仕事の資料かどうかは分かりません。消す対象にはしません。").font(.title3)
            backHome()
        }
    }

    private var cloud: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("クラウドを調べる").font(.largeTitle.bold())
            Text("ワンドライブ：まだ使えません").font(.title3)
            Text("Googleドライブ：未接続").font(.title3)
            Text("Googleフォト：まだ使えません").font(.title3)
            Text("iCloud上だけの原本は取得しません。").font(.title3)
            backHome()
        }
    }

    private var settings: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("設定").font(.largeTitle.bold())
            Picker("文字の大きさ", selection: $textSize) {
                Text("標準").tag("standard")
                Text("大きい").tag("large")
                Text("特大").tag("xlarge")
            }
            .accessibilityIdentifier("text-size")
            Text("この端末に保存します。写真やファイルを消す機能はありません。").font(.title3)
            backHome()
        }
    }

    private var history: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("調査履歴").font(.largeTitle.bold())
            if historyRaw.isEmpty {
                Text("まだ調査履歴はありません。").font(.title3)
            } else {
                ForEach(historyRaw.split(separator: "\n").prefix(20), id: \.self) { line in
                    Text(String(line)).font(.title3)
                }
            }
            backHome()
        }
    }

    private func actionButton(_ title: String, id: String, filled: Bool = true, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title).font(.title2.bold()).frame(maxWidth: .infinity, minHeight: filled ? 72 : 64)
        }
        .buttonStyle(.borderedProminent)
        .tint(filled ? Color(red: 0.114, green: 0.306, blue: 0.537) : .gray)
        .accessibilityIdentifier(id)
    }

    private func backHome() -> some View {
        Button("ホームへ戻る") { step = "home" }
            .font(.title2)
            .frame(maxWidth: .infinity, minHeight: 64)
            .accessibilityIdentifier("home-back")
    }

    private func replay() {
        notice = "前回の場所はもう一度選び直してください。写真やファイルは変更していません。"
    }

    private func prepareLibrary() async {
        let status = await PHPhotoLibrary.requestAuthorization(for: .readWrite)
        guard status == .authorized || status == .limited else {
            notice = "写真を調べる許可が必要です。設定で許可してから、もう一度お試しください。写真やファイルは変更していません。"
            return
        }
        let fetch = PHAsset.fetchAssets(with: PHFetchOptions())
        pendingCount = min(fetch.count, PhotoScan.maxItems)
        capped = fetch.count > PhotoScan.maxItems
        mode = "library"
        assetIds = []
        notice = status == .limited ? "一部の写真だけが許可されています。" : ""
        step = "confirm"
    }

    private func scan() async {
        scanId += 1
        let id = scanId
        busy = true
        started = Date()
        done = 0
        step = "progress"
        var found: [PhoneFact] = []
        if mode == "files" {
            let batch = FileScan.collect(urls: fileURLs) { scanId != id }
            if scanId != id { return }
            if batch.failedAll {
                notice = "このフォルダを調べられませんでした。別の場所を選んでください。写真やファイルは変更していません。"
                busy = false
                step = "home"
                return
            }
            found = batch.facts
            capped = batch.capped
            done = found.count
        } else if mode == "picker" {
            for assetId in assetIds {
                if scanId != id { return }
                let fetch = PHAsset.fetchAssets(withLocalIdentifiers: [assetId], options: nil)
                if let asset = fetch.firstObject {
                    found.append(await PhotoScan.hash(asset: asset))
                } else {
                    found.append(PhoneFact(id: assetId, name: "写真", size: nil, sha256: nil, readable: false))
                }
                done = found.count
            }
        } else {
            let fetch = PHAsset.fetchAssets(with: PHFetchOptions())
            let total = min(fetch.count, PhotoScan.maxItems)
            for index in 0..<total {
                if scanId != id { return }
                found.append(await PhotoScan.hash(asset: fetch.object(at: index)))
                done = found.count
            }
            capped = fetch.count > PhotoScan.maxItems
        }
        if scanId != id { return }
        facts = found
        let report = PhoneJudgment.group(files: found)
        remember("\(pendingCount)件　同じ\(report.exactKeep.count)組　未調査\(report.unreadable.count)件")
        busy = false
        step = "results"
    }

    private func remember(_ line: String) {
        let stamp = DateFormatter.localizedString(from: Date(), dateStyle: .short, timeStyle: .short)
        let next = "\(stamp) \(line)\n" + historyRaw
        historyRaw = next.split(separator: "\n").prefix(20).joined(separator: "\n")
    }
}

struct LibraryPicker: UIViewControllerRepresentable {
    var onDone: ([String]) -> Void

    func makeUIViewController(context: Context) -> PHPickerViewController {
        var config = PHPickerConfiguration(photoLibrary: .shared())
        config.selectionLimit = 0
        config.preferredAssetRepresentationMode = .current
        config.filter = .any(of: [.images, .videos])
        let controller = PHPickerViewController(configuration: config)
        controller.delegate = context.coordinator
        return controller
    }

    func updateUIViewController(_ uiViewController: PHPickerViewController, context: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(onDone: onDone) }

    final class Coordinator: NSObject, PHPickerViewControllerDelegate {
        let onDone: ([String]) -> Void
        init(onDone: @escaping ([String]) -> Void) { self.onDone = onDone }
        func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
            let ids = results.compactMap(\.assetIdentifier)
            picker.dismiss(animated: true)
            onDone(ids)
        }
    }
}
