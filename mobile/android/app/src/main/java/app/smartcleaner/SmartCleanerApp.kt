package app.smartcleaner

import android.Manifest
import android.content.pm.PackageManager
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.core.content.ContextCompat
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Cloud
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Image
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.viewmodel.compose.viewModel
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private val Ink = Color(0xFF1C2430)
private val Blue = Color(0xFF1D4E89)
private val Page = Color(0xFFF4F7FB)

@Composable
fun SmartCleanerApp(model: CleanerModel = viewModel()) {
    val photos = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(100)) { uris ->
        model.onPicked("写真・動画", uris)
    }
    val folder = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
        if (uri != null) model.onFolder(uri)
    }
    val context = LocalContext.current
    val photoPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { result ->
        if (result.values.any { it }) model.onDeviceLibrary()
        else model.notice = "写真を調べる許可が必要です。設定で許可してから、もう一度お試しください。写真やファイルは変更していません。"
    }
    val openPhotos = {
        photos.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo))
    }
    val openLibrary = {
        val needed = if (Build.VERSION.SDK_INT >= 33) {
            arrayOf(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VIDEO)
        } else {
            arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE)
        }
        val granted = needed.any { ContextCompat.checkSelfPermission(context, it) == PackageManager.PERMISSION_GRANTED }
        if (granted) model.onDeviceLibrary() else photoPermission.launch(needed)
    }
    val openFolder = { folder.launch(null) }
    val density = LocalDensity.current
    val extra = when (model.textSize) {
        "large" -> 1.15f
        "xlarge" -> 1.35f
        else -> 1f
    }
    CompositionLocalProvider(LocalDensity provides Density(density.density, density.fontScale * extra)) {
        MaterialTheme(
            colorScheme = lightColorScheme(primary = Blue, onPrimary = Color.White, background = Page, surface = Color.White, onSurface = Ink),
        ) {
            Surface(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing), color = Page) {
                when (model.step) {
                    Step.Home -> HomeScreen(model, { model.step = Step.PhotoChoice }, openFolder)
                    Step.PhotoChoice -> PhotoChoiceScreen(model, openPhotos, openLibrary)
                    Step.Cloud -> CloudScreen(model)
                    Step.Help -> HelpScreen(model)
                    Step.Settings -> SettingsScreen(model)
                    Step.History -> HistoryScreen(model)
                    Step.Confirm -> ConfirmScreen(model, if (model.place == "フォルダ・書類") openFolder else openPhotos)
                    Step.Progress -> ProgressScreen(model)
                    Step.Results -> ResultsScreen(model)
                    Step.Compare -> CompareScreen(model)
                }
            }
        }
    }
}

@Composable
private fun ScreenColumn(content: @Composable () -> Unit) {
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
        content = { content() },
    )
}

@Composable
private fun HomeScreen(model: CleanerModel, openPhotos: () -> Unit, openFolder: () -> Unit) {
    ScreenColumn {
        Text("Smart Cleaner", fontSize = 28.sp, fontWeight = FontWeight.Bold, color = Ink)
        Text("かんたん写真・ファイル整理", fontSize = 16.sp, color = Color(0xFF3E4C5E))
        Text("何を調べますか？", fontSize = 32.sp, fontWeight = FontWeight.Bold, color = Ink)
        if (!model.helpSeen) {
            Card(colors = CardDefaults.cardColors(containerColor = Color.White)) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("最初に、この3つだけです。", fontSize = 20.sp, fontWeight = FontWeight.Bold)
                    Text("1. 調べる場所を選ぶ", fontSize = 18.sp)
                    Text("2. 内容を確認して、調べはじめる", fontSize = 18.sp)
                    Text("3. 結果を見る", fontSize = 18.sp)
                    TextButton(onClick = model::dismissHelp) { Text("閉じる", fontSize = 18.sp) }
                }
            }
        }
        if (model.notice.isNotBlank()) Notice(model.notice)
        Button(onClick = openPhotos, modifier = Modifier.fillMaxWidth().heightIn(min = 88.dp)) {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Icon(Icons.Filled.Image, contentDescription = null)
                Text("写真・動画を調べる", fontSize = 24.sp)
                Text("同じ写真や似ている写真を探します", fontSize = 16.sp)
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            ChoiceCard("フォルダ・書類", "保存したファイルを調べる", Icons.Filled.Folder, openFolder, Modifier.weight(1f))
            ChoiceCard("クラウド", "ワンドライブ・Googleドライブ", Icons.Filled.Cloud, { model.step = Step.Cloud }, Modifier.weight(1f))
        }
        OutlinedButton(
            onClick = {
                if (!model.replayFolder()) {
                    model.notice = "前回の場所はもう一度選び直してください。写真やファイルは変更していません。"
                }
            },
            modifier = Modifier.fillMaxWidth().heightIn(min = 64.dp),
        ) { Text("前回と同じ場所を調べる", fontSize = 20.sp) }
        Card(colors = CardDefaults.cardColors(containerColor = Color(0xFFE5F6EC))) {
            Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(Icons.Filled.CheckCircle, contentDescription = null, tint = Color(0xFF0B5C2E))
                Text("調べるだけなので、写真やファイルは消えません。", fontSize = 18.sp, color = Color(0xFF0B5C2E))
            }
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly) {
            TextButton(onClick = { model.step = Step.History }) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Icon(Icons.Filled.History, contentDescription = null)
                    Text("調査履歴", fontSize = 18.sp)
                }
            }
            TextButton(onClick = { model.step = Step.Help }) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Icon(Icons.Filled.Info, contentDescription = null)
                    Text("使い方", fontSize = 18.sp)
                }
            }
            TextButton(onClick = { model.step = Step.Settings }) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Icon(Icons.Filled.Settings, contentDescription = null)
                    Text("設定", fontSize = 18.sp)
                }
            }
        }
    }
}

