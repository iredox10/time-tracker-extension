// dashboard.js

// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatSeconds(s) {
  s = Math.floor(s || 0);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${sec}s`;
  return `${sec}s`;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getToday() {
  return new Date().toISOString().slice(0, 10);
}

function formatDateLabel(dateStr) {
  const today = getToday();
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  if (dateStr === today) return 'Today — ' + new Date(dateStr + 'T00:00:00').toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  if (dateStr === yesterday) return 'Yesterday — ' + new Date(dateStr + 'T00:00:00').toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  return new Date(dateStr + 'T00:00:00').toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
}

async function getDay(date) {
  return new Promise(resolve => {
    chrome.storage.local.get([date], r => resolve(r[date] || {}));
  });
}

async function getSettings() {
  return new Promise(resolve => {
    chrome.storage.local.get(['settings'], r => resolve(r.settings || { limits: {}, limitAlerts: true }));
  });
}

async function getAllDays() {
  return new Promise(resolve => {
    chrome.storage.local.get(null, r => {
      const days = {};
      for (const [k, v] of Object.entries(r)) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(k)) days[k] = v;
      }
      resolve(days);
    });
  });
}

function parseDayData(day) {
  const domains = [];
  const pages = [];
  let browserTotal = day['_browser_total'] || 0;

  for (const [k, v] of Object.entries(day)) {
    if (k === '_browser_total') continue;
    if (k.startsWith('url|')) {
      pages.push({ url: k.slice(4), seconds: v });
    } else {
      domains.push({ domain: k, seconds: v });
    }
  }

  domains.sort((a, b) => b.seconds - a.seconds);
  pages.sort((a, b) => b.seconds - a.seconds);

  return { domains, pages, browserTotal };
}

// ─── State ────────────────────────────────────────────────────────────────────

let currentDate = getToday();
let currentView = 'overview';

// ─── Nav & date controls ──────────────────────────────────────────────────────

document.querySelectorAll('.nav-item').forEach(el => {
  el.addEventListener('click', e => {
    e.preventDefault();
    document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
    el.classList.add('active');
    currentView = el.dataset.view;
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
    document.getElementById('view-' + currentView).classList.add('active');
    renderCurrentView();
  });
});

document.getElementById('prev-day').addEventListener('click', () => {
  const d = new Date(currentDate + 'T00:00:00');
  d.setDate(d.getDate() - 1);
  currentDate = d.toISOString().slice(0, 10);
  updateDateUI();
  renderCurrentView();
});

document.getElementById('next-day').addEventListener('click', () => {
  const today = getToday();
  if (currentDate >= today) return;
  const d = new Date(currentDate + 'T00:00:00');
  d.setDate(d.getDate() + 1);
  currentDate = d.toISOString().slice(0, 10);
  updateDateUI();
  renderCurrentView();
});

document.getElementById('date-picker').addEventListener('change', e => {
  if (e.target.value) {
    currentDate = e.target.value;
    updateDateUI();
    renderCurrentView();
  }
});

document.getElementById('btn-options').addEventListener('click', e => {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
});

function updateDateUI() {
  document.getElementById('current-date-label').textContent = formatDateLabel(currentDate);
  document.getElementById('date-picker').value = currentDate;
  const nextBtn = document.getElementById('next-day');
  nextBtn.disabled = currentDate >= getToday();
  nextBtn.style.opacity = currentDate >= getToday() ? '0.3' : '1';
}

// ─── Render dispatcher ────────────────────────────────────────────────────────

async function renderCurrentView() {
  const day = await getDay(currentDate);
  const { domains, pages, browserTotal } = parseDayData(day);
  const settings = await getSettings();

  switch (currentView) {
    case 'overview': renderOverview(domains, pages, browserTotal); break;
    case 'sites': renderSites(domains, browserTotal, settings); break;
    case 'pages': renderPages(pages, document.getElementById('page-search').value); break;
    case 'summary': renderSummary(domains, pages, browserTotal); break;
    case 'export': initExport(); break;
  }
}

// ─── Overview ─────────────────────────────────────────────────────────────────

function renderOverview(domains, pages, browserTotal) {
  document.getElementById('ov-browser-total').textContent = formatSeconds(browserTotal);
  document.getElementById('ov-sites-count').textContent = domains.length;
  document.getElementById('ov-pages-count').textContent = pages.length;
  document.getElementById('ov-top-site').textContent = domains.length > 0 ? domains[0].domain : '—';

  const container = document.getElementById('ov-top-domains');
  if (domains.length === 0) {
    container.innerHTML = '<p style="color:#555577;text-align:center;padding:20px 0">No data for this day.</p>';
    return;
  }

  const top = domains.slice(0, 10);
  const max = top[0].seconds;
  container.innerHTML = top.map(({ domain, seconds }) => {
    const pct = max > 0 ? Math.round((seconds / max) * 100) : 0;
    return `
      <div class="domain-row">
        <div class="domain-row-header">
          <span class="domain-name">${escapeHtml(domain)}</span>
          <span class="domain-time">${formatSeconds(seconds)}</span>
        </div>
        <div class="bar-bg"><div class="bar-fill" style="width:${pct}%"></div></div>
      </div>`;
  }).join('');
}

// ─── Sites ────────────────────────────────────────────────────────────────────

function renderSites(domains, browserTotal, settings) {
  const tbody = document.getElementById('sites-tbody');
  if (domains.length === 0) {
    tbody.innerHTML = '<tr class="empty-row"><td colspan="4">No data for this day.</td></tr>';
    return;
  }

  tbody.innerHTML = domains.map(({ domain, seconds }) => {
    const pct = browserTotal > 0 ? ((seconds / browserTotal) * 100).toFixed(1) : '0.0';
    const limit = settings.limits[domain];
    let limitCell = '<span class="limit-badge limit-none">—</span>';
    if (limit) {
      if (seconds >= limit) {
        limitCell = `<span class="limit-badge limit-over">Over ${formatSeconds(limit)}</span>`;
      } else {
        limitCell = `<span class="limit-badge limit-ok">${formatSeconds(seconds)} / ${formatSeconds(limit)}</span>`;
      }
    }
    return `<tr>
      <td>${escapeHtml(domain)}</td>
      <td>${formatSeconds(seconds)}</td>
      <td class="pct-cell">${pct}%</td>
      <td>${limitCell}</td>
    </tr>`;
  }).join('');
}

// ─── Pages ────────────────────────────────────────────────────────────────────

let allPages = [];

function renderPages(pages, filter) {
  allPages = pages;
  const tbody = document.getElementById('pages-tbody');
  const filtered = filter
    ? pages.filter(p => p.url.toLowerCase().includes(filter.toLowerCase()))
    : pages;

  if (filtered.length === 0) {
    tbody.innerHTML = '<tr class="empty-row"><td colspan="2">No pages found.</td></tr>';
    return;
  }

  tbody.innerHTML = filtered.map(({ url, seconds }) => {
    return `<tr>
      <td class="url-cell" title="${escapeHtml(url)}">
        <a href="${escapeHtml(url)}" target="_blank" style="color:#a0e0ff;text-decoration:none">${escapeHtml(url)}</a>
      </td>
      <td>${formatSeconds(seconds)}</td>
    </tr>`;
  }).join('');
}

document.getElementById('page-search').addEventListener('input', e => {
  renderPages(allPages, e.target.value);
});

// ─── Daily Summary ────────────────────────────────────────────────────────────

async function renderSummary(domains, pages, browserTotal) {
  document.getElementById('summary-date').textContent = formatDateLabel(currentDate);
  document.getElementById('summary-total').textContent = formatSeconds(browserTotal) + ' total';

  const list = document.getElementById('summary-list');
  if (domains.length === 0) {
    list.innerHTML = '<li style="color:#555577">No data for this day.</li>';
  } else {
    list.innerHTML = domains.slice(0, 5).map(({ domain, seconds }) =>
      `<li>${escapeHtml(domain)} <span>${formatSeconds(seconds)}</span></li>`
    ).join('');
  }

  // New sites compared to yesterday
  const yesterday = new Date(new Date(currentDate + 'T00:00:00').getTime() - 86400000).toISOString().slice(0, 10);
  const prevDay = await getDay(yesterday);
  const prevDomains = new Set(Object.keys(prevDay).filter(k => !k.startsWith('url|') && k !== '_browser_total'));
  const newSites = domains.filter(({ domain }) => !prevDomains.has(domain));

  const newLabel = document.getElementById('summary-new-label');
  const newList = document.getElementById('summary-new-list');

  if (newSites.length > 0) {
    newLabel.textContent = `New sites (not visited yesterday)`;
    newList.innerHTML = newSites.map(({ domain }) => `<li>${escapeHtml(domain)}</li>`).join('');
  } else {
    newLabel.textContent = '';
    newList.innerHTML = '';
  }
}

// ─── Export ───────────────────────────────────────────────────────────────────

function initExport() {
  const today = getToday();
  const fromEl = document.getElementById('export-from');
  const toEl = document.getElementById('export-to');
  if (!fromEl.value) fromEl.value = today;
  if (!toEl.value) toEl.value = today;
}

async function getExportData() {
  const from = document.getElementById('export-from').value;
  const to = document.getElementById('export-to').value;
  const inclDomains = document.getElementById('exp-domains').checked;
  const inclPages = document.getElementById('exp-pages').checked;
  const inclTotals = document.getElementById('exp-totals').checked;

  const allDays = await getAllDays();
  const rows = [];

  for (const [date, day] of Object.entries(allDays).sort()) {
    if (date < from || date > to) continue;
    if (inclTotals && day['_browser_total']) {
      rows.push({ date, type: 'browser_total', key: '_browser_total', seconds: day['_browser_total'] });
    }
    for (const [k, v] of Object.entries(day)) {
      if (k === '_browser_total') continue;
      if (k.startsWith('url|') && inclPages) {
        rows.push({ date, type: 'page', key: k.slice(4), seconds: v });
      } else if (!k.startsWith('url|') && inclDomains) {
        rows.push({ date, type: 'domain', key: k, seconds: v });
      }
    }
  }

  return rows;
}

document.getElementById('export-csv').addEventListener('click', async () => {
  const rows = await getExportData();
  const header = 'date,type,domain_or_url,seconds,minutes\n';
  const body = rows.map(r =>
    `${r.date},${r.type},"${r.key.replace(/"/g, '""')}",${r.seconds},${(r.seconds / 60).toFixed(2)}`
  ).join('\n');
  downloadFile('time-tracker-export.csv', 'text/csv', header + body);
});

document.getElementById('export-json').addEventListener('click', async () => {
  const rows = await getExportData();
  // Group by date
  const out = {};
  for (const r of rows) {
    if (!out[r.date]) out[r.date] = {};
    out[r.date][r.key] = r.seconds;
  }
  downloadFile('time-tracker-export.json', 'application/json', JSON.stringify(out, null, 2));
});

function downloadFile(filename, mimeType, content) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// ─── Init ─────────────────────────────────────────────────────────────────────

updateDateUI();
renderCurrentView();

// Auto-refresh every 30s while dashboard is open
setInterval(() => {
  if (currentView !== 'export') renderCurrentView();
}, 30000);
