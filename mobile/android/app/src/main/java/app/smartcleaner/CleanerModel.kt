package app.smartcleaner

import android.app.Application
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import app.smartcleaner.judgment.Fact
import app.smartcleaner.judgment.Grouping
import app.smartcleaner.judgment.Report
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

enum class Step { Home, PhotoChoice, Cloud, Help, Settings, History, Confirm, Progress, Results, Compare }

data class ProgressView(val place: String, val done: Int, val total: Int?, val message: String, val elapsedMs: Long)

data class HistoryEntry(val at: Long, val place: String, val count: Int, val exact: Int, val similar: Int)

data class CompareSlot(val leftId: String, val rightId: String, val reason: String, val keepId: String?)

class CleanerModel(app: Application) : AndroidViewModel(app) {
    private val prefs = app.getSharedPreferences("smart-cleaner", Context.MODE_PRIVATE)
    private var job: Job? = null
    private var ticker: Job? = null
    private var startedAt = 0L

    var step by mutableStateOf(Step.Home)
    var textSize by mutableStateOf(prefs.getString("textSize", "standard") ?: "standard")
    var helpSeen by mutableStateOf(prefs.getBoolean("helpSeen", false))
    var notice by mutableStateOf("")
    var place by mutableStateOf("")
    var capped by mutableStateOf(false)
    var progress by mutableStateOf(ProgressView("", 0, null, "", 0))
    var report by mutableStateOf<Report?>(null)
    var compareAt by mutableStateOf(0)
    var history by mutableStateOf(loadHistory())
    var names by mutableStateOf(listOf<String>())
    var selectedCount by mutableStateOf(0)
    var decodeMissed by mutableStateOf(0)

    private var uris: List<Uri> = emptyList()
    private var uriById: Map<String, Uri> = emptyMap()
    private var facts: List<Fact> = emptyList()

    fun chooseTextSize(value: String) {
        textSize = value
        prefs.edit().putString("textSize", value).apply()
    }

    fun dismissHelp() {
        helpSeen = true
        prefs.edit().putBoolean("helpSeen", true).apply()
        step = Step.Home
    }

    fun goHome() {
        job?.cancel()
        ticker?.cancel()
        step = Step.Home
    }

    fun onPicked(label: String, picked: List<Uri>) {
        if (picked.isEmpty()) {
            notice = "写真が選ばれませんでした。もう一度選んでください。写真やファイルは変更していません。"
            return
        }
        place = label
        uris = picked
        selectedCount = picked.size
        capped = picked.size >= 100
        names = picked.take(5).map { displayName(it) }
        notice = ""
        report = null
        step = Step.Confirm
    }

    fun onFolder(uri: Uri) {
        val app = getApplication<Application>()
        try {
            app.contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
        } catch (_: SecurityException) {
        }
        prefs.edit().putString("lastFolder", uri.toString()).apply()
        place = "フォルダ・書類"
        notice = ""
        step = Step.Progress
        beginTicker("フォルダ")
        progress = ProgressView("フォルダ", 0, null, "フォルダの中を確認しています", 0)
        job?.cancel()
        job = viewModelScope.launch {
            val listed = try {
                withContext(Dispatchers.IO) { ScanEngine.listTree(app, uri) { !isActive } }
            } catch (_: CancellationException) {
                return@launch
            } catch (_: Exception) {
                null
            }
            ticker?.cancel()
            if (!isActive) return@launch
            if (listed == null) return@launch
            if (listed.failed || (listed.uris.isEmpty() && listed.unlistedFolders > 0)) {
                notice = "このフォルダを調べられませんでした。別のフォルダを選んでください。写真やファイルは変更していません。"
                step = Step.Home
                return@launch
            }
            uris = listed.uris
            selectedCount = listed.uris.size
            capped = listed.capped
            names = listed.uris.take(5).map { displayName(it) }
            notice = when {
                uris.isEmpty() -> "このフォルダには調べられるファイルがありませんでした。別のフォルダを選んでください。写真やファイルは変更していません。"
                listed.unlistedFolders > 0 -> "一部のフォルダは開けませんでした。開けた分だけを調べます。写真やファイルは変更していません。"
                else -> ""
            }
            step = Step.Confirm
        }
    }

    fun onDeviceLibrary() {
        val app = getApplication<Application>()
        place = "この端末の写真・動画"
        notice = ""
        step = Step.Progress
        beginTicker(place)
        progress = ProgressView(place, 0, null, "写真の一覧を確認しています", 0)
        job?.cancel()
        job = viewModelScope.launch {
            val listed = try {
                withContext(Dispatchers.IO) { ScanEngine.listLibrary(app) { !isActive } }
            } catch (_: CancellationException) {
                return@launch
            } catch (_: Exception) {
                null
            }
            ticker?.cancel()
            if (!isActive) return@launch
            if (listed == null || listed.failed) {
                notice = "この端末の写真を調べられませんでした。許可を確認して、もう一度お試しください。写真やファイルは変更していません。"
                step = Step.Home
                return@launch
            }
            uris = listed.uris
            selectedCount = listed.uris.size
            capped = listed.capped
            names = listed.uris.take(5).map { displayName(it) }
            notice = if (uris.isEmpty()) {
                "調べられる写真がありませんでした。写真やファイルは変更していません。"
            } else if (listed.capped) {
                "一度に調べる上限の1万件までです。残りは未調査です。"
            } else {
                ""
            }
            step = Step.Confirm
        }
    }

