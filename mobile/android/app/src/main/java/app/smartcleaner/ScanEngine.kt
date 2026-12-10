package app.smartcleaner

import android.content.ContentUris
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Bundle
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.system.Os
import android.system.OsConstants
import java.io.FileInputStream
import androidx.documentfile.provider.DocumentFile
import app.smartcleaner.judgment.AHash
import app.smartcleaner.judgment.Fact
import java.io.ByteArrayOutputStream
import java.security.MessageDigest

object ScanEngine {
    const val MAX_FILES = 10_000
    private const val PAGE = 200
    private const val MAX_IMAGE_BYTES = 8 * 1024 * 1024

    data class Listed(val uris: List<Uri>, val capped: Boolean, val unlistedFolders: Int = 0, val failed: Boolean = false)
    data class Item(val fact: Fact, val uri: Uri)

    fun listTree(context: Context, rootUri: Uri, cancelled: () -> Boolean): Listed? {
        val root = DocumentFile.fromTreeUri(context, rootUri) ?: return Listed(emptyList(), false, failed = true)
        val out = ArrayList<Uri>()
        val seen = HashSet<String>()
        val stack = ArrayDeque<DocumentFile>()
        stack.add(root)
        var capped = false
        var unlisted = 0
        var rootListed = false
        while (stack.isNotEmpty()) {
            if (cancelled()) return null
            val doc = stack.removeLast()
            if (doc.isFile) {
                if (seen.add(doc.uri.toString())) out.add(doc.uri)
                if (out.size >= MAX_FILES) {
                    capped = true
                    break
                }
                continue
            }
            val children = try {
                doc.listFiles()
            } catch (_: Exception) {
                null
            }
            if (children == null) {
                if (!rootListed && doc.uri == root.uri) return Listed(emptyList(), false, failed = true)
                unlisted += 1
                continue
            }
            if (doc.uri == root.uri) rootListed = true
            for (child in children) stack.add(child)
        }
        if (!rootListed && out.isEmpty()) return Listed(emptyList(), false, failed = true)
        return Listed(out, capped, unlisted, failed = false)
    }

    fun listLibrary(context: Context, cancelled: () -> Boolean): Listed? {
        val uris = ArrayList<Uri>()
        val seen = HashSet<String>()
        return try {
            if (!appendLibrary(context, MediaStore.Images.Media.EXTERNAL_CONTENT_URI, uris, seen, cancelled)) return null
            if (uris.size < MAX_FILES && !appendLibrary(context, MediaStore.Video.Media.EXTERNAL_CONTENT_URI, uris, seen, cancelled)) {
                return null
            }
            Listed(uris, uris.size >= MAX_FILES, failed = false)
        } catch (_: SecurityException) {
            Listed(emptyList(), false, failed = true)
        } catch (_: Exception) {
            Listed(emptyList(), false, failed = true)
        }
    }

    private fun appendLibrary(context: Context, collection: Uri, uris: MutableList<Uri>, seen: MutableSet<String>, cancelled: () -> Boolean): Boolean {
        var offset = 0
        while (uris.size < MAX_FILES) {
            if (cancelled()) return false
            val args = Bundle().apply {
                putInt(android.content.ContentResolver.QUERY_ARG_LIMIT, PAGE)
                putInt(android.content.ContentResolver.QUERY_ARG_OFFSET, offset)
                putString(android.content.ContentResolver.QUERY_ARG_SQL_SORT_ORDER, "${MediaStore.MediaColumns._ID} ASC")
            }
            val cursor = context.contentResolver.query(collection, arrayOf(MediaStore.MediaColumns._ID), args, null) ?: return true
            var page = 0
            cursor.use {
                val idColumn = it.getColumnIndexOrThrow(MediaStore.MediaColumns._ID)
                while (it.moveToNext()) {
                    page += 1
                    val uri = ContentUris.withAppendedId(collection, it.getLong(idColumn))
                    if (seen.add(uri.toString())) uris.add(uri)
                    if (uris.size >= MAX_FILES) return true
                }
            }
            if (page == 0) return true
            offset += page
        }
        return true
    }

    fun inspect(context: Context, uris: List<Uri>, onProgress: (Int, Int, String) -> Unit, cancelled: () -> Boolean): List<Item>? {
        val items = ArrayList<Item>()
        val seen = HashSet<String>()
        val total = uris.size
        for ((index, uri) in uris.withIndex()) {
            if (cancelled()) return null
            if (!seen.add(uri.toString())) continue
            val (name, size) = meta(context, uri)
            onProgress(index, total, name)
            val id = index.toString()
            if (blockBeforeRead(context, uri)) {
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
                val descriptor = context.contentResolver.openFileDescriptor(uri, "r")
                if (descriptor == null) {
                    items.add(Item(Fact(id, name, size = size, readable = false, kind = kind), uri))
                    continue
                }
                val hashed = descriptor.use { pfd ->
                    val stat = Os.fstat(pfd.fileDescriptor)
                    if (!OsConstants.S_ISREG(stat.st_mode)) return@use null
                    val holdImage = kind == "image" && (size == null || size <= MAX_IMAGE_BYTES)
                    hashStream(FileInputStream(pfd.fileDescriptor), holdImage, cancelled)
                }
                if (cancelled()) return null
                if (hashed == null) {
                    items.add(Item(Fact(id, name, size = size, readable = false, kind = kind), uri))
                    continue
                }
                if (size != null && hashed.read != size) {
                    items.add(Item(Fact(id, name, size = size, readable = false, kind = kind), uri))
                    continue
                }
                val sha = hashed.sha
                val bytes = hashed.bytes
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

    private data class Hashed(val sha: String, val bytes: ByteArray?, val read: Long)

    private fun hashStream(input: java.io.InputStream, retain: Boolean, cancelled: () -> Boolean): Hashed? {
        val digest = MessageDigest.getInstance("SHA-256")
        val buffer = ByteArray(1024 * 1024)
        var held = if (retain) ByteArrayOutputStream() else null
        var read = 0L
        while (true) {
            if (cancelled()) return null
            val n = input.read(buffer)
            if (n < 0) break
            digest.update(buffer, 0, n)
            read += n
            val bucket = held
            if (bucket != null) {
                if (bucket.size() + n > MAX_IMAGE_BYTES) held = null
                else bucket.write(buffer, 0, n)
            }
        }
        return Hashed(digestHex(digest), held?.toByteArray(), read)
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

    private fun blockBeforeRead(context: Context, uri: Uri): Boolean {
        if (!DocumentsContract.isDocumentUri(context, uri)) return false
        return try {
            context.contentResolver.query(uri, arrayOf(DocumentsContract.Document.COLUMN_FLAGS), null, null, null)?.use { cursor ->
                if (!cursor.moveToFirst() || cursor.isNull(0)) return true
                cursor.getInt(0) and DocumentsContract.Document.FLAG_VIRTUAL_DOCUMENT != 0
            } ?: true
        } catch (_: Exception) {
            true
        }
    }
}
