// dashboard.js v3

// ─── Helpers ──────────────────────────────────────────────────────────────────

function fmt(s) {
  s = Math.floor(s || 0);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${sec}s`;
  return `${sec}s`;
}

function esc(str) {
  return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function getToday() { return new Date().toISOString().slice(0, 10); }

function daysAgo(n) {
  return new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
}

function faviconUrl(domain) {
  return `https://www.google.com/s2/favicons?domain=${domain}&sz=32`;
}

function formatDateLabel(d) {
  const today = getToday(), yesterday = daysAgo(1);
  const opts = { weekday:'long', year:'numeric', month:'long', day:'numeric' };
  const label = new Date(d + 'T12:00:00').toLocaleDateString(undefined, opts);
  if (d === today) return 'Today — ' + label;
  if (d === yesterday) return 'Yesterday — ' + label;
  return label;
}

function formatDateTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  return d.toLocaleDateString() + ' ' + d.toLocaleTimeString([], { hour:'2-digit', minute:'2-digit' });
}

async function getDay(date) {
  return new Promise(r => chrome.storage.local.get([date], res => r(res[date] || {})));
}

async function getSettings() {
  return new Promise(r => chrome.storage.local.get(['settings'], res =>
    r(res.settings || { limits:{}, productivity:{}, limitAlerts:true, domainNotes:{} })
  ));
}

async function getAllDays() {
  return new Promise(r => chrome.storage.local.get(null, res => {
    const days = {};
    for (const [k,v] of Object.entries(res)) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(k)) days[k] = v;
    }
    r(days);
  }));
}

function parseDayData(day) {
  const domains = [], pages = [];
  const browserTotal = day['_browser_total'] || 0;
  for (const [k,v] of Object.entries(day)) {
    if (k === '_browser_total' || k === '_timeline') continue;
    if (k.startsWith('title|') || k.startsWith('visits|') || k.startsWith('urlvisits|')) continue;
    if (k.startsWith('url|')) pages.push({ url: k.slice(4), seconds: v });
    else if (!k.startsWith('_')) domains.push({ domain: k, seconds: v });
  }
  domains.sort((a,b) => b.seconds - a.seconds);
  pages.sort((a,b) => b.seconds - a.seconds);
  return { domains, pages, browserTotal };
}

function calcProdScore(domains, productivity) {
  let prod = 0, total = 0;
  for (const {domain, seconds} of domains) {
    total += seconds;
    if ((productivity[domain]||'neutral') === 'productive') prod += seconds;
  }
  return total === 0 ? null : Math.round((prod/total)*100);
}

function calcDistScore(domains, productivity) {
  let dist = 0, total = 0;
  for (const {domain, seconds} of domains) {
    total += seconds;
    if ((productivity[domain]||'neutral') === 'distracting') dist += seconds;
  }
  return total === 0 ? null : Math.round((dist/total)*100);
}

// ─── State ────────────────────────────────────────────────────────────────────

let currentDate = getToday();
let currentView = 'overview';
let allPages = [];

// ─── Nav ──────────────────────────────────────────────────────────────────────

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
  const d = new Date(currentDate + 'T12:00:00'); d.setDate(d.getDate()-1);
  currentDate = d.toISOString().slice(0,10);
  updateDateUI(); renderCurrentView();
});

document.getElementById('next-day').addEventListener('click', () => {
  if (currentDate >= getToday()) return;
  const d = new Date(currentDate + 'T12:00:00'); d.setDate(d.getDate()+1);
  currentDate = d.toISOString().slice(0,10);
  updateDateUI(); renderCurrentView();
});

document.getElementById('date-picker').addEventListener('change', e => {
  if (e.target.value) { currentDate = e.target.value; updateDateUI(); renderCurrentView(); }
});

document.getElementById('btn-options').addEventListener('click', e => {
  e.preventDefault(); chrome.runtime.openOptionsPage();
});

function updateDateUI() {
  document.getElementById('current-date-label').textContent = formatDateLabel(currentDate);
  document.getElementById('date-picker').value = currentDate;
  document.getElementById('next-day').disabled = currentDate >= getToday();
}

// ─── Render dispatcher ────────────────────────────────────────────────────────

async function renderCurrentView() {
  const settings = await getSettings();

  // Views that don't need daily data
  if (currentView === 'heatmap') { await renderHeatmap(); return; }
  if (currentView === 'weekly') { await renderWeekly(settings); return; }
  if (currentView === 'monthly') { await renderMonthly(); return; }
  if (currentView === 'export') { initExport(); return; }
  if (currentView === 'focus-history') { await renderFocusHistory(); return; }
  if (currentView === 'all-time') { await renderAllTimePages(); return; }
  if (currentView === 'search') { initGlobalSearch(); return; }

  const day = await getDay(currentDate);
  const { domains, pages, browserTotal } = parseDayData(day);

  switch (currentView) {
    case 'overview': renderOverview(day, domains, pages, browserTotal, settings); break;
    case 'sites': renderSites(day, domains, browserTotal, settings); break;
    case 'pages': renderPages(day, pages, document.getElementById('page-search').value); break;
    case 'timeline': renderTimeline(day); break;
    case 'summary': await renderSummary(domains, pages, browserTotal, settings); break;
  }
}