@Composable
private fun ChoiceCard(title: String, caption: String, icon: androidx.compose.ui.graphics.vector.ImageVector, onClick: () -> Unit, modifier: Modifier) {
    OutlinedCard(onClick = onClick, modifier = modifier.heightIn(min = 120.dp)) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Icon(icon, contentDescription = null, tint = Blue)
            Text(title, fontSize = 20.sp, fontWeight = FontWeight.Bold)
            Text(caption, fontSize = 16.sp)
        }
    }
}

@Composable
private fun PhotoChoiceScreen(model: CleanerModel, openPhotos: () -> Unit, openLibrary: () -> Unit) {
    ScreenColumn {
        Text("写真・動画を調べる", fontSize = 32.sp, fontWeight = FontWeight.Bold)
        Text("選んだものだけを調べます。起動しただけでは調べません。", fontSize = 18.sp)
        if (model.notice.isNotBlank()) Notice(model.notice)
        Button(onClick = openPhotos, modifier = Modifier.fillMaxWidth().heightIn(min = 72.dp)) {
            Text("写真を選ぶ", fontSize = 22.sp)
        }
        Text("選択画面では、一度に選べる枚数に端末の上限があります。", fontSize = 16.sp)
        Button(onClick = openLibrary, modifier = Modifier.fillMaxWidth().heightIn(min = 72.dp)) {
            Text("この端末の写真をまとめて調べる", fontSize = 22.sp)
        }
        Text("許可した写真を、1万件まで内部で分けて調べます。残りは未調査です。", fontSize = 16.sp)
        Notice("調べるだけなので、写真やファイルは消えません。")
        HomeButton(model)
    }
}

@Composable
private fun CloudScreen(model: CleanerModel) {
    ScreenColumn {
        Text("クラウドを調べる", fontSize = 32.sp, fontWeight = FontWeight.Bold)
        Text("まだ接続できません。接続済みとは表示しません。", fontSize = 18.sp)
        ServiceRow("ワンドライブ", "まだ使えません")
        ServiceRow("Googleドライブ", "未接続")
        ServiceRow("Googleフォト", "まだ使えません")
        Notice("この端末から写真やファイルは送りません。")
        HomeButton(model)
    }
}

@Composable
private fun ServiceRow(name: String, state: String) {
    OutlinedCard(modifier = Modifier.fillMaxWidth()) {
        Row(Modifier.padding(16.dp), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(name, fontSize = 20.sp, fontWeight = FontWeight.Bold)
            Text(state, fontSize = 18.sp)
        }
    }
}

@Composable
private fun HelpScreen(model: CleanerModel) {
    ScreenColumn {
        Text("使い方", fontSize = 32.sp, fontWeight = FontWeight.Bold)
        Text("1. 調べる場所を選ぶ", fontSize = 22.sp)
        Text("2. 選んだ内容を確認して、調べはじめる", fontSize = 22.sp)
        Text("3. 結果を見る", fontSize = 22.sp)
        Text("解析の細かい方式を選ぶ必要はありません。", fontSize = 18.sp)
        Text("調べるだけなので、写真やファイルは消えません。", fontSize = 18.sp)
        Button(onClick = model::dismissHelp, modifier = Modifier.fillMaxWidth().heightIn(min = 64.dp)) {
            Text("閉じる", fontSize = 22.sp)
        }
    }
}

