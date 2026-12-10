import CryptoKit
import Photos
import UIKit

enum PhotoScan {
    static let maxItems = 10_000
    static let retainLimit = 8 * 1024 * 1024

    static func hash(asset: PHAsset) async -> PhoneFact {
        let resources = PHAssetResource.assetResources(for: asset)
        let hasAdjustment = resources.contains { $0.type == .adjustmentData }
        let isLive = asset.mediaSubtypes.contains(.photoLive)
        let chosen: PHAssetResource?
        if asset.mediaType == .video {
            chosen = resources.first { $0.type == .video }
        } else {
            chosen = resources.first { $0.type == .fullSizePhoto } ?? resources.first { $0.type == .photo }
        }
        guard let resource = chosen else {
            return PhoneFact(id: asset.localIdentifier, name: "名前のない写真", size: nil, sha256: nil, readable: false)
        }
        var note = ""
        if isLive { note = "Live Photosの動画部分は、別のファイルとして数えていません。" }
        if hasAdjustment && resource.type == .photo { note = "編集後の写真です。原本そのものとは限りません。" }
        let options = PHAssetResourceRequestOptions()
        options.isNetworkAccessAllowed = false
        let box = HashBox()
        let failed: Bool = await withCheckedContinuation { continuation in
            PHAssetResourceManager.default().requestData(for: resource, options: options) { chunk in
                box.add(chunk)
            } completionHandler: { error in
                continuation.resume(returning: error != nil)
            }
        }
        let name = resource.originalFilename
        if failed {
            return PhoneFact(id: asset.localIdentifier, name: name, size: nil, sha256: nil, readable: false, note: "クラウド上にあるか、開けなかったため調べていません。")
        }
        let kind = asset.mediaType == .video ? "video" : "image"
        var ahash: String?
        var bucket: String?
        var width: Int?
        var height: Int?
        if kind == "image", let data = box.keptData() {
            if let features = imageFeatures(data) {
                ahash = features.0
                bucket = features.1
                width = features.2
                height = features.3
            }
        }
        return PhoneFact(
            id: asset.localIdentifier,
            name: name,
            size: box.count,
            sha256: box.digest(),
            readable: true,
            kind: kind,
            ahash: ahash,
            colorBucket: bucket,
            width: width,
            height: height,
            note: note
        )
    }

    private static func imageFeatures(_ data: Data) -> (String, String, Int, Int)? {
        guard let image = UIImage(data: data), let cg = image.cgImage else { return nil }
        let sourceWidth = cg.width
        let sourceHeight = cg.height
        if sourceWidth <= 0 || sourceHeight <= 0 { return nil }
        let maxSide = 64
        let scale = min(1, Double(maxSide) / Double(max(sourceWidth, sourceHeight)))
        let tw = max(1, Int((Double(sourceWidth) * scale).rounded(.down)))
        let th = max(1, Int((Double(sourceHeight) * scale).rounded(.down)))
        let bytesPerRow = tw * 4
        guard let context = CGContext(
            data: nil,
            width: tw,
            height: th,
            bitsPerComponent: 8,
            bytesPerRow: bytesPerRow,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return nil }
        context.draw(cg, in: CGRect(x: 0, y: 0, width: tw, height: th))
        guard let pointer = context.data else { return nil }
        let buffer = pointer.bindMemory(to: UInt8.self, capacity: tw * th * 4)
        var rgb = [Int](repeating: 0, count: tw * th * 3)
        for i in 0..<(tw * th) {
            rgb[i * 3] = Int(buffer[i * 4])
            rgb[i * 3 + 1] = Int(buffer[i * 4 + 1])
            rgb[i * 3 + 2] = Int(buffer[i * 4 + 2])
        }
        return (PhoneAHash.aHash(rgb: rgb, width: tw, height: th), PhoneAHash.meanColorBucket(rgb: rgb), sourceWidth, sourceHeight)
    }
}

private final class HashBox: @unchecked Sendable {
    private let lock = NSLock()
    private var hasher = SHA256()
    private var kept = Data()
    private var retain = true
    private(set) var count: Int64 = 0

    func add(_ chunk: Data) {
        lock.lock()
        hasher.update(data: chunk)
        count += Int64(chunk.count)
        if retain {
            if kept.count + chunk.count > PhotoScan.retainLimit {
                retain = false
                kept.removeAll()
            } else {
                kept.append(chunk)
            }
        }
        lock.unlock()
    }

    func digest() -> String {
        lock.lock()
        let value = hasher.finalize().map { String(format: "%02x", $0) }.joined()
        lock.unlock()
        return value
    }

    func keptData() -> Data? {
        lock.lock()
        let value = retain ? kept : nil
        lock.unlock()
        return value
    }
}