// ─── Overview ─────────────────────────────────────────────────────────────────

function renderOverview(day, domains, pages, browserTotal, settings) {
  const prod = settings.productivity || {};
  const score = calcProdScore(domains, prod);

  document.getElementById('ov-browser-total').textContent = fmt(browserTotal);
  document.getElementById('ov-prod-score').textContent = score !== null ? score + '%' : '—';
  document.getElementById('ov-sites-count').textContent = domains.length;
  document.getElementById('ov-pages-count').textContent = pages.length;

  // Top domains bar list
  const container = document.getElementById('ov-top-domains');
  if (domains.length === 0) {
    container.innerHTML = '<p style="color:var(--text3);text-align:center;padding:18px 0">No data for this day.</p>';
  } else {
    const max = domains[0].seconds;
    const notes = settings.domainNotes || {};
    container.innerHTML = domains.slice(0,10).map(({domain,seconds}) => {
      const pct = max > 0 ? Math.round((seconds/max)*100) : 0;
      const p = prod[domain] || 'neutral';
      const noteHtml = notes[domain]
        ? `<span class="note-badge" title="${esc(notes[domain])}">&#128221;</span>` : '';
      return `<div class="domain-row">
        <div class="domain-row-header">
          <img class="domain-favicon" src="${faviconUrl(domain)}" alt="" />
          <span class="domain-name">${esc(domain)}</span>
          ${noteHtml}
          <span class="domain-time">${fmt(seconds)}</span>
        </div>
        <div class="bar-bg"><div class="bar-fill ${p}" style="width:${pct}%"></div></div>
      </div>`;
    }).join('');
  }

  // Donut chart
  drawDonut(domains.slice(0,8), prod);
}

// ─── Donut chart ──────────────────────────────────────────────────────────────

const DONUT_COLORS = ['#a78bfa','#7dd3fc','#4ade80','#f87171','#facc15','#fb923c','#e879f9','#38bdf8'];