@Composable
private fun SettingsScreen(model: CleanerModel) {
    ScreenColumn {
        Text("設定", fontSize = 32.sp, fontWeight = FontWeight.Bold)
        Text("文字の大きさ", fontSize = 22.sp, fontWeight = FontWeight.Bold)
        SizeChoice(model, "standard", "標準")
        SizeChoice(model, "large", "大きい")
        SizeChoice(model, "xlarge", "特大")
        Text("この端末に保存します。写真やファイルを消す機能はありません。", fontSize = 18.sp)
        HomeButton(model)
    }
}

@Composable
private fun SizeChoice(model: CleanerModel, value: String, label: String) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        RadioButton(selected = model.textSize == value, onClick = { model.chooseTextSize(value) })
        Text(label, fontSize = 20.sp)
    }
}

@Composable
private fun HistoryScreen(model: CleanerModel) {
    ScreenColumn {
        Text("調査履歴", fontSize = 32.sp, fontWeight = FontWeight.Bold)
        if (model.history.isEmpty()) {
            Text("まだ調査履歴はありません。", fontSize = 20.sp)
        }
        val format = remember { SimpleDateFormat("M月d日 H:mm", Locale.JAPAN) }
        for (entry in model.history) {
            OutlinedCard(modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.padding(14.dp)) {
                    Text(format.format(Date(entry.at)), fontSize = 16.sp)
                    Text("${entry.place}　${entry.count}件", fontSize = 20.sp)
                    Text("完全に同じ ${entry.exact}組　似ている写真 ${entry.similar}組", fontSize = 18.sp)
                }
            }
        }
        HomeButton(model)
    }
}

@Composable
private fun ConfirmScreen(model: CleanerModel, again: () -> Unit) {
    ScreenColumn {
        Text("この内容で調べます", fontSize = 32.sp, fontWeight = FontWeight.Bold)
        Text(model.place, fontSize = 22.sp)
        Text("${model.selectedCount}件を選びました。", fontSize = 20.sp)
        if (model.capped) Text("一度に調べる上限に達したので、ここまでです。", fontSize = 18.sp)
        for (name in model.names) Text(name, fontSize = 18.sp)
        if (model.notice.isNotBlank()) Notice(model.notice)
        Notice("調べるだけなので、写真やファイルは消えません。")
        Button(onClick = model::startHash, enabled = model.selectedCount > 0, modifier = Modifier.fillMaxWidth().heightIn(min = 72.dp)) {
            Text("調べはじめる", fontSize = 24.sp)
        }
        OutlinedButton(onClick = again, modifier = Modifier.fillMaxWidth().heightIn(min = 64.dp)) {
            Text("選び直す", fontSize = 20.sp)
        }
        HomeButton(model)
    }
}

@Composable
private fun ProgressScreen(model: CleanerModel) {
    val view = model.progress
    val seconds = view.elapsedMs / 1000
    ScreenColumn {
        Text("いま調べています", fontSize = 32.sp, fontWeight = FontWeight.Bold)
        Text(view.place.ifBlank { model.place }, fontSize = 22.sp)
        Text(view.message.ifBlank { "準備しています" }, fontSize = 20.sp)
        if (view.total != null && view.total > 0) {
            Text("${view.done} / ${view.total} 件", fontSize = 22.sp, fontWeight = FontWeight.Bold)
            LinearProgressIndicator(progress = { view.done.toFloat() / view.total.toFloat() }, modifier = Modifier.fillMaxWidth().height(12.dp))
        } else {
            Text("件数を数えています", fontSize = 20.sp)
            LinearProgressIndicator(modifier = Modifier.fillMaxWidth().height(12.dp))
        }
        Text("経過時間: ${seconds / 60}分${seconds % 60}秒", fontSize = 20.sp)
        Text("残り時間は出しません。止まって見えても、故障とは限りません。", fontSize = 18.sp)
        Text("途中の結果は、まだ保存していません。", fontSize = 18.sp)
        Button(onClick = model::cancelScan, modifier = Modifier.fillMaxWidth().heightIn(min = 72.dp)) {
            Text("調査を中断する", fontSize = 24.sp)
        }
        HomeButton(model)
    }
}

