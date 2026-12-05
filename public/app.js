const els = {
  grid: document.getElementById('summary-grid'),
  capacity: document.getElementById('capacity-grid'),
  safety: document.getElementById('safety-list'),
  recent: document.getElementById('recent-body'),
  dupBody: document.getElementById('dup-body'),
  dupSummary: document.getElementById('dup-summary'),
  protectList: document.getElementById('protect-list'),
  protectPath: document.getElementById('protect-path'),
  protectLabel: document.getElementById('protect-label'),
  btn: document.getElementById('btn-scan'),
  btnTest: document.getElementById('btn-scan-test'),
  btnEngine: document.getElementById('btn-engine'),
  btnL1: document.getElementById('btn-l1'),
  btnSha: document.getElementById('btn-sha'),
  btnImage: document.getElementById('btn-image'),
  btnMockWeb: document.getElementById('btn-mock-web'),
  btnReport: document.getElementById('btn-report'),
  btnProtect: document.getElementById('btn-protect-add'),
  state: document.getElementById('scan-state'),
};

let csrfToken = '';

function fmtSize(n) {
  if (n == null) return '—';
  const num = Number(n);
  if (Number.isNaN(num)) return '—';
  if (num < 1024) return `${num} B`;
  if (num < 1024 ** 2) return `${(num / 1024).toFixed(1)} KB`;
  if (num < 1024 ** 3) return `${(num / 1024 ** 2).toFixed(1)} MB`;
  return `${(num / 1024 ** 3).toFixed(2)} GB`;
}

function localityTag(locality) {
  const cls =
    locality === 'online_only'
      ? 'tag online'
      : locality === 'local'
        ? 'tag local'
        : 'tag';
  const label =
    locality === 'online_only'
      ? 'オンライン専用'
      : locality === 'local'
        ? 'ローカル'
        : '未確認';
  return `<span class="${cls}">${label}</span>`;
}

