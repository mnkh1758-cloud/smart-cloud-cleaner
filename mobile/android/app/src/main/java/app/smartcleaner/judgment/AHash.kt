package app.smartcleaner.judgment

import kotlin.math.floor
import kotlin.math.min

object AHash {
    fun aHashFromRgb(rgb: IntArray, width: Int, height: Int): String {
        val samples = DoubleArray(64)
        for (ty in 0 until 8) {
            for (tx in 0 until 8) {
                val x0 = (tx * width) / 8
                var x1 = ((tx + 1) * width) / 8
                if (x1 < x0 + 1) x1 = x0 + 1
                val y0 = (ty * height) / 8
                var y1 = ((ty + 1) * height) / 8
                if (y1 < y0 + 1) y1 = y0 + 1
                var sum = 0.0
                var n = 0
                for (y in y0 until y1) {
                    for (x in x0 until x1) {
                        sum += grayAt(rgb, width, x, y)
                        n += 1
                    }
                }
                samples[ty * 8 + tx] = if (n > 0) sum / n else 0.0
            }
        }
        var avg = 0.0
        for (sample in samples) avg += sample
        avg /= 64.0
        var bits = 0L
        for (i in 0 until 64) {
            if (samples[i] >= avg) bits = bits or (1L shl (63 - i))
        }
        return java.lang.Long.toUnsignedString(bits, 16).padStart(16, '0')
    }

    fun meanColorBucket(rgb: IntArray): String {
        val n = rgb.size / 3
        if (n <= 0) return "000"
        var r = 0.0
        var g = 0.0
        var b = 0.0
        for (i in 0 until n) {
            r += rgb[i * 3]
            g += rgb[i * 3 + 1]
            b += rgb[i * 3 + 2]
        }
        fun q(v: Double) = min(7, floor(v / n / 32.0).toInt())
        return "${q(r)}${q(g)}${q(b)}"
    }

    fun hammingHex64(a: String, b: String): Int {
        val x = java.lang.Long.parseUnsignedLong(a, 16) xor java.lang.Long.parseUnsignedLong(b, 16)
        return java.lang.Long.bitCount(x)
    }

    private fun grayAt(rgb: IntArray, width: Int, x: Int, y: Int): Double {
        val i = (y * width + x) * 3
        return (rgb[i] * 299.0 + rgb[i + 1] * 587.0 + rgb[i + 2] * 114.0) / 1000.0
    }
}
