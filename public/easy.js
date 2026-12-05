const state = {
  csrf: '',
  modes: [],
  modeId: null,
  folders: [],
  files: [],
  reference: null,
  confirm: null,
  pollTimer: null,
  testDataDir: '',
};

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

function renderModes() {
  $('mode-grid').innerHTML = state.modes
    .map(
      (m) => `<button type="button" class="mode-card" data-mode="${escapeHtml(m.id)}">
        <span class="mode-title">${escapeHtml(m.label)}</span>
        <span class="mode-desc">${escapeHtml(m.description)}</span>
      </button>`,
    )
    .join('');
  for (const btn of $('mode-grid').querySelectorAll('.mode-card')) {
    btn.addEventListener('click', () => {
      state.modeId = btn.dataset.mode;
      state.folders = [];
      state.files = [];
      state.reference = null;
      const mode = state.modes.find((x) => x.id === state.modeId);
      $('btn-pick-folder').style.display = mode?.needsFolders ? '' : 'none';
      $('btn-pick-files').style.display = mode?.needsFiles ? '' : 'none';
      $('btn-pick-ref').style.display = mode?.needsReference ? '' : 'none';
      $('select-hint').textContent = mode?.description || '';
      renderChosen();
      show('step-select');
    });
  }
}

async function boot() {
  const dash = await api('/api/dashboard');
  state.csrf = dash.csrfToken;
  state.testDataDir = dash.testDataDir || '';
  const modes = await api('/api/modes');
  state.modes = modes.modes || [];
  renderModes();

  const hist = dash.history;
  if (hist?.lastTargets) {
    $('history-note').textContent =
      '前回選んだ場所の記録があります。もういちど調べるときは、また確認画面が出ます。';
  }
}

$('btn-start').addEventListener('click', () => show('step-mode'));
$('btn-back-mode').addEventListener('click', () => show('step-mode'));
$('btn-back-select').addEventListener('click', () => show('step-select'));
$('btn-again').addEventListener('click', () => {
  state.confirm = null;
  show('step-mode');
});

$('btn-pick-folder').addEventListener('click', async () => {
  try {
    const data = await api('/api/pick/folder', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    if (data.folder) {
      if (!state.folders.includes(data.folder)) state.folders.push(data.folder);
      renderChosen();
    }
  } catch (err) {
    alert(String(err.message || err));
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
    alert(String(err.message || err));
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
    alert(String(err.message || err));
  }
});

$('btn-use-testdata').addEventListener('click', () => {
  if (state.testDataDir) {
    state.folders = [state.testDataDir];
    renderChosen();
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
  // Browser may not expose full paths; try File.path (Electron-like) or name fallback via API
  for (const file of e.dataTransfer.files || []) {
    if (file.path) paths.push(file.path);
  }
  if (!paths.length) {
    alert(
      'このブラウザではドロップした場所のフルパスが取れません。上の「フォルダを選ぶ」ボタンを使ってください。',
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
    renderChosen();
  } catch (err) {
    alert(String(err.message || err));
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
      }),
    });
    if (!confirm.ok) {
      alert((confirm.errors || []).join('\n') || '選択内容を確認してください');
      return;
    }
    state.confirm = confirm;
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
    alert(String(err.message || err));
  }
});

$('btn-run').addEventListener('click', async () => {
  try {
    await api('/api/job/start', {
      method: 'POST',
      body: JSON.stringify({ confirm: state.confirm }),
    });
    show('step-progress');
    startPoll();
  } catch (err) {
    alert(String(err.message || err));
  }
});

$('btn-cancel').addEventListener('click', async () => {
  try {
    await api('/api/job/cancel', { method: 'POST', body: JSON.stringify({}) });
  } catch (err) {
    alert(String(err.message || err));
  }
});

$('btn-delete-fake').addEventListener('click', async () => {
  try {
    await api('/api/delete', { method: 'POST', body: JSON.stringify({}) });
  } catch (err) {
    alert('消す機能は安全のため使えません。\n' + String(err.message || err));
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
    await loadResults();
  } catch (err) {
    alert(String(err.message || err));
  }
});

