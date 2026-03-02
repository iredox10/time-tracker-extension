// popup.js

function formatSeconds(s) {
  s = Math.floor(s || 0);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${sec}s`;
  return `${sec}s`;
}

function getToday() {
  return new Date().toISOString().slice(0, 10);
}

function getDomain(url) {
  try {
    const u = new URL(url);
    if (!['http:', 'https:'].includes(u.protocol)) return null;
    return u.hostname;
  } catch { return null; }
}

async function loadPopup() {
  const today = getToday();

  // Get today's data from storage
  const result = await chrome.storage.local.get([today]);
  const day = result[today] || {};

  // Browser total
  const browserTotal = day['_browser_total'] || 0;
  document.getElementById('browser-total').textContent = formatSeconds(browserTotal);

  // Current active tab
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const currentDomain = tab ? getDomain(tab.url || '') : null;

  if (currentDomain) {
    document.getElementById('current-domain').textContent = currentDomain;
    const domainTime = day[currentDomain] || 0;
    document.getElementById('current-time').textContent = formatSeconds(domainTime) + ' today';
  } else {
    document.getElementById('current-domain').textContent = '—';
    document.getElementById('current-time').textContent = '';
  }

  // Build top sites list (domain keys only, exclude _browser_total and url| keys)
  const domains = Object.entries(day)
    .filter(([k]) => !k.startsWith('url|') && k !== '_browser_total')
    .sort((a, b) => b[1] - a[1])
    .slice(0, 7);

  const container = document.getElementById('top-sites');
  if (domains.length === 0) {
    container.innerHTML = '<div class="empty-state">No data yet. Start browsing!</div>';
  } else {
    const maxVal = domains[0][1];
    container.innerHTML = domains.map(([domain, seconds]) => {
      const pct = maxVal > 0 ? Math.round((seconds / maxVal) * 100) : 0;
      return `
        <div class="site-row">
          <div class="site-row-header">
            <span class="site-row-name">${escapeHtml(domain)}</span>
            <span class="site-row-time">${formatSeconds(seconds)}</span>
          </div>
          <div class="bar-bg"><div class="bar-fill" style="width:${pct}%"></div></div>
        </div>`;
    }).join('');
  }
}

function escapeHtml(str) {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Navigation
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

loadPopup();
