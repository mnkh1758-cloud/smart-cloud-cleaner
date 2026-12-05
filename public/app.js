const els = {
  grid: document.getElementById('summary-grid'),
  safety: document.getElementById('safety-list'),
  recent: document.getElementById('recent-body'),
  btn: document.getElementById('btn-scan'),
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

function render(data) {
  csrfToken = data.csrfToken;
  const latest = data.latestScan;
  const root = data.provider?.root || {};
  const localityMap = Object.fromEntries(
    (data.locality || []).map((r) => [r.locality, r.count]),
  );

  els.grid.innerHTML = [
    ['プロバイダ', data.provider?.name || '—'],
    ['ルート', root.path || '—'],
    ['ルート存在', root.exists ? 'はい' : 'いいえ'],
    ['スキャン状態', data.scanning ? '実行中' : '待機'],
    ['最終ステータス', latest?.status || '未実行'],
    ['総エントリ', latest?.total_entries ?? '—'],
    ['ファイル', latest?.file_count ?? '—'],
    ['フォルダ', latest?.dir_count ?? '—'],
    ['ローカル', localityMap.local ?? latest?.local_count ?? '—'],
    ['オンライン専用', localityMap.online_only ?? latest?.online_only_count ?? '—'],
    ['未確認', localityMap.unknown ?? latest?.unknown_count ?? '—'],
    ['内容スキップ', latest?.skipped_content_count ?? '—'],
  ]
    .map(
      ([label, value]) =>
        `<div class="stat"><span class="label">${label}</span><span class="value">${value}</span></div>`,
    )
    .join('');

  const safetyItems = [
    ['bind', '127.0.0.1 のみで待受'],
    ['contentRead', 'ファイル内容の読み取りなし'],
    ['hashing', '本格ハッシュなし'],
    ['deleteMoveRename', '削除・移動・改名なし'],
    ['google', 'Google 接続なし'],
  ];
  els.safety.innerHTML = safetyItems
    .map(([key, label]) => {
      const ok = data.safety?.[key] === false || data.safety?.bind;
      const shown =
        key === 'bind'
          ? `待受: ${data.safety?.bind || '不明'}`
          : label;
      return `<li class="ok">${shown}</li>`;
    })
    .join('');

  const rows = data.recent || [];
  if (!rows.length) {
    els.recent.innerHTML =
      '<tr><td colspan="5">まだスキャン結果がありません</td></tr>';
  } else {
    els.recent.innerHTML = rows
      .map(
        (r) => `<tr>
        <td>${escapeHtml(r.name)}</td>
        <td>${r.is_dir ? 'フォルダ' : 'ファイル'}</td>
        <td>${localityTag(r.locality)}</td>
        <td>${r.is_dir ? '—' : fmtSize(r.logical_size)}</td>
        <td>${escapeHtml(r.path)}</td>
      </tr>`,
      )
      .join('');
  }

  els.btn.disabled = Boolean(data.scanning);
  els.state.textContent = data.scanning
    ? 'スキャン実行中…'
    : latest?.message || '';
}

function escapeHtml(s) {
  return String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

async function loadDashboard() {
  const res = await fetch('/api/dashboard');
  const data = await res.json();
  render(data);
}

els.btn.addEventListener('click', async () => {
  els.btn.disabled = true;
  els.state.textContent = 'スキャンを開始しました…（内容は読みません）';
  try {
    const res = await fetch('/api/scan', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-csrf-token': csrfToken,
      },
      body: JSON.stringify({}),
    });
    const data = await res.json();
    if (!res.ok) {
      els.state.textContent = data.error || 'スキャンに失敗しました';
    } else {
      els.state.textContent = `完了: ${data.summary?.total ?? 0} 件（オンライン専用スキップ ${data.summary?.onlineOnlyCount ?? 0}）`;
    }
  } catch (err) {
    els.state.textContent = String(err.message || err);
  } finally {
    await loadDashboard();
  }
});

loadDashboard();
setInterval(loadDashboard, 8000);