function drawDonut(domains, productivity) {
  const canvas = document.getElementById('donut-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  const cx = W/2, cy = H/2, R = 80, r = 50;
  ctx.clearRect(0,0,W,H);

  const total = domains.reduce((s,d) => s + d.seconds, 0);
  if (total === 0) {
    ctx.fillStyle = '#1e1e2e';
    ctx.beginPath();
    ctx.arc(cx,cy,R,0,Math.PI*2);
    ctx.fill();
    return;
  }

  let angle = -Math.PI/2;
  domains.forEach(({domain,seconds},i) => {
    const sweep = (seconds/total) * Math.PI * 2;
    const color = DONUT_COLORS[i % DONUT_COLORS.length];
    ctx.beginPath();
    ctx.moveTo(cx,cy);
    ctx.arc(cx,cy,R,angle,angle+sweep);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    angle += sweep;
  });

  // Donut hole
  ctx.beginPath();
  ctx.arc(cx,cy,r,0,Math.PI*2);
  ctx.fillStyle = '#16161f';
  ctx.fill();

  // Center text
  ctx.fillStyle = '#e2e2f0';
  ctx.font = 'bold 13px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(fmt(total), cx, cy);

  // Legend
  const legend = document.getElementById('donut-legend');
  legend.innerHTML = domains.slice(0,6).map(({domain,seconds},i) => `
    <div class="donut-legend-item">
      <div class="donut-dot" style="background:${DONUT_COLORS[i % DONUT_COLORS.length]}"></div>
      <span class="donut-label">${esc(domain)}</span>
      <span class="donut-time">${fmt(seconds)}</span>
    </div>`).join('');
}

// ─── Sites ────────────────────────────────────────────────────────────────────

function renderSites(day, domains, browserTotal, settings) {
  const tbody = document.getElementById('sites-tbody');
  const prod = settings.productivity || {};
  const notes = settings.domainNotes || {};
  if (domains.length === 0) {
    tbody.innerHTML = '<tr class="empty-row"><td colspan="7">No data for this day.</td></tr>'; return;
  }
  tbody.innerHTML = domains.map(({domain,seconds}) => {
    const pct = browserTotal > 0 ? ((seconds/browserTotal)*100).toFixed(1) : '0.0';
    const p = prod[domain] || 'neutral';
    const visits = day['visits|' + domain] || '—';
    const limit = (settings.limits||{})[domain];
    let limitCell = '<span class="limit-badge limit-none">—</span>';
    if (limit) {
      limitCell = seconds >= limit
        ? `<span class="limit-badge limit-over">Over ${fmt(limit)}</span>`
        : `<span class="limit-badge limit-ok">${fmt(seconds)} / ${fmt(limit)}</span>`;
    }
    const noteHtml = notes[domain]
      ? `<span class="note-badge" title="${esc(notes[domain])}">&#128221; <span class="note-text">${esc(notes[domain])}</span></span>`
      : '<span style="color:var(--text3)">—</span>';
    return `<tr>
      <td class="fav-cell"><img src="${faviconUrl(domain)}" alt="" />${esc(domain)}</td>
      <td>${fmt(seconds)}</td>
      <td class="pct-cell">${pct}%</td>
      <td class="visits-cell">${visits}</td>
      <td><span class="prod-badge ${p}">${p}</span></td>
      <td>${limitCell}</td>
      <td>${noteHtml}</td>
    </tr>`;
  }).join('');
}

// ─── Pages ────────────────────────────────────────────────────────────────────

function renderPages(day, pages, filter) {
  allPages = pages;
  const filtered = filter ? pages.filter(p => p.url.toLowerCase().includes(filter.toLowerCase())) : pages;
  const tbody = document.getElementById('pages-tbody');
  if (filtered.length === 0) {
    tbody.innerHTML = '<tr class="empty-row"><td colspan="3">No pages found.</td></tr>'; return;
  }
  tbody.innerHTML = filtered.map(({url,seconds}) => {
    const title = day['title|' + url] || '';
    return `<tr>
      <td class="url-cell" title="${esc(url)}">
        <a href="${esc(url)}" target="_blank" style="color:var(--blue);text-decoration:none">${esc(url)}</a>
      </td>
      <td class="title-cell" title="${esc(title)}">${esc(title) || '<span style="color:var(--text3)">—</span>'}</td>
      <td>${fmt(seconds)}</td>
    </tr>`;
  }).join('');
}

// Update pages table header to include Title column
(function() {
  const thead = document.querySelector('#view-pages .data-table thead tr');
  if (thead && thead.children.length === 2) {
    thead.innerHTML = '<th>URL</th><th>Title</th><th>Time</th>';
  }
})();

document.getElementById('page-search').addEventListener('input', async e => {
  const day = await getDay(currentDate);
  const { pages } = parseDayData(day);
  renderPages(day, pages, e.target.value);
});

// ─── Timeline ─────────────────────────────────────────────────────────────────

const TIMELINE_COLORS = ['#a78bfa','#7dd3fc','#4ade80','#f87171','#facc15','#fb923c','#e879f9','#38bdf8','#34d399','#f472b6'];

function renderTimeline(day) {
  const timeline = day['_timeline'] || {};
  const container = document.getElementById('timeline-container');

  const allDomains = new Set();
  for (const h of Object.values(timeline)) {
    for (const d of Object.keys(h)) allDomains.add(d);
  }
  const domainColors = {};
  [...allDomains].forEach((d,i) => { domainColors[d] = TIMELINE_COLORS[i % TIMELINE_COLORS.length]; });

  let maxHourTotal = 0;
  for (let h = 0; h < 24; h++) {
    const hour = timeline[String(h)] || {};
    const total = Object.values(hour).reduce((a,b) => a+b, 0);
    if (total > maxHourTotal) maxHourTotal = total;
  }

  let html = '';
  for (let h = 0; h < 24; h++) {
    const hour = timeline[String(h)] || {};
    const total = Object.values(hour).reduce((a,b) => a+b, 0);
    if (total === 0 && !timeline[String(h)]) {
      if (maxHourTotal === 0) continue;
    }
    const label = h === 0 ? '12am' : h < 12 ? `${h}am` : h === 12 ? '12pm' : `${h-12}pm`;
    const widthPct = maxHourTotal > 0 ? (total/maxHourTotal)*100 : 0;

    const segments = Object.entries(hour).sort((a,b) => b[1]-a[1]).map(([domain,sec]) => {
      const segPct = total > 0 ? (sec/total)*100 : 0;
      const color = domainColors[domain] || '#a78bfa';
      return `<div class="timeline-segment" style="width:${segPct}%;background:${color}" title="${domain}: ${fmt(sec)}">${segPct>15?domain:''}</div>`;
    }).join('');

    html += `<div class="timeline-row">
      <div class="timeline-hour">${label}</div>
      <div class="timeline-bar-wrap" style="width:${Math.max(widthPct,2)}%">${segments}</div>
      <div class="timeline-total">${total > 0 ? fmt(total) : ''}</div>
    </div>`;
  }

  container.innerHTML = html || '<p style="color:var(--text3);padding:18px 0">No timeline data for this day.</p>';
}

// ─── Heatmap ──────────────────────────────────────────────────────────────────

async function renderHeatmap() {
  const allDays = await getAllDays();
  const grid = document.getElementById('heatmap-grid');

  const todayDate = new Date(getToday() + 'T12:00:00');
  const startDate = new Date(todayDate);
  startDate.setDate(startDate.getDate() - 89);
  while (startDate.getDay() !== 0) startDate.setDate(startDate.getDate()-1);

  let maxSec = 0;
  for (const day of Object.values(allDays)) maxSec = Math.max(maxSec, day['_browser_total']||0);

  function heatColor(seconds) {
    if (!seconds) return '#1a1a2e';
    const pct = Math.min(seconds / (maxSec || 1), 1);
    const colors = ['#2d1b69','#4c2ea3','#6b46c1','#a78bfa','#e9d5ff'];
    const idx = Math.min(Math.floor(pct * colors.length), colors.length-1);
    return colors[idx];
  }

  let html = '';
  const cur = new Date(startDate);
  while (cur <= todayDate) {
    html += '<div class="heatmap-week">';
    for (let d = 0; d < 7; d++) {
      const dateStr = cur.toISOString().slice(0,10);
      const isFuture = cur > todayDate;
      const dayData = allDays[dateStr] || {};
      const secs = dayData['_browser_total'] || 0;
      // Add data-date for click-to-navigate and cursor:pointer on days with data
      const hasData = !isFuture && secs > 0;
      html += `<div class="heatmap-day${hasData ? ' heatmap-day-clickable' : ''}"
        style="background:${isFuture ? '#0f0f13' : heatColor(secs)};border:1px solid #0f0f13;"
        data-date="${isFuture ? '' : dateStr}"
        data-tip="${isFuture ? '' : dateStr + ': ' + fmt(secs)}"></div>`;
      cur.setDate(cur.getDate()+1);
    }
    html += '</div>';
  }

  grid.innerHTML = html;

  // Click on heatmap day → navigate to that date in overview
  grid.querySelectorAll('.heatmap-day-clickable').forEach(cell => {
    cell.addEventListener('click', () => {
      const date = cell.dataset.date;
      if (!date) return;
      currentDate = date;
      updateDateUI();
      // Switch to overview view
      currentView = 'overview';
      document.querySelectorAll('.nav-item').forEach(n => {
        n.classList.toggle('active', n.dataset.view === 'overview');
      });
      document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
      document.getElementById('view-overview').classList.add('active');
      renderCurrentView();
    });
  });
}

// ─── Weekly ───────────────────────────────────────────────────────────────────

async function renderWeekly(settings) {
  const allDays = await getAllDays();
  const today = new Date(getToday() + 'T12:00:00');

  const dayOfWeek = today.getDay();
  const mondayOffset = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const thisMonday = new Date(today); thisMonday.setDate(today.getDate() + mondayOffset);

  function getWeekDates(monday) {
    return Array.from({length:7}, (_,i) => {
      const d = new Date(monday); d.setDate(d.getDate()+i);
      return d.toISOString().slice(0,10);
    });
  }

  const thisWeekDates = getWeekDates(thisMonday);
  const lastMonday = new Date(thisMonday); lastMonday.setDate(lastMonday.getDate()-7);
  const lastWeekDates = getWeekDates(lastMonday);

  const thisWeekTotal = thisWeekDates.reduce((s,d) => s + ((allDays[d]||{})['_browser_total']||0), 0);
  const lastWeekTotal = lastWeekDates.reduce((s,d) => s + ((allDays[d]||{})['_browser_total']||0), 0);
  const diff = thisWeekTotal - lastWeekTotal;

  // Distraction score trend
  const prod = settings.productivity || {};
  function weekDistScore(dates) {
    let distSecs = 0, totalSecs = 0;
    for (const date of dates) {
      const day = allDays[date] || {};
      for (const [k,v] of Object.entries(day)) {
        if (!k.startsWith('url|') && !k.startsWith('_') && !k.startsWith('title|') &&
            !k.startsWith('visits|') && !k.startsWith('urlvisits|')) {
          totalSecs += v;
          if ((prod[k]||'neutral') === 'distracting') distSecs += v;
        }
      }
    }
    return totalSecs === 0 ? null : Math.round((distSecs/totalSecs)*100);
  }
  const thisDistScore = weekDistScore(thisWeekDates);
  const lastDistScore = weekDistScore(lastWeekDates);
  const distTrend = (thisDistScore !== null && lastDistScore !== null)
    ? (thisDistScore - lastDistScore) : null;
  const distTrendHtml = distTrend !== null
    ? `<div class="card">
        <div class="card-label">Distraction Trend</div>
        <div class="card-value ${distTrend <= 0 ? 'green' : 'red'}">
          ${distTrend >= 0 ? '+' : ''}${distTrend}%
          <span style="font-size:13px;font-weight:400;color:var(--text3)"> vs last wk</span>
        </div>
       </div>`
    : '';

  document.getElementById('weekly-cards').innerHTML = `
    <div class="card"><div class="card-label">This Week</div><div class="card-value">${fmt(thisWeekTotal)}</div></div>
    <div class="card"><div class="card-label">Last Week</div><div class="card-value">${fmt(lastWeekTotal)}</div></div>
    <div class="card"><div class="card-label">vs Last Week</div><div class="card-value ${diff<=0?'green':''}">${diff>=0?'+':''}${fmt(Math.abs(diff))}</div></div>
    <div class="card"><div class="card-label">Daily Avg</div><div class="card-value">${fmt(Math.round(thisWeekTotal/7))}</div></div>
    ${distTrendHtml}`;

  // Bar chart
  const days = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
  const maxVal = Math.max(
    ...thisWeekDates.map(d => (allDays[d]||{})['_browser_total']||0),
    ...lastWeekDates.map(d => (allDays[d]||{})['_browser_total']||0),
    1
  );

  const chartHTML = `
    <div class="bc-legend">
      <span><div class="bc-dot" style="background:#a78bfa"></div>This week</span>
      <span><div class="bc-dot" style="background:#3b2a6e"></div>Last week</span>
    </div>
    <div class="bar-chart">
      ${days.map((label,i) => {
        const thisH = Math.max(2, ((allDays[thisWeekDates[i]]||{})['_browser_total']||0)/maxVal*140);
        const lastH = Math.max(2, ((allDays[lastWeekDates[i]]||{})['_browser_total']||0)/maxVal*140);
        const thisV = fmt((allDays[thisWeekDates[i]]||{})['_browser_total']||0);
        const lastV = fmt((allDays[lastWeekDates[i]]||{})['_browser_total']||0);
        return `<div class="bc-col">
          <div class="bc-bars">
            <div class="bc-bar" style="height:${thisH}px;background:#a78bfa" data-tip="${thisWeekDates[i]}: ${thisV}"></div>
            <div class="bc-bar" style="height:${lastH}px;background:#3b2a6e" data-tip="${lastWeekDates[i]}: ${lastV}"></div>
          </div>
          <div class="bc-label">${label}</div>
        </div>`;
      }).join('')}
    </div>`;
  document.getElementById('weekly-chart').innerHTML = chartHTML;

  // Top sites this week
  const weekDomainTotals = {};
  for (const date of thisWeekDates) {
    const day = allDays[date] || {};
    for (const [k,v] of Object.entries(day)) {
      if (!k.startsWith('url|') && !k.startsWith('_') && !k.startsWith('title|') &&
          !k.startsWith('visits|') && !k.startsWith('urlvisits|')) {
        weekDomainTotals[k] = (weekDomainTotals[k]||0) + v;
      }
    }
  }
  const topWeekSites = Object.entries(weekDomainTotals).sort((a,b)=>b[1]-a[1]).slice(0,8);
  const maxWeek = topWeekSites[0]?.[1] || 1;

  document.getElementById('weekly-top-sites').innerHTML = topWeekSites.length === 0
    ? '<p style="color:var(--text3);padding:12px 0">No data this week.</p>'
    : topWeekSites.map(([domain,seconds]) => {
        const pct = Math.round((seconds/maxWeek)*100);
        const p = prod[domain]||'neutral';
        return `<div class="domain-row">
          <div class="domain-row-header">
            <img class="domain-favicon" src="${faviconUrl(domain)}" alt="" />
            <span class="domain-name">${esc(domain)}</span>
            <span class="domain-time">${fmt(seconds)}</span>
          </div>
          <div class="bar-bg"><div class="bar-fill ${p}" style="width:${pct}%"></div></div>
        </div>`;
      }).join('');
}

// ─── Monthly ──────────────────────────────────────────────────────────────────

async function renderMonthly() {
  const allDays = await getAllDays();
  const now = new Date(currentDate + 'T12:00:00');
  const year = now.getFullYear(), month = now.getMonth();
  const daysInMonth = new Date(year, month+1, 0).getDate();

  const monthDates = Array.from({length:daysInMonth}, (_,i) => {
    const d = new Date(year, month, i+1);
    return d.toISOString().slice(0,10);
  });

  const prevMonthDates = Array.from({length:new Date(year,month,0).getDate()}, (_,i) => {
    const d = new Date(year, month-1, i+1);
    return d.toISOString().slice(0,10);
  });

  const monthTotal = monthDates.reduce((s,d) => s + ((allDays[d]||{})['_browser_total']||0), 0);
  const prevTotal = prevMonthDates.reduce((s,d) => s + ((allDays[d]||{})['_browser_total']||0), 0);
  const diff = monthTotal - prevTotal;
  const activeDays = monthDates.filter(d => (allDays[d]||{})['_browser_total']>0).length;

  document.getElementById('monthly-cards').innerHTML = `
    <div class="card"><div class="card-label">Month Total</div><div class="card-value">${fmt(monthTotal)}</div></div>
    <div class="card"><div class="card-label">Daily Avg</div><div class="card-value">${fmt(activeDays>0?Math.round(monthTotal/activeDays):0)}</div></div>
    <div class="card"><div class="card-label">Active Days</div><div class="card-value">${activeDays}</div></div>
    <div class="card"><div class="card-label">vs Prev Month</div><div class="card-value ${diff<=0?'green':''}">${diff>=0?'+':''}${fmt(Math.abs(diff))}</div></div>`;

  const maxVal = Math.max(...monthDates.map(d => (allDays[d]||{})['_browser_total']||0), 1);
  const today = getToday();

  const chartHTML = `<div class="bar-chart" style="gap:4px">
    ${monthDates.map((date,i) => {
      const secs = (allDays[date]||{})['_browser_total']||0;
      const h = Math.max(2, (secs/maxVal)*140);
      const isFuture = date > today;
      const dayN = i+1;
      return `<div class="bc-col" style="min-width:18px">
        <div class="bc-bars">
          <div class="bc-bar" style="height:${h}px;background:${isFuture?'#1e1e2e':'#7c5cbf'};opacity:${isFuture?0.3:1}" data-tip="${date}: ${fmt(secs)}"></div>
        </div>
        <div class="bc-label" style="font-size:9px">${dayN%5===1?dayN:''}</div>
      </div>`;
    }).join('')}
  </div>`;
  document.getElementById('monthly-chart').innerHTML = chartHTML;
}

// ─── Daily Summary ────────────────────────────────────────────────────────────

async function renderSummary(domains, pages, browserTotal, settings) {
  const prod = settings.productivity || {};
  const score = calcProdScore(domains, prod);

  document.getElementById('summary-date').textContent = formatDateLabel(currentDate);
  document.getElementById('summary-total').textContent = fmt(browserTotal) + ' total';
  document.getElementById('summary-prod').textContent =
    score !== null ? `Productivity score: ${score}%` : '';

  const list = document.getElementById('summary-list');
  list.innerHTML = domains.length === 0
    ? '<li style="color:var(--text3)">No data for this day.</li>'
    : domains.slice(0,5).map(({domain,seconds}) =>
        `<li><img src="${faviconUrl(domain)}" alt="" />${esc(domain)} <span>${fmt(seconds)}</span></li>`
      ).join('');

  const prevDateObj = new Date(currentDate + 'T12:00:00');
  prevDateObj.setDate(prevDateObj.getDate() - 1);
  const prevDateStr = prevDateObj.toISOString().slice(0, 10);
  const prevDay = await getDay(prevDateStr);
  const prevDomains = new Set(Object.keys(prevDay).filter(k =>
    !k.startsWith('url|') && !k.startsWith('_') && !k.startsWith('title|') &&
    !k.startsWith('visits|') && !k.startsWith('urlvisits|')));
  const newSites = domains.filter(({domain}) => !prevDomains.has(domain));

  document.getElementById('summary-new-label').textContent = newSites.length > 0 ? 'New sites (not visited yesterday)' : '';
  document.getElementById('summary-new-list').innerHTML = newSites.map(({domain}) =>
    `<li>${esc(domain)}</li>`).join('');
}

// ─── Focus History ────────────────────────────────────────────────────────────

async function renderFocusHistory() {
  const focusHistory = await new Promise(r =>
    chrome.storage.local.get(['focusHistory'], res => r(res.focusHistory || []))
  );
  const tbody = document.getElementById('focus-history-tbody');

  if (focusHistory.length === 0) {
    tbody.innerHTML = '<tr class="empty-row"><td colspan="4">No focus sessions recorded yet.</td></tr>';
    return;
  }

  // Sort most recent first
  const sorted = [...focusHistory].reverse();
  tbody.innerHTML = sorted.map(session => {
    const startDate = session.startTime ? new Date(session.startTime).toLocaleDateString() : '—';
    const startTime = session.startTime ? new Date(session.startTime).toLocaleTimeString([], { hour:'2-digit', minute:'2-digit' }) : '—';
    const dur = session.durationMins ? session.durationMins + ' min' : '—';
    const completed = session.completed;
    const badge = completed
      ? '<span class="focus-badge completed">Completed</span>'
      : '<span class="focus-badge stopped">Stopped</span>';
    return `<tr>
      <td>${startDate}</td>
      <td>${startTime}</td>
      <td>${dur}</td>
      <td>${badge}</td>
    </tr>`;
  }).join('');
}

// ─── All-Time Pages Leaderboard ───────────────────────────────────────────────

async function renderAllTimePages() {
  const allDays = await getAllDays();
  const urlTotals = {};   // url → seconds
  const urlTitles = {};   // url → latest title

  for (const [date, day] of Object.entries(allDays)) {
    for (const [k, v] of Object.entries(day)) {
      if (k.startsWith('url|')) {
        const url = k.slice(4);
        urlTotals[url] = (urlTotals[url] || 0) + v;
      }
      if (k.startsWith('title|')) {
        const url = k.slice(6);
        // Keep last seen title (latest date wins since Object.entries order isn't guaranteed,
        // we just overwrite – good enough)
        if (v) urlTitles[url] = v;
      }
    }
  }

  const sorted = Object.entries(urlTotals)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 50);

  const tbody = document.getElementById('all-time-tbody');
  if (sorted.length === 0) {
    tbody.innerHTML = '<tr class="empty-row"><td colspan="4">No page data recorded yet.</td></tr>';
    return;
  }

  tbody.innerHTML = sorted.map(([url, seconds], i) => {
    const title = urlTitles[url] || '';
    return `<tr>
      <td class="rank-cell">${i + 1}</td>
      <td class="url-cell" title="${esc(url)}">
        <a href="${esc(url)}" target="_blank" style="color:var(--blue);text-decoration:none">${esc(url)}</a>
      </td>
      <td class="title-cell" title="${esc(title)}">${esc(title) || '<span style="color:var(--text3)">—</span>'}</td>
      <td>${fmt(seconds)}</td>
    </tr>`;
  }).join('');
}

