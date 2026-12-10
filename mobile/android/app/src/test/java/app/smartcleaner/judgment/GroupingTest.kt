package app.smartcleaner.judgment

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class GroupingTest {
    private val shaA = "ab".repeat(32)
    private val shaB = "cd".repeat(32)

    @Test
    fun aHashFixtureMatchesWindows() {
        val width = 8
        val height = 8
        val rgb = IntArray(width * height * 3)
        for (y in 0 until height) {
            for (x in 0 until width) {
                val i = (y * width + x) * 3
                val on = x < 4
                rgb[i] = if (on) 200 else 10
                rgb[i + 1] = if (on) 20 else 180
                rgb[i + 2] = if (on) 20 else 30
            }
        }
        assertEquals("0f0f0f0f0f0f0f0f", AHash.aHashFromRgb(rgb, width, height))
        assertEquals("330", AHash.meanColorBucket(rgb))
    }

    @Test
    fun exactGroupKeepsShorterNameAndUnknownSizeStaysUnknown() {
        val report = Grouping.groupFindings(
            listOf(
                Fact("long", "holiday-copy.jpg", size = 10, sha256 = shaA),
                Fact("short", "a.jpg", size = 10, sha256 = shaA),
                Fact("unk", "b.jpg", size = null, sha256 = shaB),
                Fact("unk2", "c.jpg", size = 4, sha256 = shaB),
            ),
        )
        assertEquals(2, report.exact.size)
        val named = report.exact.first { it.sha256 == shaA }
        assertEquals("short", named.keepId)
        assertEquals(10L, named.theoreticalExtraBytes)
        assertEquals(true, named.copySuspect)
        assertNull(report.exact.first { it.sha256 == shaB }.theoreticalExtraBytes)
    }

    @Test
    fun similarPhotosStayPairs() {
        val base = { id: String, name: String, sha: String, hash: String ->
            Fact(id, name, sha256 = sha, ahash = hash, colorBucket = "330", width = 100, height = 100, kind = "image")
        }
        val report = Grouping.groupFindings(
            listOf(
                base("a", "a.jpg", "aa".repeat(32), "0000000000000000"),
                base("b", "b.jpg", "bb".repeat(32), "000000000000001f"),
                base("c", "c.jpg", "cc".repeat(32), "00000000000003ff"),
            ),
        )
        assertEquals(0, report.exact.size)
        val pairs = report.similar.map { it.a to it.b }.sortedBy { it.first + it.second }
        assertEquals(listOf("a" to "b", "b" to "c"), pairs)
    }

    @Test
    fun oneThousandFactsStillGroupAcrossTheWholeList() {
        val shared = "ab".repeat(32)
        val files = (0 until 1000).map { index ->
            val sha = if (index < 2) shared else index.toString(16).padStart(64, '0')
            Fact(index.toString(), if (index == 0) "a.jpg" else "file-$index.jpg", size = 10, sha256 = sha)
        }
        val report = Grouping.groupFindings(files)
        val exact = report.exact.filter { it.sha256 == shared }
        assertEquals(1, exact.size)
        assertEquals("0", exact[0].keepId)
        assertEquals(10L, exact[0].theoreticalExtraBytes)
    }

    @Test
    fun distantSizesAreNotSimilar() {
        val report = Grouping.groupFindings(
            listOf(
                Fact("a", "a.jpg", sha256 = "aa".repeat(32), ahash = "0000000000000000", colorBucket = "100", width = 100, height = 100, kind = "image"),
                Fact("b", "b.jpg", sha256 = "bb".repeat(32), ahash = "0000000000000000", colorBucket = "100", width = 200, height = 200, kind = "image"),
            ),
        )
        assertEquals(0, report.similar.size)
    }
}
