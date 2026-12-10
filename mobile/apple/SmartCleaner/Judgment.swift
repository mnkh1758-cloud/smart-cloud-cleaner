import CryptoKit
import Foundation

struct PhoneFact: Equatable {
    var id: String
    var name: String
    var size: Int64?
    var sha256: String?
    var readable: Bool
    var kind: String = "file"
    var ahash: String? = nil
    var colorBucket: String? = nil
    var width: Int? = nil
    var height: Int? = nil
    var note: String = ""
}

struct SimilarPair: Equatable {
    var a: String
    var b: String
    var distance: Int
}

struct LargeItem: Equatable {
    var name: String
    var size: Int64
}

struct PhoneReport {
    var exactKeep: [String: String]
    var exactExtraBytes: [String: Int64?]
    var exactCopy: [String: Bool]
    var similar: [SimilarPair]
    var similarSkipped: Bool
    var unreadable: [String]
    var large: [LargeItem]
}

enum StreamHash {
    static func sha256(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }
}

enum PhoneJudgment {
    static let largeBytes: Int64 = 50 * 1024 * 1024

    static func copySuspect(_ name: String) -> Bool {
        let stem = (name as NSString).deletingPathExtension
        let pattern = #"(?:[\(（]\s*\d+\s*[\)）]|[-_ ]\s*(?:コピー|copy)(?:\s*\d+)?|_copy(?:\s*\d+)?)$"#
        return stem.range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil
    }

    static func group(files: [PhoneFact]) -> PhoneReport {
        var unreadable: [String] = []
        var usable: [PhoneFact] = []
        for file in files {
            if file.readable { usable.append(file) } else { unreadable.append(file.name) }
        }
        var bySha: [String: [PhoneFact]] = [:]
        for file in usable {
            guard let sha = file.sha256, sha.count == 64 else { continue }
            bySha[sha, default: []].append(file)
        }
        var keep: [String: String] = [:]
        var extra: [String: Int64?] = [:]
        var copy: [String: Bool] = [:]
        for (sha, members) in bySha where members.count >= 2 {
            let chosen = members.sorted {
                if $0.name.count != $1.name.count { return $0.name.count < $1.name.count }
                if $0.name != $1.name { return $0.name < $1.name }
                return $0.id < $1.id
            }[0]
            keep[sha] = chosen.id
            copy[sha] = members.contains { copySuspect($0.name) }
            if members.contains(where: { $0.size == nil }) {
                extra[sha] = nil
            } else {
                extra[sha] = members.reduce(Int64(0)) { $0 + ($1.size ?? 0) } - (chosen.size ?? 0)
            }
        }
        let visual = usable.filter {
            ($0.ahash?.count == 16) && $0.colorBucket != nil && ($0.width ?? 0) > 0 && ($0.height ?? 0) > 0
        }
        var similar: [SimilarPair] = []
        var skipped = false
        if visual.count > 300 {
            skipped = true
        } else {
            for i in visual.indices {
                for j in (i + 1)..<visual.count {
                    let a = visual[i]
                    let b = visual[j]
                    if let left = a.sha256, let right = b.sha256, left == right { continue }
                    if a.colorBucket != b.colorBucket { continue }
                    guard dimensionsClose(a, b), let ah = a.ahash, let bh = b.ahash else { continue }
                    let distance = PhoneAHash.hamming(ah, bh)
                    if distance <= 5 {
                        similar.append(SimilarPair(a: a.id, b: b.id, distance: distance))
                    }
                }
            }
        }
        let large = usable
            .filter { ($0.size ?? -1) >= 0 && ($0.kind == "video" || ($0.size ?? 0) >= largeBytes) }
            .sorted { ($0.size ?? 0) > ($1.size ?? 0) }
            .prefix(8)
            .map { LargeItem(name: $0.name, size: $0.size ?? 0) }
        return PhoneReport(
            exactKeep: keep,
            exactExtraBytes: extra,
            exactCopy: copy,
            similar: similar,
            similarSkipped: skipped,
            unreadable: unreadable,
            large: large
        )
    }

    private static func dimensionsClose(_ a: PhoneFact, _ b: PhoneFact) -> Bool {
        guard let aw = a.width, let ah = a.height, let bw = b.width, let bh = b.height, aw > 0, ah > 0, bw > 0, bh > 0 else {
            return false
        }
        let wr = abs(Double(aw - bw)) / Double(max(aw, bw))
        let hr = abs(Double(ah - bh)) / Double(max(ah, bh))
        return wr <= 0.1 && hr <= 0.1
    }
}
