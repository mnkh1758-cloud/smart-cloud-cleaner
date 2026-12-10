package app.smartcleaner

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import androidx.documentfile.provider.DocumentFile
import app.smartcleaner.judgment.AHash
import app.smartcleaner.judgment.Fact
import java.io.ByteArrayOutputStream
import java.security.MessageDigest

object ScanEngine {
    const val MAX_FILES = 2000
    private const val MAX_IMAGE_BYTES = 40 * 1024 * 1024

    data class Listed(val uris: List<Uri>, val capped: Boolean)
    data class Item(val fact: Fact, val uri: Uri)

    fun listTree(context: Context, rootUri: Uri, cancelled: () -> Boolean): Listed? {
        val root = DocumentFile.fromTreeUri(context, rootUri) ?: return Listed(emptyList(), false)
        val out = ArrayList<Uri>()
        val stack = ArrayDeque<DocumentFile>()
        stack.add(root)
        var capped = false
        while (stack.isNotEmpty()) {
            if (cancelled()) return null
            val doc = stack.removeLast()
            if (doc.isFile) {
                out.add(doc.uri)
                if (out.size >= MAX_FILES) {
                    capped = true
                    break
                }
                continue
            }
            val children = try {
                doc.listFiles()
            } catch (_: Exception) {
                emptyArray()
            }
            for (child in children) stack.add(child)
        }
        return Listed(out, capped)
    }

    fun inspect(context: Context, uris: List<Uri>, onProgress: (Int, Int, String) -> Unit, cancelled: () -> Boolean): List<Item>? {
        val items = ArrayList<Item>()
        val total = uris.size
        for ((index, uri) in uris.withIndex()) {
            if (cancelled()) return null
            val (name, size) = meta(context, uri)
            onProgress(index, total, name)
            val id = index.toString()
            if (isVirtual(context, uri)) {
                items.add(Item(Fact(id, name, size = size, readable = false), uri))
                continue
            }
            try {
                val mime = context.contentResolver.getType(uri) ?: ""
                val kind = when {
                    mime.startsWith("image/") -> "image"
                    mime.startsWith("video/") -> "video"
                    else -> "file"
                }
                val holdImage = kind == "image" && (size == null || size <= MAX_IMAGE_BYTES)
                val opened = context.contentResolver.openInputStream(uri)
                if (opened == null) {
                    items.add(Item(Fact(id, name, size = size, readable = false, kind = kind), uri))
                    continue
                }
                val (sha, bytes) = opened.use { hashStream(it, holdImage) }
                var ahash: String? = null
                var bucket: String? = null
                var width: Int? = null
                var height: Int? = null
                if (bytes != null) {
                    val features = imageFeatures(bytes)
                    if (features != null) {
                        ahash = features.ahash
                        bucket = features.bucket
                        width = features.width
                        height = features.height
                    }
                }
                items.add(
                    Item(
                        Fact(id, name, size, sha, ahash, bucket, width, height, readable = true, kind = kind),
                        uri,
                    ),
                )
            } catch (_: Exception) {
                items.add(Item(Fact(id, name, size = size, readable = false), uri))
            }
        }
        if (cancelled()) return null
        onProgress(total, total, "結果をまとめています")
        return items
    }

    private data class Features(val ahash: String, val bucket: String, val width: Int, val height: Int)

    private fun imageFeatures(bytes: ByteArray): Features? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        var sample = 1
        while (bounds.outWidth / sample > 256 || bounds.outHeight / sample > 256) sample *= 2
        val opts = BitmapFactory.Options().apply {
            inSampleSize = sample
            inPreferredConfig = Bitmap.Config.ARGB_8888
        }
        val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts) ?: return null
        return try {
            val w = bitmap.width
            val h = bitmap.height
            val pixels = IntArray(w * h)
            bitmap.getPixels(pixels, 0, w, 0, 0, w, h)
            val rgb = IntArray(w * h * 3)
            for (i in pixels.indices) {
                val p = pixels[i]
                rgb[i * 3] = (p shr 16) and 0xFF
                rgb[i * 3 + 1] = (p shr 8) and 0xFF
                rgb[i * 3 + 2] = p and 0xFF
            }
            Features(AHash.aHashFromRgb(rgb, w, h), AHash.meanColorBucket(rgb), bounds.outWidth, bounds.outHeight)
        } finally {
            bitmap.recycle()
        }
    }

    private fun hashStream(input: java.io.InputStream, retain: Boolean): Pair<String, ByteArray?> {
        val digest = MessageDigest.getInstance("SHA-256")
        val buffer = ByteArray(1024 * 1024)
        var held = if (retain) ByteArrayOutputStream() else null
        while (true) {
            val n = input.read(buffer)
            if (n < 0) break
            digest.update(buffer, 0, n)
            val bucket = held
            if (bucket != null) {
                if (bucket.size() + n > MAX_IMAGE_BYTES) held = null
                else bucket.write(buffer, 0, n)
            }
        }
        return digestHex(digest) to held?.toByteArray()
    }

    private fun digestHex(digest: MessageDigest): String {
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    private fun meta(context: Context, uri: Uri): Pair<String, Long?> {
        var name = "名前のないファイル"
        var size: Long? = null
        try {
            context.contentResolver.query(
                uri,
                arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
                null,
                null,
                null,
            )?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val found = cursor.getString(0)
                    if (!found.isNullOrBlank()) name = found
                    if (!cursor.isNull(1)) {
                        val value = cursor.getLong(1)
                        if (value >= 0) size = value
                    }
                }
            }
        } catch (_: Exception) {
        }
        return name to size
    }

    private fun isVirtual(context: Context, uri: Uri): Boolean {
        return try {
            context.contentResolver.query(uri, arrayOf(DocumentsContract.Document.COLUMN_FLAGS), null, null, null)?.use { cursor ->
                if (!cursor.moveToFirst() || cursor.isNull(0)) return false
                cursor.getInt(0) and DocumentsContract.Document.FLAG_VIRTUAL_DOCUMENT != 0
            } ?: false
        } catch (_: Exception) {
            false
        }
    }
}