// ─── Global Search ────────────────────────────────────────────────────────────

let searchAllDays = null;
let searchInitialized = false;

async function initGlobalSearch() {
  if (!searchInitialized) {
    searchInitialized = true;
    const input = document.getElementById('global-search-input');
    input.addEventListener('input', () => runGlobalSearch(input.value.trim()));
  }
  // Pre-load all days once
  if (!searchAllDays) {
    searchAllDays = await getAllDays();
  }
  const input = document.getElementById('global-search-input');
  if (input.value.trim()) {
    runGlobalSearch(input.value.trim());
  } else {
    document.getElementById('search-results-info').textContent = 'Type to search across all recorded history.';
    document.getElementById('search-results-table').style.display = 'none';
    document.getElementById('search-empty').style.display = 'none';
  }
}

function runGlobalSearch(query) {
  if (!searchAllDays) return;
  const info = document.getElementById('search-results-info');
  const table = document.getElementById('search-results-table');
  const empty = document.getElementById('search-empty');
  const tbody = document.getElementById('search-results-tbody');

  if (!query) {
    info.textContent = 'Type to search across all recorded history.';
    table.style.display = 'none';
    empty.style.display = 'none';
    return;
  }

  const q = query.toLowerCase();
  const results = [];

  for (const [date, day] of Object.entries(searchAllDays).sort().reverse()) {
    for (const [k, v] of Object.entries(day)) {
      if (k.startsWith('_') || k.startsWith('title|') ||
          k.startsWith('visits|') || k.startsWith('urlvisits|')) continue;
      const isUrl = k.startsWith('url|');
      const key = isUrl ? k.slice(4) : k;
      if (key.toLowerCase().includes(q)) {
        results.push({ date, key, seconds: v, isUrl });
        if (results.length >= 200) break;
      }
    }
    if (results.length >= 200) break;
  }

  info.textContent = `${results.length} result${results.length !== 1 ? 's' : ''}${results.length >= 200 ? ' (showing first 200)' : ''}`;

  if (results.length === 0) {
    table.style.display = 'none';
    empty.style.display = 'block';
    return;
  }

  empty.style.display = 'none';
  table.style.display = 'table';
  tbody.innerHTML = results.map(({ date, key, seconds, isUrl }) => {
    const display = isUrl
      ? `<a href="${esc(key)}" target="_blank" style="color:var(--blue);text-decoration:none">${esc(key)}</a>`
      : `<span style="display:flex;align-items:center;gap:6px"><img src="${faviconUrl(key)}" style="width:13px;height:13px;border-radius:2px" alt="" />${esc(key)}</span>`;
    return `<tr>
      <td style="white-space:nowrap;color:var(--text3)">${date}</td>
      <td class="url-cell">${display}</td>
      <td>${fmt(seconds)}</td>
    </tr>`;
  }).join('');
}

