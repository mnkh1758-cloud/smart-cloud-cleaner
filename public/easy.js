const state = {
  csrf: '',
  modes: [],
  modeId: null,
  place: null,
  folders: [],
  files: [],
  reference: null,
  confirm: null,
  allowContentAnalysis: false,
  pollTimer: null,
  testDataDir: '',
  oneDriveRoot: '',
  lastScanRunId: null,
  googleDrive: null,
  history: null,
  progressStarted: 0,
  comparePairs: [],
  compareIndex: 0,
  watchResults: false,
};

const TEXT_KEY = 'scc-text-size';
const HELP_KEY = 'scc-help-seen';

function applyTextSize(size) {
  const allowed = ['standard', 'large', 'xlarge'];
  const next = allowed.includes(size) ? size : 'standard';
  document.documentElement.dataset.text = next;
  try {
    localStorage.setItem(TEXT_KEY, next);
  } catch {
    /* private mode */
  }
  for (const input of document.querySelectorAll('input[name="text-size"]')) {
    input.checked = input.value === next;
  }
}

try {
  applyTextSize(localStorage.getItem(TEXT_KEY) || 'standard');
} catch {
  applyTextSize('standard');
}

function tell(err, extra) {
  const raw = String(err && err.message ? err.message : err || '');
  let lead = '操作を完了できませんでした。';
  if (/failed to fetch|network|ECONNREFUSED|internet/i.test(raw)) {
    lead = 'インターネットに接続できませんでした。接続を確認して、もう一度お試しください。';
  } else if (/フォルダ|ENOENT|not found|調べられ/i.test(raw)) {
    lead = 'このフォルダを調べられませんでした。別のフォルダを選んでください。';
  } else if (raw && !/^[A-Z0-9_]+$/.test(raw)) {
    lead = raw;
  }
  const tail = extra || '写真やファイルは消えていません。ホームへ戻って、もう一度場所を選んでください。';
  alert(`${lead}\n${tail}`);
}

const $ = (id) => document.getElementById(id);

function show(id) {
  for (const el of document.querySelectorAll('main > section')) {
    el.classList.add('hidden');
  }
  $(id).classList.remove('hidden');
}

