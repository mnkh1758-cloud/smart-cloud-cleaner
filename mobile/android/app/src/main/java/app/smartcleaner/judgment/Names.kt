package app.smartcleaner.judgment

import java.text.Normalizer

object Names {
    private val copySuffix = Regex(
        """(?:\s*[(\uFF08]\s*\d+\s*[)\uFF09]|\s*[-_ ]\s*(?:コピー|copy)(?:\s*\d+)?|\s*_copy(?:\s*\d+)?)$""",
        RegexOption.IGNORE_CASE,
    )

    fun copySuspect(original: String): Boolean {
        var name = Normalizer.normalize(original, Normalizer.Form.NFKC)
        name = buildString(name.length) {
            for (ch in name) {
                append(if (ch.code in 0xFF01..0xFF5E) (ch.code - 0xFEE0).toChar() else ch)
            }
        }
        name = name.replace('\u3000', ' ').replace(Regex("[ \\t\\u000c\\u000b]+"), " ").trim()
        val match = Regex("""^(.*?)(\.[^.]+)?$""").find(name)
        var stem = match?.groupValues?.get(1) ?: name
        var suspect = false
        while (copySuffix.containsMatchIn(stem)) {
            suspect = true
            stem = copySuffix.replace(stem, "").trim()
        }
        return suspect
    }
}