// ─── Export ───────────────────────────────────────────────────────────────────

function initExport() {
  const today = getToday();
  const fromEl = document.getElementById('export-from');
  const toEl = document.getElementById('export-to');
  if (!fromEl.value) fromEl.value = today;
  if (!toEl.value) toEl.value = today;
  initImport();
}

async function getExportRows() {
  const from = document.getElementById('export-from').value;
  const to = document.getElementById('export-to').value;
  const inclDomains = document.getElementById('exp-domains').checked;
  const inclPages = document.getElementById('exp-pages').checked;
  const inclTotals = document.getElementById('exp-totals').checked;

  const allDays = await getAllDays();
  const rows = [];
  for (const [date, day] of Object.entries(allDays).sort()) {
    if (date < from || date > to) continue;
    if (inclTotals && day['_browser_total'])
      rows.push({ date, type:'browser_total', key:'_browser_total', seconds:day['_browser_total'], title:'' });
    for (const [k,v] of Object.entries(day)) {
      if (k === '_browser_total' || k === '_timeline') continue;
      if (k.startsWith('title|') || k.startsWith('visits|') || k.startsWith('urlvisits|')) continue;
      if (k.startsWith('url|') && inclPages) {
        const url = k.slice(4);
        const title = day['title|' + url] || '';
        rows.push({ date, type:'page', key:url, seconds:v, title });
      } else if (!k.startsWith('url|') && !k.startsWith('_') && inclDomains) {
        rows.push({ date, type:'domain', key:k, seconds:v, title:'' });
      }
    }
  }
  return rows;
}