function startPoll() {
  if (state.pollTimer) clearInterval(state.pollTimer);
  state.pollTimer = setInterval(async () => {
    try {
      const job = await api('/api/job');
      $('progress-bar').style.width = `${job.progress || 0}%`;
      $('progress-msg').textContent = job.message || '';
      if (!job.running) {
        clearInterval(state.pollTimer);
        state.pollTimer = null;
        if (job.phase === 'cancelled' || job.phase === 'error') {
          alert(job.message || job.error || '終了しました');
          show('step-confirm');
          return;
        }
        await loadResults(job.result?.scanRunId);
        show('step-results');
      }
    } catch (err) {
      $('progress-msg').textContent = String(err.message || err);
    }
  }, 600);
}

async function loadResults(scanRunId) {
  const q = scanRunId ? `?scanRunId=${scanRunId}` : '';
  const data = await api(`/api/results${q}`);
  const cap = data.capacity?.capacitySeparated;
  $('result-summary').innerHTML = [
    ['確定できそうな節約', fmtSize(cap?.confirmed ?? cap?.exact)],
    ['同じ内容（SHA）', fmtSize(cap?.reclaimable?.shaExact ?? cap?.shaExact)],
    ['同じ見た目（ピクセル）', fmtSize(cap?.reclaimable?.pixelExact ?? cap?.pixelExact)],
    ['似ている（参考・未確定）', fmtSize(cap?.reclaimable?.similar ?? cap?.similar)],
    ['守っている容量', fmtSize(cap?.protectedLogicalBytes)],
  ]
    .map(
      ([label, value]) =>
        `<div class="card"><span class="label">${escapeHtml(label)}</span><span class="value">${escapeHtml(value)}</span></div>`,
    )
    .join('');

  const groups = [
    ...(data.duplicates?.l3 || []).map((g) => ({ ...g, kind: '同じ内容' })),
    ...(data.duplicates?.l4 || []).map((g) => ({
      ...g,
      kind: g.confidence === 'image_exact' ? '同じ見た目' : '似ている写真',
    })),
    ...(data.duplicates?.l1 || []).map((g) => ({ ...g, kind: '名前と大きさの候補' })),
  ];

  $('result-groups').innerHTML = groups.length
    ? groups
        .map((g) => {
          const members = g.members || [];
          const canCompare =
            g.level === 'L4' &&
            members.length >= 2 &&
            String(members[0].path || '')
              .toLowerCase()
              .includes('testdata');
          return `<article class="group">
            <h4>${escapeHtml(g.kind)}</h4>
            <div class="meta">${members.length} 件 · 見込み ${fmtSize(g.potential_bytes)} · ${escapeHtml(g.confidence || '')}</div>
            <ul>${members
              .slice(0, 6)
              .map((m) => `<li>${escapeHtml(m.name || m.path)}${m.protected ? '（守り中）' : ''}</li>`)
              .join('')}</ul>
            ${
              canCompare
                ? `<button type="button" class="compare-btn" data-a="${escapeHtml(members[0].path)}" data-b="${escapeHtml(members[1].path)}">ならべて見る</button>`
                : ''
            }
          </article>`;
        })
        .join('')
    : '<p class="soft">見つかった候補はまだありません。</p>';

  for (const btn of $('result-groups').querySelectorAll('.compare-btn')) {
    btn.addEventListener('click', () => {
      const a = btn.dataset.a;
      const b = btn.dataset.b;
      $('compare').classList.remove('hidden');
      $('compare-a').src = `/api/thumb?path=${encodeURIComponent(a)}`;
      $('compare-b').src = `/api/thumb?path=${encodeURIComponent(b)}`;
      $('compare-a-cap').textContent = a;
      $('compare-b-cap').textContent = b;
    });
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

boot().catch((err) => {
  document.body.insertAdjacentHTML(
    'afterbegin',
    `<p style="padding:1rem;color:#9a3b3b">起動エラー: ${escapeHtml(err.message || err)}</p>`,
  );
});