function escapeHtml(s) {
  return String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.method && options.method !== 'GET') {
    headers['Content-Type'] = 'application/json';
    headers['x-csrf-token'] = csrfToken;
  }
  const res = await fetch(path, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function render(data) {
  csrfToken = data.csrfToken;
  const latest = data.latestScan;
  const root = data.provider?.root || {};
  const localityMap = Object.fromEntries(
    (data.locality || []).map((r) => [r.locality, r.count]),
  );
  const cap = data.capacity?.capacitySeparated;

  els.grid.innerHTML = [
    ['製品', data.appName || 'Smart Cleaner'],
    ['工程', data.phase || '—'],
    ['プロバイダ', data.provider?.name || '—'],
    ['ルート', root.path || '—'],
    ['スキャン状態', data.scanning ? '実行中' : '待機'],
    ['最終ステータス', latest?.status || '未実行'],
    ['総エントリ', latest?.total_entries ?? '—'],
    ['ファイル', latest?.file_count ?? '—'],
    ['ローカル', localityMap.local ?? latest?.local_count ?? '—'],
    ['オンライン専用', localityMap.online_only ?? latest?.online_only_count ?? '—'],
    ['未確認', localityMap.unknown ?? latest?.unknown_count ?? '—'],
    ['保護ルール', (data.protectRules || []).length],
    ['L1 グループ', (data.duplicates?.l1 || []).length],
  ]
    .map(
      ([label, value]) =>
        `<div class="stat"><span class="label">${label}</span><span class="value">${escapeHtml(String(value))}</span></div>`,
    )
    .join('');

  els.capacity.innerHTML = cap
    ? [
        ['論理合計', fmtSize(cap.logicalBytes)],
        ['オンディスク', fmtSize(cap.onDiskBytes)],
        ['ローカル論理', fmtSize(cap.localLogicalBytes)],
        ['オンライン専用論理', fmtSize(cap.onlineOnlyLogicalBytes)],
        ['保護論理', fmtSize(cap.protectedLogicalBytes)],
        ['確定削減(confirmed)', fmtSize(cap.reclaimable?.confirmed ?? cap.confirmed)],
        ['削減見込み(SHA)', fmtSize(cap.reclaimable?.shaExact)],
        ['削減見込み(ピクセル)', fmtSize(cap.reclaimable?.pixelExact)],
        ['削減見込み(類似・未確定)', fmtSize(cap.reclaimable?.similar)],
        ['削減見込み(疑い)', fmtSize(cap.reclaimable?.suspect)],
      ]
        .map(
          ([label, value]) =>
            `<div class="stat"><span class="label">${label}</span><span class="value">${escapeHtml(String(value))}</span></div>`,
        )
        .join('')
    : '<div class="stat"><span class="label">状態</span><span class="value">未計算</span></div>';

  const crit = data.safety?.critical || {};
  els.safety.innerHTML = [
    `待受: ${data.safety?.bind || '不明'}`,
    `起動時自動調査: ${data.safety?.autoScanOnStart ? 'あり(違反)' : 'なし'}`,
    'ファイル内容の読み取り: 実 OneDrive ではなし',
    `ハッシュ: ${data.safety?.hashing || '制限付き'}`,
    `画像解析: ${data.safety?.imageAnalysis || '制限付き'} (${(data.safety?.imageFormats || []).join(', ')})`,
    '削除・移動・改名なし',
    'Google 接続なし',
    `書き込み先: ${(data.safety?.writeRoots || []).join(', ')}`,
    `重大安全 A:${crit.A_noAutoScanOnStart ? 'OK' : 'NG'} B:${crit.B_destructiveActionsBlocked ? 'OK' : 'NG'} C:${crit.C_onedriveContentAndImageGated ? 'OK' : 'NG'} D:${crit.D_writeRootsLimited ? 'OK' : 'NG'} E:${crit.E_localhostOnly ? 'OK' : 'NG'} F:${crit.F_pathCanonicalAndDb ? 'OK' : 'NG'}`,
    `実データ内容解析: ${data.safety?.realDataAnalysis || 'blocked'}`,
  ]
    .map((t) => `<li class="ok">${escapeHtml(t)}</li>`)
    .join('');

  const rules = data.protectRules || [];
  els.protectList.innerHTML = rules.length
    ? rules
        .map(
          (r) =>
            `<li class="ok">${escapeHtml(r.label || '')} — <code>${escapeHtml(r.path)}</code> (${escapeHtml(r.mode)})</li>`,
        )
        .join('')
    : '<li>未登録</li>';

  const groups = [
    ...(data.duplicates?.l1 || []).map((g) => ({ ...g, level: 'L1' })),
    ...(data.duplicates?.l3 || []).map((g) => ({ ...g, level: 'L3' })),
    ...(data.duplicates?.l4 || []).map((g) => ({ ...g, level: 'L4' })),
  ];
  els.dupSummary.textContent = groups.length
    ? `${groups.length} グループ（表示は最大分）`
    : '未生成（エンジン一括 / L1 / SHA-256 / 画像類似 ボタンで作成）';
  els.dupBody.innerHTML = groups.length
    ? groups
        .map(
          (g) => `<tr>
        <td>${escapeHtml(g.level)}</td>
        <td>${escapeHtml(g.confidence)}</td>
        <td>${g.member_count}</td>
        <td>${fmtSize(g.potential_bytes)}</td>
        <td><code>${escapeHtml(String(g.group_key).slice(0, 80))}</code></td>
      </tr>`,
        )
        .join('')
    : '<tr><td colspan="5">まだありません</td></tr>';

  const rows = data.recent || [];
  els.recent.innerHTML = rows.length
    ? rows
        .map(
          (r) => `<tr>
        <td>${escapeHtml(r.name)}</td>
        <td>${r.is_dir ? 'フォルダ' : 'ファイル'}</td>
        <td>${localityTag(r.locality)}</td>
        <td>${r.is_dir ? '—' : fmtSize(r.logical_size)}</td>
        <td>${escapeHtml(r.path)}</td>
      </tr>`,
        )
        .join('')
    : '<tr><td colspan="5">まだスキャン結果がありません</td></tr>';

  const busy = Boolean(data.scanning);
  els.btn.disabled = busy;
  els.btnTest.disabled = busy;
  els.btnEngine.disabled = busy;
  els.btnL1.disabled = busy || !latest?.id;
  els.btnSha.disabled = busy || !latest?.id;
  els.btnImage.disabled = busy || !latest?.id;
  els.btnMockWeb.disabled = busy;
  els.btnReport.disabled = busy || !latest?.id;
  els.state.textContent = data.scanning
    ? 'スキャン実行中…'
    : latest?.message || '';
}

async function loadDashboard() {
  const data = await api('/api/dashboard');
  render(data);
}

els.btnEngine.addEventListener('click', async () => {
  els.btnEngine.disabled = true;
  els.state.textContent = 'testdata エンジン実行中…';
  try {
    const data = await api('/api/engine/run', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    els.state.textContent = `エンジン完了: L1 ${data.l1?.built?.groupCount ?? 0} / L3 ${data.l3?.built?.groupCount ?? 0} / L4 ${data.l4?.built?.groupCount ?? 0} / Web保護+${data.webProtect?.added ?? 0}`;
  } catch (err) {
    els.state.textContent = String(err.message || err);
  } finally {
    await loadDashboard();
  }
});

els.btn.addEventListener('click', async () => {
  els.btn.disabled = true;
  els.state.textContent = 'OneDrive メタデータスキャン開始…';
  try {
    const data = await api('/api/scan', {
      method: 'POST',
      body: JSON.stringify({ target: 'onedrive' }),
    });
    els.state.textContent = `完了: ${data.summary?.total ?? 0} 件（オンライン専用 ${data.summary?.onlineOnlyCount ?? 0}）`;
  } catch (err) {
    els.state.textContent = String(err.message || err);
  } finally {
    await loadDashboard();
  }
});

els.btnTest.addEventListener('click', async () => {
  els.btnTest.disabled = true;
  els.state.textContent = 'testdata スキャン開始…';
  try {
    const data = await api('/api/scan', {
      method: 'POST',
      body: JSON.stringify({ target: 'testdata' }),
    });
    els.state.textContent = `testdata 完了: ${data.summary?.total ?? 0} 件`;
  } catch (err) {
    els.state.textContent = String(err.message || err);
  } finally {
    await loadDashboard();
  }
});

els.btnL1.addEventListener('click', async () => {
  try {
    const data = await api('/api/duplicates/l1', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    els.state.textContent = `L1: ${data.built?.groupCount ?? 0} グループ`;
  } catch (err) {
    els.state.textContent = String(err.message || err);
  } finally {
    await loadDashboard();
  }
});

els.btnSha.addEventListener('click', async () => {
  try {
    const data = await api('/api/duplicates/sha256', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    els.state.textContent = `L3: ${data.built?.groupCount ?? 0} グループ（hashed ${data.built?.hashed ?? 0} / skipped ${data.built?.skipped ?? 0}）`;
  } catch (err) {
    els.state.textContent = String(err.message || err);
  } finally {
    await loadDashboard();
  }
});

els.btnImage.addEventListener('click', async () => {
  try {
    const data = await api('/api/duplicates/image', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    els.state.textContent = `L4: ${data.built?.groupCount ?? 0} グループ（analyzed ${data.built?.analyzed ?? 0} / skipped ${data.built?.skipped ?? 0}）`;
  } catch (err) {
    els.state.textContent = String(err.message || err);
  } finally {
    await loadDashboard();
  }
});

els.btnMockWeb.addEventListener('click', async () => {
  try {
    const data = await api('/api/protect/mock-web', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    els.state.textContent = `模擬Web保護: +${data.added ?? 0}（参照 ${data.refs ?? 0}）`;
  } catch (err) {
    els.state.textContent = String(err.message || err);
  } finally {
    await loadDashboard();
  }
});

els.btnReport.addEventListener('click', async () => {
  try {
    const data = await api('/api/report/capacity', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    els.state.textContent = `レポート保存: ${data.file}`;
  } catch (err) {
    els.state.textContent = String(err.message || err);
  } finally {
    await loadDashboard();
  }
});

els.btnProtect.addEventListener('click', async () => {
  try {
    await api('/api/protect', {
      method: 'POST',
      body: JSON.stringify({
        path: els.protectPath.value,
        label: els.protectLabel.value || undefined,
      }),
    });
    els.protectPath.value = '';
    els.protectLabel.value = '';
    els.state.textContent = '保護ルールを登録しました';
  } catch (err) {
    els.state.textContent = String(err.message || err);
  } finally {
    await loadDashboard();
  }
});

loadDashboard();
setInterval(loadDashboard, 8000);