document.getElementById('export-csv').addEventListener('click', async () => {
  const rows = await getExportRows();
  const header = 'date,type,domain_or_url,seconds,minutes,title\n';
  const body = rows.map(r =>
    `${r.date},${r.type},"${r.key.replace(/"/g,'""')}",${r.seconds},${(r.seconds/60).toFixed(2)},"${(r.title||'').replace(/"/g,'""')}"`
  ).join('\n');
  downloadFile('time-tracker-export.csv', 'text/csv', header + body);
});

document.getElementById('export-json').addEventListener('click', async () => {
  const rows = await getExportRows();
  const out = {};
  for (const r of rows) {
    if (!out[r.date]) out[r.date] = {};
    out[r.date][r.key] = r.seconds;
    if (r.title) out[r.date]['title|' + r.key] = r.title;
  }
  downloadFile('time-tracker-export.json', 'application/json', JSON.stringify(out, null, 2));
});

function downloadFile(name, mime, content) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  URL.revokeObjectURL(url);
}

// ─── Import ───────────────────────────────────────────────────────────────────

function initImport() {
  const drop = document.getElementById('import-drop');
  const fileInput = document.getElementById('import-file');
  if (drop._init) return;
  drop._init = true;

  drop.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    if (fileInput.files[0]) processImportFile(fileInput.files[0]);
  });

  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('drag-over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('drag-over'));
  drop.addEventListener('drop', e => {
    e.preventDefault(); drop.classList.remove('drag-over');
    if (e.dataTransfer.files[0]) processImportFile(e.dataTransfer.files[0]);
  });
}

