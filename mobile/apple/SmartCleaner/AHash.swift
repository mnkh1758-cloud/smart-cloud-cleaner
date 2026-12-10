import Foundation

enum PhoneAHash {
    static func aHash(rgb: [Int], width: Int, height: Int) -> String {
        var samples = [Double](repeating: 0, count: 64)
        for ty in 0..<8 {
            for tx in 0..<8 {
                let x0 = (tx * width) / 8
                var x1 = ((tx + 1) * width) / 8
                if x1 < x0 + 1 { x1 = x0 + 1 }
                let y0 = (ty * height) / 8
                var y1 = ((ty + 1) * height) / 8
                if y1 < y0 + 1 { y1 = y0 + 1 }
                var sum = 0.0
                var n = 0
                for y in y0..<y1 {
                    for x in x0..<x1 {
                        sum += gray(rgb, width, x, y)
                        n += 1
                    }
                }
                samples[ty * 8 + tx] = n > 0 ? sum / Double(n) : 0
            }
        }
        let avg = samples.reduce(0, +) / 64
        var bits: UInt64 = 0
        for i in 0..<64 where samples[i] >= avg {
            bits |= 1 << UInt64(63 - i)
        }
        return String(format: "%016llx", bits)
    }

    static func meanColorBucket(rgb: [Int]) -> String {
        let n = rgb.count / 3
        if n <= 0 { return "000" }
        var r = 0.0
        var g = 0.0
        var b = 0.0
        for i in 0..<n {
            r += Double(rgb[i * 3])
            g += Double(rgb[i * 3 + 1])
            b += Double(rgb[i * 3 + 2])
        }
        func q(_ v: Double) -> Int { min(7, Int(floor(v / Double(n) / 32))) }
        return "\(q(r))\(q(g))\(q(b))"
    }

    static func hamming(_ a: String, _ b: String) -> Int {
        let left = UInt64(a, radix: 16) ?? 0
        let right = UInt64(b, radix: 16) ?? 0
        return (left ^ right).nonzeroBitCount
    }

    private static func gray(_ rgb: [Int], _ width: Int, _ x: Int, _ y: Int) -> Double {
        let i = (y * width + x) * 3
        return (Double(rgb[i]) * 299 + Double(rgb[i + 1]) * 587 + Double(rgb[i + 2]) * 114) / 1000
    }
}
