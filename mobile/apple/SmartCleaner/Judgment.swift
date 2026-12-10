import Foundation

struct PhoneFact {
    var id: String
    var name: String
    var size: Int64?
    var sha256: String?
    var readable: Bool
}

struct PhoneReport {
    var exactKeep: [String: String]
    var exactExtraBytes: [String: Int64?]
    var unreadable: [String]
}

enum PhoneJudgment {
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
        for (sha, members) in bySha where members.count >= 2 {
            let chosen = members.sorted {
                if $0.name.count != $1.name.count { return $0.name.count < $1.name.count }
                return $0.name < $1.name
            }[0]
            keep[sha] = chosen.id
            if members.contains(where: { $0.size == nil }) {
                extra[sha] = nil
            } else {
                let sum = members.reduce(Int64(0)) { $0 + ($1.size ?? 0) }
                extra[sha] = sum - (chosen.size ?? 0)
            }
        }
        return PhoneReport(exactKeep: keep, exactExtraBytes: extra, unreadable: unreadable)
    }
}