    fun replayFolder(): Boolean {
        val saved = prefs.getString("lastFolder", null) ?: return false
        val uri = Uri.parse(saved)
        val ok = getApplication<Application>().contentResolver.persistedUriPermissions.any {
            it.uri == uri && it.isReadPermission
        }
        if (!ok) return false
        onFolder(uri)
        return true
    }

    fun startHash() {
        if (uris.isEmpty()) {
            notice = "まだファイルが選ばれていません。写真やファイルは変更していません。"
            return
        }
        val app = getApplication<Application>()
        val selected = uris
        step = Step.Progress
        beginTicker(place)
        progress = ProgressView(place, 0, selected.size, "準備しています", 0)
        job?.cancel()
        job = viewModelScope.launch {
            val inspected = try {
                withContext(Dispatchers.IO) {
                    ScanEngine.inspect(app, selected, onProgress = { done, total, message ->
                        progress = ProgressView(place, done, total, message, System.currentTimeMillis() - startedAt)
                    }) { !isActive }
                }
            } catch (_: CancellationException) {
                return@launch
            } catch (_: Exception) {
                notice = "調査できませんでした。写真やファイルは変更していません。もう一度選んでください。"
                step = Step.Confirm
                ticker?.cancel()
                return@launch
            }
            ticker?.cancel()
            if (!isActive || inspected == null) {
                notice = "調査を中断しました。写真やファイルは変更していません。"
                step = Step.Confirm
                return@launch
            }
            facts = inspected.map { it.fact }
            uriById = inspected.associate { it.fact.id to it.uri }
            decodeMissed = facts.count { it.kind == "image" && it.readable && it.ahash == null }
            val found = Grouping.groupFindings(facts)
            report = found
            rememberHistory(found)
            notice = ""
            step = Step.Results
        }
    }

    fun cancelScan() {
        job?.cancel()
        ticker?.cancel()
        notice = "調査を中断しました。写真やファイルは変更していません。"
        step = Step.Confirm
    }

    fun fact(id: String) = facts.firstOrNull { it.id == id }
    fun uri(id: String) = uriById[id]

    fun compareSlots(): List<CompareSlot> {
        val found = report ?: return emptyList()
        val slots = ArrayList<CompareSlot>()
        for (group in found.exact) {
            for (other in group.memberIds) {
                if (other == group.keepId) continue
                slots.add(CompareSlot(group.keepId, other, "完全に同じファイル", group.keepId))
            }
        }
        for (group in found.visual) {
            val first = group.memberIds.firstOrNull() ?: continue
            for (other in group.memberIds.drop(1)) {
                slots.add(CompareSlot(first, other, "見た目が一致する写真（参考）", null))
            }
        }
        for (pair in found.similar) {
            slots.add(CompareSlot(pair.a, pair.b, "似ている写真（参考。消してよい量ではありません）", null))
        }
        return slots
    }

    fun openCompare(index: Int) {
        compareAt = index.coerceAtLeast(0)
        step = Step.Compare
    }

    private fun beginTicker(label: String) {
        startedAt = System.currentTimeMillis()
        ticker?.cancel()
        ticker = viewModelScope.launch {
            while (isActive) {
                delay(1000)
                progress = progress.copy(place = label, elapsedMs = System.currentTimeMillis() - startedAt)
            }
        }
    }

    private fun displayName(uri: Uri): String {
        return try {
            getApplication<Application>().contentResolver.query(uri, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) cursor.getString(0) ?: "名前のないファイル" else "名前のないファイル"
            } ?: "名前のないファイル"
        } catch (_: Exception) {
            "名前のないファイル"
        }
    }

    private fun rememberHistory(found: Report) {
        val entry = HistoryEntry(System.currentTimeMillis(), place, facts.size, found.exact.size, found.similar.size)
        history = (listOf(entry) + history).take(20)
        val array = JSONArray()
        for (item in history) {
            array.put(
                JSONObject()
                    .put("at", item.at)
                    .put("place", item.place)
                    .put("count", item.count)
                    .put("exact", item.exact)
                    .put("similar", item.similar),
            )
        }
        prefs.edit().putString("history", array.toString()).apply()
    }

    private fun loadHistory(): List<HistoryEntry> {
        val raw = prefs.getString("history", null) ?: return emptyList()
        return try {
            val array = JSONArray(raw)
            buildList {
                for (i in 0 until array.length()) {
                    val item = array.getJSONObject(i)
                    add(HistoryEntry(item.getLong("at"), item.getString("place"), item.getInt("count"), item.getInt("exact"), item.getInt("similar")))
                }
            }
        } catch (_: Exception) {
            emptyList()
        }
    }
}
