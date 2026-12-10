import XCTest
@testable import SmartCleaner

final class JudgmentTests: XCTestCase {
    func testSha256OfAbc() {
        let digest = StreamHash.sha256(Data("abc".utf8))
        XCTAssertEqual(digest, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    }

    func testAHashFixture() {
        let width = 8
        let height = 8
        var rgb = [Int](repeating: 0, count: width * height * 3)
        for y in 0..<height {
            for x in 0..<width {
                let i = (y * width + x) * 3
                let on = x < 4
                rgb[i] = on ? 200 : 10
                rgb[i + 1] = on ? 20 : 180
                rgb[i + 2] = on ? 20 : 30
            }
        }
        XCTAssertEqual(PhoneAHash.aHash(rgb: rgb, width: width, height: height), "0f0f0f0f0f0f0f0f")
        XCTAssertEqual(PhoneAHash.meanColorBucket(rgb: rgb), "330")
    }

    func testExactKeepsShorterNameAndUnreadablesStayVisible() {
        let sha = String(repeating: "ab", count: 32)
        let report = PhoneJudgment.group(files: [
            PhoneFact(id: "long", name: "holiday-copy.jpg", size: 10, sha256: sha, readable: true),
            PhoneFact(id: "short", name: "a.jpg", size: 10, sha256: sha, readable: true),
            PhoneFact(id: "bad", name: "cloud.jpg", size: nil, sha256: nil, readable: false),
        ])
        XCTAssertEqual(report.exactKeep[sha], "short")
        XCTAssertEqual(report.exactExtraBytes[sha]!, 10)
        XCTAssertEqual(report.exactCopy[sha], true)
        XCTAssertEqual(report.unreadable, ["cloud.jpg"])
    }

    func testSimilarStaysPairs() {
        let base = { (id: String, sha: String, hash: String) -> PhoneFact in
            PhoneFact(id: id, name: "\(id).jpg", size: 10, sha256: sha, readable: true, kind: "image", ahash: hash, colorBucket: "330", width: 100, height: 100)
        }
        let report = PhoneJudgment.group(files: [
            base("a", String(repeating: "aa", count: 32), "0000000000000000"),
            base("b", String(repeating: "bb", count: 32), "000000000000001f"),
            base("c", String(repeating: "cc", count: 32), "00000000000003ff"),
        ])
        XCTAssertTrue(report.exactKeep.isEmpty)
        let pairs = report.similar.map { [$0.a, $0.b] }.sorted { $0[0] < $1[0] }
        XCTAssertEqual(pairs, [["a", "b"], ["b", "c"]])
    }
}
