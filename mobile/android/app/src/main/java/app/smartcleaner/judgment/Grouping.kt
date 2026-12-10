package app.smartcleaner.judgment

data class Fact(
    val id: String,
    val name: String,
    val size: Long? = null,
    val sha256: String? = null,
    val ahash: String? = null,
    val colorBucket: String? = null,
    val width: Int? = null,
    val height: Int? = null,
    val pixelSha256: String? = null,
    val readable: Boolean = true,
    val kind: String = "file",
)

data class ExactGroup(
    val sha256: String,
    val keepId: String,
    val memberIds: List<String>,
    val theoreticalExtraBytes: Long?,
    val copySuspect: Boolean,
)

data class VisualGroup(
    val pixelSha256: String,
    val memberIds: List<String>,
    val referenceBytes: Long?,
)

data class SimilarPair(val a: String, val b: String, val distance: Int)

data class LargeItem(val id: String, val name: String, val size: Long, val kind: String)

data class Unreadable(val id: String, val name: String)

data class Report(
    val exact: List<ExactGroup>,
    val visual: List<VisualGroup>,
    val similar: List<SimilarPair>,
    val large: List<LargeItem>,
    val unreadable: List<Unreadable>,
)

object Grouping {
    const val AHASH_THRESHOLD = 5
    const val DIM_TOLERANCE = 0.1
    const val NEIGHBOR_LIMIT = 32
    const val LARGE_BYTES = 50L * 1024L * 1024L

    fun groupFindings(files: List<Fact>): Report {
        val unreadable = ArrayList<Unreadable>()
        val usable = ArrayList<Fact>()
        for (raw in files) {
            if (!raw.readable) unreadable.add(Unreadable(raw.id, raw.name))
            else usable.add(raw)
        }

        val exact = ArrayList<ExactGroup>()
        for ((sha, members) in usable.filter { shaOk(it.sha256) != null }.groupBy { shaOk(it.sha256)!! }) {
            if (members.size < 2) continue
            val keep = members.sortedWith(compareBy<Fact> { it.name.length }.thenBy { it.name }.thenBy { it.id }).first()
            val known = members.all { it.size != null }
            val extra = if (known) members.sumOf { it.size!! } - keep.size!! else null
            exact.add(
                ExactGroup(
                    sha256 = sha,
                    keepId = keep.id,
                    memberIds = members.map { it.id },
                    theoreticalExtraBytes = extra,
                    copySuspect = members.any { Names.copySuspect(it.name) },
                ),
            )
        }

        val visual = ArrayList<VisualGroup>()
        for ((pixel, members) in usable.filter { shaOk(it.pixelSha256) != null }.groupBy { shaOk(it.pixelSha256)!! }) {
            if (members.size < 2) continue
            val shas = members.mapNotNull { shaOk(it.sha256) }.toSet()
            if (shas.size == 1 && members.all { shaOk(it.sha256) != null }) continue
            val known = members.all { it.size != null }
            val reference = if (known) members.sumOf { it.size!! } - members.maxOf { it.size!! } else null
            visual.add(VisualGroup(pixel, members.map { it.id }, reference))
        }

        val indexed = usable.filter { hash16(it.ahash) != null && it.colorBucket != null && (it.width ?: 0) > 0 && (it.height ?: 0) > 0 }
        val buckets = HashMap<String, MutableList<Fact>>()
        for (file in indexed) {
            for (key in neighborKeys(file)) buckets.getOrPut(key) { ArrayList() }.add(file)
        }
        val similar = ArrayList<SimilarPair>()
        val seen = HashSet<String>()
        for (file in indexed) {
            val cand = LinkedHashMap<String, Fact>()
            for (key in neighborKeys(file)) {
                for (other in buckets[key].orEmpty()) {
                    if (other.id <= file.id) continue
                    cand.putIfAbsent(other.id, other)
                }
            }
            val sorted = cand.values.sortedWith(
                compareBy<Fact> { hamming(file.ahash!!, it.ahash!!) }.thenBy { it.id },
            )
            var compared = 0
            for (other in sorted) {
                if (compared >= NEIGHBOR_LIMIT) break
                compared += 1
                val aSha = shaOk(file.sha256)
                val bSha = shaOk(other.sha256)
                if (aSha != null && aSha == bSha) continue
                val aPixel = shaOk(file.pixelSha256)
                val bPixel = shaOk(other.pixelSha256)
                if (aPixel != null && aPixel == bPixel) continue
                if (!dimsCompatible(file, other)) continue
                val distance = hamming(file.ahash!!, other.ahash!!)
                if (distance > AHASH_THRESHOLD) continue
                val pairKey = "${file.id}:${other.id}"
                if (!seen.add(pairKey)) continue
                similar.add(SimilarPair(file.id, other.id, distance))
            }
        }

        val large = usable
            .filter { it.size != null && (it.kind == "video" || it.size >= LARGE_BYTES) }
            .sortedByDescending { it.size }
            .take(8)
            .map { LargeItem(it.id, it.name, it.size!!, it.kind) }

        return Report(exact, visual, similar, large, unreadable)
    }

    private fun shaOk(value: String?): String? {
        val s = value?.trim()?.lowercase() ?: return null
        return if (Regex("^[0-9a-f]{64}$").matches(s)) s else null
    }

    private fun hash16(value: String?): String? {
        val s = value?.trim()?.lowercase() ?: return null
        return if (Regex("^[0-9a-f]{16}$").matches(s)) s else null
    }

    private fun hamming(a: String, b: String) = AHash.hammingHex64(hash16(a) ?: a, hash16(b) ?: b)

    private fun dimsCompatible(a: Fact, b: Fact): Boolean {
        val aw = a.width ?: return false
        val ah = a.height ?: return false
        val bw = b.width ?: return false
        val bh = b.height ?: return false
        if (aw <= 0 || ah <= 0 || bw <= 0 || bh <= 0) return false
        val wr = kotlin.math.abs(aw - bw).toDouble() / maxOf(aw, bw)
        val hr = kotlin.math.abs(ah - bh).toDouble() / maxOf(ah, bh)
        return wr <= DIM_TOLERANCE && hr <= DIM_TOLERANCE
    }

    private fun neighborKeys(file: Fact): List<String> {
        val hash = hash16(file.ahash) ?: return emptyList()
        val prefix = hash.substring(0, 4)
        val last = prefix[3].digitToInt(16)
        val keys = ArrayList<String>()
        keys.add("${file.colorBucket}|$prefix")
        if (last > 0) keys.add("${file.colorBucket}|${prefix.substring(0, 3)}${(last - 1).toString(16)}")
        if (last < 15) keys.add("${file.colorBucket}|${prefix.substring(0, 3)}${(last + 1).toString(16)}")
        return keys
    }
}
