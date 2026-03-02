// popup.js v3

function formatSeconds(s) {
  s = Math.floor(s || 0);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${sec}s`;
  return `${sec}s`;
}

function getToday() { return new Date().toISOString().slice(0, 10); }

function getDomain(url) {
  try {
    const u = new URL(url);
    if (!['http:', 'https:'].includes(u.protocol)) return null;
    return u.hostname.replace(/^www\./, '');
  } catch { return null; }
}

function faviconUrl(domain) {
  return `https://www.google.com/s2/favicons?domain=${domain}&sz=32`;
}

function escapeHtml(str) {
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function getSettings() {
  return new Promise(r => chrome.storage.local.get(['settings'], res =>
    r(res.settings || { limits: {}, limitAlerts: true, productivity: {}, dailyGoalSeconds: 0, ignoredSites: [] })
  ));
}

// ─── Theme ────────────────────────────────────────────────────────────────────

function applyTheme(theme) {
  if (theme === 'light') {
    document.body.setAttribute('data-theme', 'light');
  } else {
    document.body.removeAttribute('data-theme');
  }
}

function initTheme() {
  const saved = localStorage.getItem('popup-theme') || 'dark';
  applyTheme(saved);
}

document.getElementById('btn-theme').addEventListener('click', () => {
  const current = localStorage.getItem('popup-theme') || 'dark';
  const next = current === 'dark' ? 'light' : 'dark';
  localStorage.setItem('popup-theme', next);
  applyTheme(next);
});

// ─── Pause ────────────────────────────────────────────────────────────────────

function updatePauseUI(paused) {
  const banner = document.getElementById('paused-banner');
  const btn = document.getElementById('btn-pause');
  if (paused) {
    banner.style.display = 'block';
    btn.innerHTML = '&#9654;'; // play icon
    btn.title = 'Resume tracking';
  } else {
    banner.style.display = 'none';
    btn.innerHTML = '&#9646;&#9646;'; // pause icon
    btn.title = 'Pause tracking';
  }
}

document.getElementById('btn-pause').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'TOGGLE_PAUSE' }, (res) => {
    if (res) updatePauseUI(res.paused);
  });
});

// ─── Quick actions ────────────────────────────────────────────────────────────

let currentDomain = null;

// Label dropdown toggle
document.getElementById('qa-label').addEventListener('click', (e) => {
  e.stopPropagation();
  const dd = document.getElementById('qa-label-dropdown');
  dd.style.display = dd.style.display === 'none' ? 'block' : 'none';
});

// Close dropdown on outside click
document.addEventListener('click', () => {
  document.getElementById('qa-label-dropdown').style.display = 'none';
});

// Label option click
document.querySelectorAll('.qa-option').forEach(btn => {
  btn.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (!currentDomain) return;
    const label = btn.dataset.label;
    document.getElementById('qa-label-dropdown').style.display = 'none';

    const settings = await getSettings();
    if (!settings.productivity) settings.productivity = {};
    settings.productivity[currentDomain] = label;
    chrome.storage.local.set({ settings }, () => {
      // Update prod dot immediately
      const dot = document.getElementById('prod-dot');
      dot.className = 'prod-dot ' + label;
      dot.title = label.charAt(0).toUpperCase() + label.slice(1);
    });
  });
});

// Ignore this site
document.getElementById('qa-ignore').addEventListener('click', async () => {
  if (!currentDomain) return;
  const settings = await getSettings();
  if (!settings.ignoredSites) settings.ignoredSites = [];
  if (!settings.ignoredSites.includes(currentDomain)) {
    settings.ignoredSites.push(currentDomain);
    chrome.storage.local.set({ settings });
  }
  // Visual feedback
  const btn = document.getElementById('qa-ignore');
  btn.innerHTML = '&#10003;';
  btn.disabled = true;
  btn.title = 'Site ignored';
});

// ─── Productivity score ───────────────────────────────────────────────────────

function calcProductivityScore(domains, productivity) {
  let prodSecs = 0, distSecs = 0, totalSecs = 0;
  for (const { domain, seconds } of domains) {
    totalSecs += seconds;
    const label = productivity[domain] || 'neutral';
    if (label === 'productive') prodSecs += seconds;
    if (label === 'distracting') distSecs += seconds;
  }
  if (totalSecs === 0) return null;
  return Math.round((prodSecs / totalSecs) * 100);
}

// ─── Focus session UI ─────────────────────────────────────────────────────────

let focusInterval = null;