@Composable
private fun ResultsScreen(model: CleanerModel) {
    val found = model.report
    ScreenColumn {
        Text("結果", fontSize = 32.sp, fontWeight = FontWeight.Bold)
        Notice("写真やファイルは消していません。")
        if (model.capped) Text("上限まで調べました。残りは未調査です。", fontSize = 18.sp)
        if (model.decodeMissed > 0) Text("見た目の特徴が取れなかった写真が${model.decodeMissed}件あります。同じ内容の判定とは別です。", fontSize = 18.sp)
        if (found == null) {
            Text("結果がありません。", fontSize = 20.sp)
        } else if (found.exact.isEmpty() && found.visual.isEmpty() && found.similar.isEmpty() && found.large.isEmpty() && found.unreadable.isEmpty()) {
            Text("同じファイルは見つかりませんでした。", fontSize = 22.sp)
        } else {
            var pairIndex = 0
            found.exact.forEach { group ->
                val start = pairIndex
                pairIndex += group.memberIds.count { it != group.keepId }
                ResultCard("完全に同じファイル", buildString {
                    append(group.memberIds.size)
                    append("件。")
                    if (group.copySuspect) append("名前がコピーらしいものがあります。")
                    if (group.theoreticalExtraBytes != null) {
                        append("重なっている分の目安は")
                        append(formatBytes(group.theoreticalExtraBytes))
                        append("です。まだ消していません。")
                    } else {
                        append("大きさの一部が不明なので、重なっている分は確定できません。")
                    }
                }, if (group.memberIds.size > 1) start else null, model)
            }
            found.visual.forEach { group ->
                val start = pairIndex
                pairIndex += (group.memberIds.size - 1).coerceAtLeast(0)
                ResultCard(
                    "見た目が一致する写真",
                    "参考です。ファイルの中身が同じとは限りません。消してよい量ではありません。",
                    start,
                    model,
                )
            }
            found.similar.forEach { pair ->
                val start = pairIndex
                pairIndex += 1
                ResultCard("似ている写真", "参考です。同じ写真とは断定しません。消してよい量ではありません。", start, model)
            }
            if (found.large.isNotEmpty()) {
                ResultCard(
                    "容量が大きい動画・ファイル",
                    found.large.joinToString("\n") { "${it.name}　${formatBytes(it.size)}" } + "\n消す対象ではありません。",
                    null,
                    model,
                )
            }
            ResultCard("大切なファイル・確認が必要", "仕事の資料かどうかは、この端末では分かりません。消す対象にはしません。", null, model)
            if (found.unreadable.isNotEmpty()) {
                ResultCard(
                    "調べられなかったもの",
                    "開けなかったファイルが${found.unreadable.size}件あります。クラウド上だけの場合は取得していません。",
                    null,
                    model,
                )
            }
        }
        HomeButton(model)
    }
}

@Composable
private fun ResultCard(title: String, body: String, compareIndex: Int?, model: CleanerModel) {
    OutlinedCard(modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(title, fontSize = 22.sp, fontWeight = FontWeight.Bold)
            Text(body, fontSize = 18.sp)
            if (compareIndex != null) {
                OutlinedButton(onClick = { model.openCompare(compareIndex) }, modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp)) {
                    Text("ならべて見る", fontSize = 20.sp)
                }
            }
        }
    }
}

