// options.js

async function getSettings() {
  return new Promise(resolve => {
    chrome.storage.local.get(['settings'], r =>
      resolve(r.settings || { limits: {}, limitAlerts: true })
    );
  });
}

async function saveSettings(settings) {
  return new Promise(resolve => {
    chrome.storage.local.set({ settings }, resolve);
  });
}

function renderLimits(limits) {
  const tbody = document.getElementById('limits-tbody');
  const entries = Object.entries(limits);

  if (entries.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="3" style="color:#555577;text-align:center;padding:16px 0">
          No limits set. Add one below.
        </td>
      </tr>`;
    return;
  }

  tbody.innerHTML = entries.map(([domain, seconds]) => {
    const minutes = Math.round(seconds / 60);
    return `
      <tr data-domain="${escapeAttr(domain)}">
        <td><input type="text" class="limit-domain" value="${escapeAttr(domain)}" placeholder="e.g. youtube.com" /></td>
        <td><input type="number" class="limit-minutes" value="${minutes}" min="1" max="1440" /></td>
        <td><button class="btn-remove" title="Remove">&#10005;</button></td>
      </tr>`;
  }).join('');

  tbody.querySelectorAll('.btn-remove').forEach(btn => {
    btn.addEventListener('click', () => {
      btn.closest('tr').remove();
    });
  });
}

function escapeAttr(str) {
  return String(str).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function collectLimits() {
  const rows = document.querySelectorAll('#limits-tbody tr[data-domain], #limits-tbody tr:not([style])');
  const limits = {};

  document.querySelectorAll('#limits-tbody tr').forEach(row => {
    const domainInput = row.querySelector('.limit-domain');
    const minutesInput = row.querySelector('.limit-minutes');
    if (!domainInput || !minutesInput) return;

    const domain = domainInput.value.trim().toLowerCase();
    const minutes = parseInt(minutesInput.value, 10);

    if (domain && !isNaN(minutes) && minutes > 0) {
      limits[domain] = minutes * 60; // store as seconds
    }
  });

  return limits;
}

// ── Load settings ──────────────────────────────────────────────────────────────

async function loadSettings() {
  const settings = await getSettings();
  document.getElementById('toggle-limit-alerts').checked = settings.limitAlerts !== false;
  renderLimits(settings.limits || {});
}

// ── Add limit row ──────────────────────────────────────────────────────────────

document.getElementById('btn-add-limit').addEventListener('click', () => {
  const tbody = document.getElementById('limits-tbody');

  // Remove empty state row if present
  const emptyRow = tbody.querySelector('tr td[colspan]');
  if (emptyRow) emptyRow.closest('tr').remove();

  const tr = document.createElement('tr');
  tr.innerHTML = `
    <td><input type="text" class="limit-domain" placeholder="e.g. twitter.com" /></td>
    <td><input type="number" class="limit-minutes" value="60" min="1" max="1440" /></td>
    <td><button class="btn-remove" title="Remove">&#10005;</button></td>`;
  tbody.appendChild(tr);

  tr.querySelector('.btn-remove').addEventListener('click', () => tr.remove());
  tr.querySelector('.limit-domain').focus();
});

// ── Save ───────────────────────────────────────────────────────────────────────

document.getElementById('btn-save').addEventListener('click', async () => {
  const settings = {
    limitAlerts: document.getElementById('toggle-limit-alerts').checked,
    limits: collectLimits()
  };

  await saveSettings(settings);

  const status = document.getElementById('save-status');
  status.style.display = 'inline';
  setTimeout(() => { status.style.display = 'none'; }, 2000);
});

// ── Clear all data ─────────────────────────────────────────────────────────────

document.getElementById('btn-clear-data').addEventListener('click', async () => {
  if (!confirm('This will permanently delete ALL your browsing time data. Are you sure?')) return;

  // Get all keys, delete only date-keyed entries, keep settings
  chrome.storage.local.get(null, data => {
    const keysToRemove = Object.keys(data).filter(k => /^\d{4}-\d{2}-\d{2}$/.test(k));
    chrome.storage.local.remove(keysToRemove, () => {
      alert('All tracking data has been cleared.');
    });
  });
});

// ── Init ───────────────────────────────────────────────────────────────────────

loadSettings();