function processImportFile(file) {
  const status = document.getElementById('import-status');
  status.textContent = 'Reading file...';
  status.className = 'import-status';

  const reader = new FileReader();
  reader.onload = async e => {
    try {
      const data = JSON.parse(e.target.result);
      let daysImported = 0;
      const allDays = await getAllDays();

      for (const [date, dayData] of Object.entries(data)) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
        const existing = allDays[date] || {};
        for (const [k,v] of Object.entries(dayData)) {
          if (typeof v === 'string') {
            // title keys — just overwrite
            existing[k] = v;
          } else {
            existing[k] = (existing[k]||0) + (typeof v === 'number' ? v : 0);
          }
        }
        await new Promise(r => chrome.storage.local.set({ [date]: existing }, r));
        daysImported++;
      }

      status.textContent = `Imported ${daysImported} day(s) successfully.`;
      status.className = 'import-status ok';
      // Invalidate search cache
      searchAllDays = null;
    } catch(err) {
      status.textContent = 'Invalid JSON file: ' + err.message;
      status.className = 'import-status err';
    }
  };
  reader.readAsText(file);
}

// ─── Init ─────────────────────────────────────────────────────────────────────

updateDateUI();
renderCurrentView();

setInterval(() => {
  if (!['export','heatmap','focus-history','all-time','search'].includes(currentView)) {
    renderCurrentView();
  }
}, 30000);