@Composable
private fun CompareScreen(model: CleanerModel) {
    val slots = model.compareSlots()
    val index = model.compareAt.coerceIn(0, (slots.size - 1).coerceAtLeast(0))
    val slot = slots.getOrNull(index)
    var zoom by remember { mutableStateOf(false) }
    ScreenColumn {
        Text("写真をくらべる", fontSize = 32.sp, fontWeight = FontWeight.Bold)
        if (slot == null) {
            Text("ならべて見る写真がありません。", fontSize = 20.sp)
        } else {
            Text(slot.reason, fontSize = 20.sp, fontWeight = FontWeight.Bold)
            BoxWithConstraints(Modifier.fillMaxWidth()) {
                if (maxWidth >= 600.dp) {
                    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        ComparePhoto(model, slot.leftId, slot.keepId, zoom, Modifier.weight(1f))
                        ComparePhoto(model, slot.rightId, slot.keepId, zoom, Modifier.weight(1f))
                    }
                } else {
                    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        ComparePhoto(model, slot.leftId, slot.keepId, zoom, Modifier.fillMaxWidth())
                        ComparePhoto(model, slot.rightId, slot.keepId, zoom, Modifier.fillMaxWidth())
                    }
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                OutlinedButton(onClick = { model.compareAt = index - 1 }, enabled = index > 0, modifier = Modifier.weight(1f).heightIn(min = 64.dp)) {
                    Text("前の写真", fontSize = 18.sp)
                }
                OutlinedButton(onClick = { model.compareAt = index + 1 }, enabled = index < slots.lastIndex, modifier = Modifier.weight(1f).heightIn(min = 64.dp)) {
                    Text("次の写真", fontSize = 18.sp)
                }
            }
            OutlinedButton(onClick = { zoom = !zoom }, modifier = Modifier.fillMaxWidth().heightIn(min = 64.dp)) {
                Text(if (zoom) "写真を元の大きさに戻す" else "写真を大きく見る", fontSize = 20.sp)
            }
        }
        OutlinedButton(onClick = { model.step = Step.Results }, modifier = Modifier.fillMaxWidth().heightIn(min = 64.dp)) {
            Text("結果へ戻る", fontSize = 20.sp)
        }
        HomeButton(model)
    }
}

@Composable
private fun ComparePhoto(model: CleanerModel, id: String, keepId: String?, zoom: Boolean, modifier: Modifier) {
    val fact = model.fact(id)
    Column(modifier, verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (fact?.kind == "image") PhotoPreview(model.uri(id), zoom) else Text("写真としては表示できません。", fontSize = 18.sp)
        Text(fact?.name ?: "名前のないファイル", fontSize = 18.sp, fontWeight = FontWeight.Bold)
        Text(fact?.size?.let { formatBytes(it) } ?: "大きさは不明です", fontSize = 16.sp)
        if (keepId != null && id == keepId) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Icon(Icons.Filled.CheckCircle, contentDescription = null, tint = Blue)
                Text("残す候補", fontSize = 18.sp, fontWeight = FontWeight.Bold)
            }
        }
        Text("消すボタンはありません。", fontSize = 16.sp)
    }
}

@Composable
private fun PhotoPreview(uri: Uri?, zoom: Boolean) {
    val context = LocalContext.current
    var failed by remember(uri) { mutableStateOf(uri == null) }
    var bitmap by remember(uri) { mutableStateOf<android.graphics.Bitmap?>(null) }
    LaunchedEffect(uri) {
        bitmap = null
        if (uri == null) return@LaunchedEffect
        val decoded = withContext(Dispatchers.IO) {
            try {
                context.contentResolver.openInputStream(uri)?.use { input ->
                    val bytes = input.readBytes()
                    if (bytes.size > 20 * 1024 * 1024) null
                    else BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = 2 })
                }
            } catch (_: Exception) {
                null
            }
        }
        if (decoded == null) failed = true else bitmap = decoded
    }
    val image = bitmap
    if (image != null) {
        Image(
            bitmap = image.asImageBitmap(),
            contentDescription = "選んだ写真",
            modifier = Modifier.fillMaxWidth().height(if (zoom) 460.dp else 220.dp),
            contentScale = ContentScale.Fit,
        )
    } else if (failed) {
        Text("写真を表示できません。ファイル自体は変更していません。", fontSize = 18.sp)
    } else {
        Text("写真を開いています", fontSize = 18.sp)
    }
}

@Composable
private fun Notice(text: String) {
    Card(colors = CardDefaults.cardColors(containerColor = Color(0xFFE7F0FA))) {
        Text(text, modifier = Modifier.padding(14.dp), fontSize = 18.sp, color = Ink)
    }
}

@Composable
private fun HomeButton(model: CleanerModel) {
    OutlinedButton(onClick = model::goHome, modifier = Modifier.fillMaxWidth().heightIn(min = 64.dp)) {
        Text("ホームへ戻る", fontSize = 20.sp)
    }
}

private fun formatBytes(n: Long): String {
    if (n < 1024) return "$n B"
    val kb = n / 1024.0
    if (kb < 1024) return String.format(Locale.JAPAN, "%.1f KB", kb)
    val mb = kb / 1024.0
    if (mb < 1024) return String.format(Locale.JAPAN, "%.1f MB", mb)
    return String.format(Locale.JAPAN, "%.1f GB", mb / 1024.0)
}
