import CryptoKit
import Foundation

struct FileBatch {
    var facts: [PhoneFact]
    var failedAll: Bool
    var capped: Bool
    var unlisted: Int
}

enum FileScan {
    static let maxItems = 10_000

    static func collect(urls: [URL], cancelled: () -> Bool) -> FileBatch {
        var facts: [PhoneFact] = []
        var capped = false
        var unlisted = 0
        var opened = 0
        for url in urls {
            if cancelled() { break }
            let started = url.startAccessingSecurityScopedResource()
            if !started {
                unlisted += 1
                facts.append(PhoneFact(id: url.path, name: url.lastPathComponent, size: nil, sha256: nil, readable: false))
                continue
            }
            defer { url.stopAccessingSecurityScopedResource() }
            opened += 1
            let values = try? url.resourceValues(forKeys: [.isDirectoryKey])
            if values?.isDirectory == true {
                let nested = walk(url, into: &facts, capped: &capped, unlisted: &unlisted, cancelled: cancelled)
                if !nested { unlisted += 1 }
            } else {
                facts.append(hashFile(url))
                if facts.count >= maxItems { capped = true }
            }
            if capped { break }
        }
        let failedAll = opened == 0 && !urls.isEmpty
        return FileBatch(facts: facts, failedAll: failedAll, capped: capped, unlisted: unlisted)
    }

    private static func walk(_ root: URL, into facts: inout [PhoneFact], capped: inout Bool, unlisted: inout Int, cancelled: () -> Bool) -> Bool {
        let keys: [URLResourceKey] = [.isUbiquitousItemKey, .ubiquitousItemDownloadingStatusKey, .fileSizeKey, .isDirectoryKey, .nameKey]
        guard let enumerator = FileManager.default.enumerator(at: root, includingPropertiesForKeys: keys, options: [.skipsHiddenFiles]) else {
            return false
        }
        while let item = enumerator.nextObject() as? URL {
            if cancelled() || facts.count >= maxItems {
                capped = facts.count >= maxItems
                break
            }
            guard let values = try? item.resourceValues(forKeys: Set(keys)) else {
                unlisted += 1
                continue
            }
            if values.isDirectory == true { continue }
            if values.isUbiquitousItem == true && values.ubiquitousItemDownloadingStatus != .current {
                facts.append(PhoneFact(id: item.path, name: item.lastPathComponent, size: nil, sha256: nil, readable: false, note: "クラウド上にあるため取得していません。"))
                continue
            }
            facts.append(hashFile(item, knownSize: values.fileSize.map(Int64.init)))
        }
        if facts.count >= maxItems { capped = true }
        return true
    }

    private static func hashFile(_ url: URL, knownSize: Int64? = nil) -> PhoneFact {
        let name = url.lastPathComponent
        do {
            let handle = try FileHandle(forReadingFrom: url)
            defer { try? handle.close() }
            var hasher = SHA256()
            var count: Int64 = 0
            while true {
                guard let chunk = try handle.read(upToCount: 1024 * 1024), !chunk.isEmpty else { break }
                hasher.update(data: chunk)
                count += Int64(chunk.count)
            }
            if let knownSize, knownSize != count {
                return PhoneFact(id: url.path, name: name, size: knownSize, sha256: nil, readable: false)
            }
            let digest = hasher.finalize().map { String(format: "%02x", $0) }.joined()
            return PhoneFact(id: url.path, name: name, size: count, sha256: digest, readable: true, kind: "file")
        } catch {
            return PhoneFact(id: url.path, name: name, size: knownSize, sha256: nil, readable: false)
        }
    }
}