function escapeHtml(s) {
  return String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function fmtSize(n) {
  if (n == null) return '—';
  const num = Number(n);
  if (Number.isNaN(num)) return '—';
  if (num < 1024) return `${num} B`;
  if (num < 1024 ** 2) return `${(num / 1024).toFixed(1)} KB`;
  if (num < 1024 ** 3) return `${(num / 1024 ** 2).toFixed(1)} MB`;
  return `${(num / 1024 ** 3).toFixed(2)} GB`;
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.method && options.method !== 'GET') {
    headers['Content-Type'] = 'application/json';
    headers['x-csrf-token'] = state.csrf;
  }
  const res = await fetch(path, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function renderChosen() {
  const parts = [];
  if (state.folders.length) {
    parts.push(
      '<p><strong>フォルダ</strong></p><ul>' +
        state.folders.map((f) => `<li>${escapeHtml(f)}</li>`).join('') +
        '</ul>',
    );
  }
  if (state.files.length) {
    parts.push(
      '<p><strong>ファイル</strong></p><ul>' +
        state.files.map((f) => `<li>${escapeHtml(f)}</li>`).join('') +
        '</ul>',
    );
  }
  if (state.reference) {
    parts.push(
      `<p><strong>基準のファイル</strong></p><ul><li>${escapeHtml(state.reference)}</li></ul>`,
    );
  }
  $('chosen-list').innerHTML = parts.join('') || '<p class="soft">まだ選んでいません</p>';
  $('btn-confirm').disabled = !(
    state.folders.length ||
    state.files.length ||
    state.reference
  );
}

function configureSelectUi() {
  const mode = state.modeId;
  const needsFolder = mode === 'A' || mode === 'B' || mode === 'D';
  const needsFiles = mode === 'C';
  const needsRef = mode === 'D';
  $('btn-pick-folder').style.display = needsFolder ? '' : 'none';
  $('btn-add-folder').style.display = needsFolder ? '' : 'none';
  $('btn-pick-files').style.display = needsFiles ? '' : 'none';
  $('btn-pick-ref').style.display = needsRef ? '' : 'none';
  if (mode === 'A' && state.place === 'photos') {
    $('select-title').textContent = '写真や動画のフォルダを選んでください';
    $('select-hint').textContent =
      '選んだフォルダの中だけを調べます。同じファイルと似ている写真は自動で分けます。';
  } else if (mode === 'A') {
    $('select-title').textContent = 'フォルダを選んでください';
    $('select-hint').textContent =
      '1つ以上のフォルダを選べます。選んだフォルダの中だけを調べます。';
  } else if (mode === 'B') {
    $('select-title').textContent = '比べるフォルダを選んでください';
    $('select-hint').textContent = '2つ以上のフォルダを選んでください。';
  } else if (mode === 'C') {
    $('select-title').textContent = '比べるファイルを選んでください';
    $('select-hint').textContent =
      'ファイルだけを比べます。入っているフォルダ全体は調べません。';
  } else if (mode === 'D') {
    $('select-title').textContent = '基準のファイルと、探すフォルダ';
    $('select-hint').textContent =
      '似たものを探す範囲のフォルダと、基準のファイルを選んでください。';
  }
}

function enterPlace(place) {
  state.place = place;
  state.folders = [];
  state.files = [];
  state.reference = null;
  if (place === 'cloud') {
    show('step-cloud-pick');
    return;
  }
  if (place === 'googledrive') {
    openGoogleDrivePanel();
    return;
  }
  if (place === 'compare-od-gd') {
    openCrossComparePanel();
    return;
  }
  if (place === 'files') {
    state.modeId = 'C';
  } else if (place === 'photos' || place === 'folder' || place === 'onedrive' || place === 'usb') {
    state.modeId = 'A';
  }
  configureSelectUi();
  renderChosen();
  show('step-select');
}

function renderCloudSafety(lines) {
  const list = $('cloud-safety-list');
  list.innerHTML = (lines || [])
    .map((line) => `<li>${escapeHtml(line)}</li>`)
    .join('');
}

function setGdriveBadge(label, connected) {
  const badge = $('gdrive-badge');
  if (!badge) return;
  badge.textContent = label || '未接続';
  badge.classList.toggle('ok', connected === true);
}

function setCloudStatus(label) {
  $('cloud-status').textContent = label || '未接続';
}

async function openGoogleDrivePanel() {
  try {
    const data = await api('/api/google-drive/status');
    state.googleDrive = data;
    $('cloud-title').textContent = 'Googleドライブ';
    setCloudStatus(data.labelJa || '未接続');
    renderCloudSafety(
      data.safety || [
        '調べるだけです',
        '無断でダウンロードしません',
        '削除・移行ボタンはありません',
      ],
    );
    $('cloud-compare-box').classList.add('hidden');
    $('cloud-compare-box').innerHTML = '';
    setGdriveBadge(data.labelJa || '未接続', data.connected === true);
    show('step-cloud');
  } catch (err) {
    tell(err);
  }
}

function renderCompareSummary(data) {
  const box = $('cloud-compare-box');
  box.classList.remove('hidden');
  if (!data.compare) {
    box.innerHTML =
      '<p class="soft">Googleドライブは未接続のため、比較はまだできません。</p>';
    setGdriveBadge('未接続', false);
    return;
  }
  const c = data.compare.counts || {};
  const mockNote = data.mock
    ? '<p class="soft">お試し（モック）の結果です。実アカウントではありません。</p>'
    : '';
  box.innerHTML = `
    <h3>比較の要約</h3>
    ${mockNote}
    <ul class="plain-list">
      <li>同じ内容（確認済み）: ${escapeHtml(String(c.bothExact ?? 0))}</li>
      <li>似ている候補: ${escapeHtml(String(c.nameSizeCandidates ?? 0))}</li>
      <li>片側のみ: ${escapeHtml(String(c.oneSideOnly ?? 0))}</li>
      <li>未確認: ${escapeHtml(String(c.unconfirmed ?? 0))}</li>
      <li>保留: ${escapeHtml(String(c.held ?? 0))}</li>
    </ul>
    <p class="soft">削除・移行はできません。調べるだけです。</p>`;
  setGdriveBadge(data.labelJa || '比較結果', true);
}

async function openCrossComparePanel() {
  try {
    $('cloud-title').textContent = 'ワンドライブとGoogleドライブを比べる';
    setCloudStatus('調査中…');
    setGdriveBadge('調査中…', false);
    show('step-cloud');
    // Feed OneDrive survey into compare session when available
    let leftSurveyId = null;
    try {
      const od = await api('/api/onedrive/survey', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      leftSurveyId = od.surveyId || null;
    } catch {
      leftSurveyId = null;
    }
    const folderInput = $('gdrive-folder-id');
    const folderId = folderInput ? String(folderInput.value || '').trim() : '';
    const data = await api('/api/compare/cross', {
      method: 'POST',
      body: JSON.stringify({
        leftSurveyId,
        folderId: folderId || undefined,
        buildOneDriveSurvey: !leftSurveyId,
      }),
    });
    setCloudStatus(data.labelJa || data.status || '未接続');
    renderCloudSafety([
      data.message || '調べるだけです。無断でダウンロードしません。',
      '削除・移行はできません',
      '実整理は無効です',
    ]);
    renderCompareSummary(data);
  } catch (err) {
    setCloudStatus('未確認');
    tell(err);
  }
}

/** 接続する = real OAuth path (setup message if client missing). */
$('btn-gdrive-connect').addEventListener('click', async () => {
  try {
    setCloudStatus('接続準備中…');
    const data = await api('/api/google-drive/connect', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    state.googleDrive = data;
    if (data.needsClientSetup) {
      setCloudStatus(data.labelJa || '接続の準備が必要です');
      setGdriveBadge('準備が必要', false);
      renderCloudSafety([
        data.message || 'クライアント設定が必要です',
        'お試しなら今すぐ使えます',
        '調べるだけです。無断でダウンロードしません',
      ]);
      return;
    }
    if (data.authUrl) {
      setCloudStatus(data.labelJa || 'ブラウザで許可してください');
      setGdriveBadge('接続準備中…', false);
      renderCloudSafety([
        data.message || 'ブラウザで許可してください',
        '調べるだけです',
        '無断でダウンロードしません',
      ]);
      if (data.desktopWindow) {
        await api('/api/desktop/open-browser', {
          method: 'POST',
          body: JSON.stringify({ url: data.authUrl }),
        });
      } else {
        window.open(data.authUrl, '_blank', 'noopener,noreferrer');
      }
      return;
    }
    setCloudStatus(data.labelJa || '接続済み');
    setGdriveBadge(data.labelJa || '接続済み', true);
    renderCloudSafety([
      data.message || '接続しました',
      '調べるだけです',
      '無断でダウンロードしません',
    ]);
  } catch (err) {
    setCloudStatus('未接続');
    tell(err);
  }
});

/** お試し = mock, clearly labeled. */
$('btn-gdrive-trial').addEventListener('click', async () => {
  try {
    setCloudStatus('お試し接続中…');
    const data = await api('/api/google-drive/connect-trial', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    state.googleDrive = data;
    setCloudStatus(data.labelJa || '接続済み（お試し）');
    setGdriveBadge(data.labelJa || '接続済み（お試し）', true);
    renderCloudSafety([
      data.message || 'お試し接続しました（モック）',
      '実アカウントにはつながっていません',
      '調べるだけです。無断でダウンロードしません',
    ]);
  } catch (err) {
    setCloudStatus('未接続');
    tell(err);
  }
});

$('btn-gdrive-disconnect').addEventListener('click', async () => {
  try {
    const data = await api('/api/google-drive/disconnect', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    setCloudStatus(data.labelJa || '未接続');
    setGdriveBadge('未接続', false);
    $('cloud-compare-box').classList.add('hidden');
    $('cloud-compare-box').innerHTML = '';
  } catch (err) {
    tell(err);
  }
});

$('btn-gdrive-survey').addEventListener('click', async () => {
  try {
    setCloudStatus('調査中…');
    const folderInput = $('gdrive-folder-id');
    const folderId = folderInput ? String(folderInput.value || '').trim() : '';
    const data = await api('/api/google-drive/survey', {
      method: 'POST',
      body: JSON.stringify({ folderId: folderId || undefined }),
    });
    setCloudStatus(data.labelJa || (data.ok ? '調査完了' : '未接続'));
    const box = $('cloud-compare-box');
    box.classList.remove('hidden');
    if (data.surveyId) {
      const mockLabel = data.mock ? '（お試し）' : '';
      box.innerHTML = `<p>調べました${escapeHtml(mockLabel)}: ${escapeHtml(String(data.fileCount ?? 0))} 件</p>
        <p class="soft">${escapeHtml(data.message || '')}</p>`;
      state.lastDriveSurveyId = data.surveyId;
    } else {
      box.innerHTML = `<p class="soft">${escapeHtml(data.message || '未接続')}</p>`;
    }
  } catch (err) {
    setCloudStatus('未確認');
    tell(err);
  }
});

$('btn-cloud-compare').addEventListener('click', () => {
  openCrossComparePanel();
});

async function boot() {
  const dash = await api('/api/dashboard');
  state.csrf = dash.csrfToken;
  state.testDataDir = dash.testDataDir || '';
  state.oneDriveRoot = dash.provider?.root?.path || '';
  state.googleDrive = dash.googleDrive || null;
  setGdriveBadge(
    dash.googleDrive?.root?.labelJa || '未接続',
    dash.googleDrive?.root?.connected === true,
  );
  const modes = await api('/api/modes');
  state.modes = modes.modes || [];

  state.history = dash.history || { lastTargets: null, jobs: [] };
  renderHistory();
  if (state.history.lastTargets) {
    $('history-note').textContent =
      '前回の場所は「前回と同じ場所を調べる」から開けます。始める前に、もう一度確認します。';
  }

  // Testdata-only deep links for UI screenshots / demos (never real folders)
  const params = new URLSearchParams(location.search);
  const screen = params.get('screen');
  if (screen === 'select' || screen === 'confirm' || screen === 'results') {
    state.modeId = 'A';
    state.place = 'testdata';
    state.folders = state.testDataDir ? [state.testDataDir] : [];
    state.files = [];
    state.reference = null;
    configureSelectUi();
    renderChosen();
    if (screen === 'select') {
      show('step-select');
    } else if (screen === 'confirm') {
      const confirm = await api('/api/scope/confirm', {
        method: 'POST',
        body: JSON.stringify({
          modeId: 'A',
          folders: state.folders,
          files: [],
          reference: null,
        }),
      });
      state.confirm = confirm;
      $('consent-row').classList.add('hidden');
      const labels = confirm.easyLabels || {};
      $('confirm-box').innerHTML = `
        <p><strong>やり方:</strong> ${escapeHtml(labels.mode || '')}</p>
        <p>${escapeHtml(confirm.confirmMessage || '')}</p>
        <p><strong>フォルダ:</strong> テスト用</p>`;
      show('step-confirm');
    } else if (screen === 'results') {
      const started = await api('/api/job/start', {
        method: 'POST',
        body: JSON.stringify({
          modeId: 'A',
          folders: state.folders,
          files: [],
          allowContentAnalysis: true,
        }),
      });
      if (started.ok) {
        show('step-progress');
        startPoll();
      }
    }
  }
}

for (const btn of document.querySelectorAll('.place-card')) {
  btn.addEventListener('click', () => enterPlace(btn.dataset.place));
}

function goHome() {
  show('step-home');
}

function renderHistory() {
  const jobs = state.history?.jobs || [];
  const last = state.history?.lastTargets;
  const places = []
    .concat(last?.folders || [])
    .concat(last?.files || []);
  const lastLine = places.length
    ? `<p>前回の場所: ${places.map((p) => escapeHtml(p)).join('、')}</p>`
    : '<p>前回の場所はまだありません。</p>';
  const list = jobs.length
    ? `<ul class="plain-list">${jobs
        .slice(0, 8)
        .map(
          (j) =>
            `<li>${escapeHtml(j.at || '')} — ${escapeHtml(j.message || j.error || '調べました')}</li>`,
        )
        .join('')}</ul>`
    : '<p class="soft">調査履歴はまだありません。</p>';
  $('history-list').innerHTML = lastLine + list;
  $('history-box').innerHTML = `<h3>最近の調べ</h3>${list}`;
}

function replayLast() {
  const last = state.history?.lastTargets;
  const places = []
    .concat(last?.folders || [])
    .concat(last?.files || []);
  if (!last || !places.length) {
    tell(
      new Error('前回調べた場所はまだありません。'),
      'まず「写真・動画を調べる」か「フォルダ・書類を調べる」を押してください。',
    );
    return;
  }
  state.modeId = last.modeId || 'A';
  state.place = 'folder';
  state.folders = [...(last.folders || [])];
  state.files = [...(last.files || [])];
  state.reference = last.reference || null;
  configureSelectUi();
  renderChosen();
  $('btn-confirm').click();
}

$('btn-back-home').addEventListener('click', goHome);
$('btn-header-home').addEventListener('click', goHome);
$('btn-cloud-pick-back').addEventListener('click', goHome);
$('btn-help-back').addEventListener('click', goHome);
$('btn-history-back').addEventListener('click', goHome);
$('btn-settings-back').addEventListener('click', goHome);
$('btn-progress-home').addEventListener('click', goHome);
$('btn-back-select').addEventListener('click', () => show('step-select'));
$('btn-cloud-back').addEventListener('click', goHome);
$('btn-help').addEventListener('click', () => show('step-help'));
$('btn-history').addEventListener('click', () => {
  renderHistory();
  show('step-history');
});
$('btn-settings').addEventListener('click', () => show('step-settings'));
$('btn-last').addEventListener('click', replayLast);
$('btn-dismiss-help').addEventListener('click', () => {
  $('first-help').classList.add('hidden');
  try {
    localStorage.setItem(HELP_KEY, '1');
  } catch {
    /* ignore */
  }
});
try {
  if (localStorage.getItem(HELP_KEY) === '1') $('first-help').classList.add('hidden');
} catch {
  /* ignore */
}
for (const input of document.querySelectorAll('input[name="text-size"]')) {
  input.addEventListener('change', () => {
    if (input.checked) applyTextSize(input.value);
  });
}
$('btn-again').addEventListener('click', () => {
  state.confirm = null;
  state.allowContentAnalysis = false;
  goHome();
});

$('btn-use-testdata').addEventListener('click', () => {
  state.modeId = 'A';
  state.place = 'testdata';
  state.folders = state.testDataDir ? [state.testDataDir] : [];
  state.files = [];
  state.reference = null;
  configureSelectUi();
  renderChosen();
  show('step-select');
});

$('btn-find-similar').addEventListener('click', () => {
  state.modeId = 'D';
  state.place = 'similar';
  state.folders = [];
  state.files = [];
  state.reference = null;
  configureSelectUi();
  renderChosen();
  show('step-select');
});

async function pickFolder() {
  const data = await api('/api/pick/folder', {
    method: 'POST',
    body: JSON.stringify({}),
  });
  if (data.folder) {
    if (!state.folders.includes(data.folder)) state.folders.push(data.folder);
    if (state.folders.length >= 2) state.modeId = 'B';
    configureSelectUi();
    renderChosen();
  }
}

$('btn-pick-folder').addEventListener('click', async () => {
  try {
    await pickFolder();
  } catch (err) {
    tell(err);
  }
});
$('btn-add-folder').addEventListener('click', async () => {
  try {
    await pickFolder();
  } catch (err) {
    tell(err);
  }
});

$('btn-pick-files').addEventListener('click', async () => {
  try {
    const data = await api('/api/pick/files', {
      method: 'POST',
      body: JSON.stringify({ multiselect: true }),
    });
    for (const f of data.files || []) {
      if (!state.files.includes(f)) state.files.push(f);
    }
    renderChosen();
  } catch (err) {
    tell(err);
  }
});

$('btn-pick-ref').addEventListener('click', async () => {
  try {
    const data = await api('/api/pick/files', {
      method: 'POST',
      body: JSON.stringify({ multiselect: false }),
    });
    if (data.files?.[0]) {
      state.reference = data.files[0];
      renderChosen();
    }
  } catch (err) {
    tell(err);
  }
});

const dz = $('dropzone');
dz.addEventListener('dragover', (e) => {
  e.preventDefault();
  dz.classList.add('active');
});
dz.addEventListener('dragleave', () => dz.classList.remove('active'));
dz.addEventListener('drop', async (e) => {
  e.preventDefault();
  dz.classList.remove('active');
  const paths = [];
  for (const file of e.dataTransfer.files || []) {
    if (file.path) paths.push(file.path);
  }
  if (!paths.length) {
    tell(
      new Error('ここに置いただけでは場所が分かりません。'),
      '上の「フォルダを選ぶ」を押してください。写真やファイルは消えていません。',
    );
    return;
  }
  try {
    const data = await api('/api/paths/normalize', {
      method: 'POST',
      body: JSON.stringify({ paths }),
    });
    for (const f of data.folders || []) {
      if (!state.folders.includes(f)) state.folders.push(f);
    }
    for (const f of data.files || []) {
      if (!state.files.includes(f)) state.files.push(f);
    }
    if (state.folders.length >= 2 && state.modeId === 'A') state.modeId = 'B';
    renderChosen();
  } catch (err) {
    tell(err);
  }
});

$('btn-confirm').addEventListener('click', async () => {
  try {
    const confirm = await api('/api/scope/confirm', {
      method: 'POST',
      body: JSON.stringify({
        modeId: state.modeId,
        folders: state.folders,
        files: state.files,
        reference: state.reference,
        allowContentAnalysis: false,
      }),
    });
    if (!confirm.ok) {
      tell(
        new Error((confirm.errors || []).join('\n') || '選んだ場所を確認してください'),
      );
      return;
    }
    state.confirm = confirm;
    state.allowContentAnalysis = false;
    $('chk-content-consent').checked = false;
    const consentRow = $('consent-row');
    if (confirm.needsContentConsent) {
      consentRow.classList.remove('hidden');
    } else {
      consentRow.classList.add('hidden');
    }
    const labels = confirm.easyLabels || {};
    $('confirm-box').innerHTML = `
      <p><strong>やり方:</strong> ${escapeHtml(labels.mode || '')}</p>
      <p>${escapeHtml(confirm.confirmMessage || '')}</p>
      ${
        labels.folders?.length
          ? `<p><strong>フォルダ:</strong> ${labels.folders.map(escapeHtml).join('、')}</p>`
          : ''
      }
      ${
        labels.files?.length
          ? `<p><strong>ファイル:</strong> ${labels.files.map(escapeHtml).join('、')}</p>`
          : ''
      }
      ${
        labels.reference
          ? `<p><strong>基準:</strong> ${escapeHtml(labels.reference)}</p>`
          : ''
      }
    `;
    show('step-confirm');
  } catch (err) {
    tell(err);
  }
});

$('btn-run').addEventListener('click', async () => {
  try {
    const wantContent = $('chk-content-consent')?.checked === true;
    state.allowContentAnalysis = wantContent;
    let consentId = null;
    // Real data: mint consent via /api/consent first, then start verifies it
    // (job/start must not mint from client flags alone)
    if (state.confirm?.needsContentConsent && wantContent) {
      const issued = await api('/api/consent', {
        method: 'POST',
        body: JSON.stringify({
          modeId: state.modeId,
          folders: state.folders,
          files: state.files,
          reference: state.reference,
          allowContentAnalysis: true,
        }),
      });
      if (!issued.ok || !issued.consentId) {
        throw new Error(issued.error || '同意を取得できませんでした');
      }
      consentId = issued.consentId;
    }
    await api('/api/job/start', {
      method: 'POST',
      body: JSON.stringify({
        modeId: state.modeId,
        folders: state.folders,
        files: state.files,
        reference: state.reference,
        consentId,
        // Testdata: no consent id; server allows content without minting from flags
        allowContentAnalysis: false,
      }),
    });
    show('step-progress');
    startPoll();
  } catch (err) {
    tell(err);
  }
});

$('btn-cancel').addEventListener('click', async () => {
  try {
    await api('/api/job/cancel', { method: 'POST', body: JSON.stringify({}) });
  } catch (err) {
    tell(err);
  }
});

$('btn-protect').addEventListener('click', async () => {
  try {
    await api('/api/protect', {
      method: 'POST',
      body: JSON.stringify({
        path: $('protect-path').value,
        label: $('protect-label').value || undefined,
      }),
    });
    $('protect-path').value = '';
    $('protect-label').value = '';
    await loadResults(state.lastScanRunId);
  } catch (err) {
    tell(err);
  }
});

function paintProgress(job) {
  const place =
    (state.folders && state.folders[0]) ||
    (state.files && state.files[0]) ||
    '選んだ場所';
  $('progress-place').textContent = `調べている場所: ${place}`;
  const message = String(job?.message || '準備しています')
    .replace(/SHA-256/gi, '同じ内容')
    .replace(/ピクセル/g, '見た目');
  $('progress-msg').textContent = message;
  const start = job?.startedAt ? Date.parse(job.startedAt) : state.progressStarted;
  const sec = Number.isFinite(start)
    ? Math.max(0, Math.floor((Date.now() - start) / 1000))
    : 0;
  $('progress-elapsed').textContent = `経過時間: ${Math.floor(sec / 60)}分${sec % 60}秒`;
}

function startPoll() {
  if (state.pollTimer) clearInterval(state.pollTimer);
  state.progressStarted = Date.now();
  state.pollTimer = setInterval(async () => {
    try {
      const job = await api('/api/job');
      paintProgress(job);
      if (!job.running) {
        clearInterval(state.pollTimer);
        state.pollTimer = null;
        if (job.phase === 'cancelled' || job.phase === 'error') {
          tell(
            new Error(job.message || job.error || '調査を中断しました'),
            '写真やファイルは消えていません。ホームへ戻って、もう一度選べます。',
          );
          show('step-confirm');
          return;
        }
        if (job.phase !== 'done') {
          tell(new Error(job.message || '調査が途中で止まりました'));
          show('step-confirm');
          return;
        }
        state.lastScanRunId = job.result?.scanRunId || null;
        await loadResults(state.lastScanRunId);
        show('step-results');
      }
    } catch (err) {
      $('progress-msg').textContent =
        '画面の更新に失敗しました。調査はそのまま続いています。写真やファイルは消えていません。';
    }
  }, 600);
}

async function loadResults(scanRunId) {
  const q = scanRunId ? `?scanRunId=${scanRunId}` : '';
  const data = await api(`/api/results${q}`);
  const cap = data.capacity?.capacitySeparated;
  $('result-summary').innerHTML = [
    ['完全に同じファイル（まだ消しません）', fmtSize(cap?.reclaimable?.confirmed ?? cap?.confirmed)],
    ['見た目が一致する写真（参考）', fmtSize(cap?.reclaimable?.pixelExact ?? cap?.pixelExact)],
    ['似ている写真（参考・未確定）', fmtSize(cap?.reclaimable?.similar ?? cap?.similar)],
    ['大切なファイル', fmtSize(cap?.protectedLogicalBytes)],
  ]
    .map(
      ([label, value]) =>
        `<div class="card"><span class="label">${escapeHtml(label)}</span><span class="value">${escapeHtml(value)}</span></div>`,
    )
    .join('');

  const rec = data.recommendations?.recommend || [];
  const review = data.recommendations?.reviewOnly || [];
  const groups = [
    ...rec.map((r) => ({
      kind: '完全に同じファイル',
      level: 'L3',
      members: [r.keep, ...(r.removeCandidates || [])].filter(Boolean),
      potential_bytes: r.potentialBytes,
      recommendNote: '残す候補があります。まだ消しません',
      keepName: r.keep?.name || '',
    })),
    ...(rec.length
      ? []
      : (data.duplicates?.l3 || []).map((g) => ({ ...g, kind: '完全に同じファイル' }))),
    ...review
      .filter((r) => r.kind === 'pixel_exact' || r.kind === 'similar')
      .slice(0, 30)
      .map((r) => ({
        kind:
          r.kind === 'pixel_exact'
            ? '見た目が一致する写真'
            : '似ている写真',
        level: 'L4',
        members: r.members || [],
        potential_bytes: r.potentialBytes,
        confidence: r.confidence,
        recommendNote:
          r.kind === 'pixel_exact'
            ? '見た目の参考です。消してよい量ではありません'
            : '似ているだけです。消してよい量ではありません',
      })),
    ...(rec.length
      ? []
      : (data.duplicates?.l1 || []).slice(0, 8).map((g) => ({
          ...g,
          kind: '確認が必要なもの',
        }))),
  ];

  state.comparePairs = [];
  $('result-groups').innerHTML = groups.length
    ? groups
        .map((g) => {
          const members = g.members || [];
          const a = members[0];
          const b = members[1];
          const aId = a?.file_id ?? a?.id;
          const bId = b?.file_id ?? b?.id;
          const canCompare =
            g.level === 'L4' && a && b && aId && bId && data.scanRunId;
          if (canCompare) {
            state.comparePairs.push({
              aSrc: `/api/thumb?scanRunId=${encodeURIComponent(data.scanRunId)}&fileId=${encodeURIComponent(aId)}`,
              bSrc: `/api/thumb?scanRunId=${encodeURIComponent(data.scanRunId)}&fileId=${encodeURIComponent(bId)}`,
              aName: a.name || a.path || '左の写真',
              bName: b.name || b.path || '右の写真',
              aMeta: [a.path, a.protected ? '大切なファイル' : ''].filter(Boolean).join(' / '),
              bMeta: [b.path, b.protected ? '大切なファイル' : ''].filter(Boolean).join(' / '),
              reason: g.kind,
            });
          }
          const pairIndex = canCompare ? state.comparePairs.length - 1 : -1;
          return `<article class="group">
            <h4>${escapeHtml(g.kind)}</h4>
            <div class="meta">${members.length} 件 · 参考の容量 ${fmtSize(g.potential_bytes)}${
              g.recommendNote ? ` · ${escapeHtml(g.recommendNote)}` : ''
            }${g.keepName ? ` · 残す候補: ${escapeHtml(g.keepName)}` : ''}</div>
            <ul>${members
              .slice(0, 6)
              .map(
                (m) =>
                  `<li>${escapeHtml(m.name || m.path)}${m.protected ? '（大切なファイル）' : ''}</li>`,
              )
              .join('')}</ul>
            ${
              canCompare
                ? `<button type="button" class="btn-lg compare-btn" data-index="${pairIndex}">ならべて見る</button>`
                : ''
            }
          </article>`;
        })
        .join('')
    : '<p class="soft">同じファイルや似ている写真は見つかりませんでした。写真やファイルは消えていません。</p>';

  for (const btn of $('result-groups').querySelectorAll('.compare-btn')) {
    btn.addEventListener('click', () => showCompare(Number(btn.dataset.index) || 0));
  }

  const rules = data.protectRules || [];
  $('protect-list').innerHTML = rules.length
    ? rules
        .map(
          (r) =>
            `<li>${escapeHtml(r.label || '守り')} — ${escapeHtml(r.path)}</li>`,
        )
        .join('')
    : '<li>まだありません</li>';
}

function showCompare(index) {
  const pair = state.comparePairs[index];
  if (!pair) return;
  state.compareIndex = index;
  $('compare').classList.remove('hidden');
  $('compare-a').src = pair.aSrc;
  $('compare-b').src = pair.bSrc;
  $('compare-a').classList.remove('zoomed');
  $('compare-b').classList.remove('zoomed');
  $('compare-a-cap').textContent = `${pair.aName} / ${pair.aMeta} / ${pair.reason}`;
  $('compare-b-cap').textContent = `${pair.bName} / ${pair.bMeta}`;
  $('compare-prev').disabled = index <= 0;
  $('compare-next').disabled = index >= state.comparePairs.length - 1;
  $('compare').scrollIntoView({ block: 'nearest' });
}

$('compare-prev').addEventListener('click', () => showCompare(state.compareIndex - 1));
$('compare-next').addEventListener('click', () => showCompare(state.compareIndex + 1));
$('compare-zoom').addEventListener('click', () => {
  $('compare-a').classList.toggle('zoomed');
  $('compare-b').classList.toggle('zoomed');
});

boot().catch((err) => {
  document.body.insertAdjacentHTML(
    'afterbegin',
    `<p style="padding:1rem;color:#8a2424">画面を開けませんでした。写真やファイルは消えていません。もう一度アイコンから起動してください。（${escapeHtml(err.message || err)}）</p>`,
  );
});