function startFocusCountdown(endTime) {
  clearInterval(focusInterval);
  document.getElementById('focus-idle').style.display = 'none';
  document.getElementById('focus-active').style.display = 'flex';

  function tick() {
    const remaining = Math.max(0, endTime - Date.now());
    const m = Math.floor(remaining / 60000);
    const s = Math.floor((remaining % 60000) / 1000);
    document.getElementById('focus-remaining').textContent =
      `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    if (remaining <= 0) {
      clearInterval(focusInterval);
      document.getElementById('focus-idle').style.display = 'flex';
      document.getElementById('focus-active').style.display = 'none';
    }
  }
  tick();
  focusInterval = setInterval(tick, 1000);
}

// ─── Main loader ──────────────────────────────────────────────────────────────

async function loadPopup() {
  const today = getToday();
  const [result, settings, metaRes] = await Promise.all([
    new Promise(r => chrome.storage.local.get([today], res => r(res[today] || {}))),
    getSettings(),
    new Promise(r => chrome.storage.local.get(['meta'], res => r(res.meta || {})))
  ]);

  const day = result;
  const productivity = settings.productivity || {};

  // Parse domain entries
  const domains = Object.entries(day)
    .filter(([k]) => !k.startsWith('url|') && !k.startsWith('title|') &&
                     !k.startsWith('visits|') && !k.startsWith('urlvisits|') &&
                     !k.startsWith('_'))
    .map(([domain, seconds]) => ({ domain, seconds }))
    .sort((a, b) => b.seconds - a.seconds);

  // Browser total
  const browserTotal = day['_browser_total'] || 0;
  document.getElementById('browser-total').textContent = formatSeconds(browserTotal);

  // Streak
  const streak = metaRes.streak || 0;
  document.getElementById('streak-val').textContent = streak;

  // Goal
  const goal = settings.dailyGoalSeconds || 0;
  if (goal > 0) {
    const pct = Math.min(100, Math.round((browserTotal / goal) * 100));
    document.getElementById('goal-val').textContent = pct + '%';
  } else {
    document.getElementById('goal-val').textContent = '—';
  }

  // Productivity score
  const score = calcProductivityScore(domains, productivity);
  if (score !== null) {
    document.getElementById('prod-pct').textContent = score + '%';
    document.getElementById('score-fill').style.width = score + '%';
  } else {
    document.getElementById('prod-pct').textContent = '—';
    document.getElementById('score-fill').style.width = '0%';
  }

  // Current tab
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  currentDomain = tab ? getDomain(tab.url || '') : null;

  if (currentDomain) {
    document.getElementById('current-favicon').src = faviconUrl(currentDomain);
    document.getElementById('current-domain').textContent = currentDomain;
    const domainTime = day[currentDomain] || 0;
    document.getElementById('current-time').textContent = formatSeconds(domainTime) + ' today';

    const prodLabel = productivity[currentDomain] || 'neutral';
    const dot = document.getElementById('prod-dot');
    dot.className = 'prod-dot ' + prodLabel;
    dot.title = prodLabel.charAt(0).toUpperCase() + prodLabel.slice(1);

    // Show quick-action buttons
    document.getElementById('quick-actions').style.display = 'flex';

    // Reset ignore button if site already ignored
    const ignoredSites = settings.ignoredSites || [];
    const ignoreBtn = document.getElementById('qa-ignore');
    if (ignoredSites.includes(currentDomain)) {
      ignoreBtn.innerHTML = '&#10003;';
      ignoreBtn.disabled = true;
      ignoreBtn.title = 'Site ignored';
    } else {
      ignoreBtn.innerHTML = '&#128535;';
      ignoreBtn.disabled = false;
      ignoreBtn.title = 'Ignore this site';
    }
  } else {
    document.getElementById('current-domain').textContent = '—';
    document.getElementById('current-time').textContent = '';
    document.getElementById('current-favicon').src = '';
    document.getElementById('quick-actions').style.display = 'none';
  }

  // Top sites
  const container = document.getElementById('top-sites');
  const top = domains.slice(0, 7);

  if (top.length === 0) {
    container.innerHTML = '<div class="empty-state">No data yet. Start browsing!</div>';
  } else {
    const maxVal = top[0].seconds;
    container.innerHTML = top.map(({ domain, seconds }) => {
      const pct = maxVal > 0 ? Math.round((seconds / maxVal) * 100) : 0;
      const prod = productivity[domain] || 'neutral';
      const tagHtml = prod !== 'neutral'
        ? `<span class="prod-tag ${prod}">${prod}</span>` : '';
      return `
        <div class="site-row">
          <div class="site-row-header">
            <img class="site-row-favicon" src="${faviconUrl(domain)}" alt="" />
            <span class="site-row-name">${escapeHtml(domain)}</span>
            ${tagHtml}
            <span class="site-row-time">${formatSeconds(seconds)}</span>
          </div>
          <div class="bar-bg">
            <div class="bar-fill ${prod}" style="width:${pct}%"></div>
          </div>
        </div>`;
    }).join('');
  }

  // Pause state
  chrome.runtime.sendMessage({ type: 'GET_PAUSE_STATE' }, (res) => {
    if (res) updatePauseUI(res.paused);
  });

  // Focus session state
  chrome.runtime.sendMessage({ type: 'GET_FOCUS' }, (res) => {
    if (res && res.focusSession && res.focusSession.endTime > Date.now()) {
      startFocusCountdown(res.focusSession.endTime);
    }
  });
}

// ─── Focus controls ───────────────────────────────────────────────────────────

document.getElementById('btn-start-focus').addEventListener('click', () => {
  const mins = parseInt(document.getElementById('focus-duration').value, 10);
  chrome.runtime.sendMessage({ type: 'START_FOCUS', durationMinutes: mins }, () => {
    startFocusCountdown(Date.now() + mins * 60000);
  });
});

document.getElementById('btn-stop-focus').addEventListener('click', () => {
  clearInterval(focusInterval);
  chrome.runtime.sendMessage({ type: 'STOP_FOCUS' });
  document.getElementById('focus-idle').style.display = 'flex';
  document.getElementById('focus-active').style.display = 'none';
});

// ─── Navigation ───────────────────────────────────────────────────────────────

document.getElementById('btn-dashboard').addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html') });
});

document.getElementById('btn-options').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

document.getElementById('view-all').addEventListener('click', (e) => {
  e.preventDefault();
  chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html') });
});

// ─── Init ─────────────────────────────────────────────────────────────────────

initTheme();
loadPopup();
