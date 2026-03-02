// options.js v3

function esc(str) {
  return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

const DAYS = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];

async function getSettings() {
  return new Promise(r => chrome.storage.local.get(['settings'], res =>
    r(res.settings || defaultSettings())
  ));
}

async function saveSettings(s) {
  return new Promise(r => chrome.storage.local.set({ settings: s }, r));
}

function defaultSettings() {
  return {
    limits: {}, weeklyLimits: {},
    limitAlerts: true, warnThreshold: 80,
    blockOnLimit: {}, scheduledBlocks: [],
    productivity: {},
    dailyGoalSeconds: 0, goalType: 'total',
    ignoredSites: [], cloudSync: false, focusSession: null,
    idleDetection: true, idleThresholdMinutes: 5,
    quietHoursStart: null, quietHoursEnd: null,
    domainNotes: {}, streakGraceDays: 1, trackingPaused: false,
  };
}

// ─── Load ─────────────────────────────────────────────────────────────────────

async function load() {
  const s = await getSettings();

  document.getElementById('toggle-limit-alerts').checked = s.limitAlerts !== false;
  document.getElementById('warn-threshold').value        = s.warnThreshold ?? 80;
  document.getElementById('toggle-sync').checked         = !!s.cloudSync;
  document.getElementById('goal-minutes').value          = s.dailyGoalSeconds ? Math.round(s.dailyGoalSeconds / 60) : 0;
  document.getElementById('goal-type').value             = s.goalType || 'total';
  document.getElementById('streak-grace').value          = s.streakGraceDays ?? 1;
  document.getElementById('toggle-idle').checked         = s.idleDetection !== false;
  document.getElementById('idle-threshold').value        = s.idleThresholdMinutes || 5;
  document.getElementById('quiet-start').value           = s.quietHoursStart || '';
  document.getElementById('quiet-end').value             = s.quietHoursEnd   || '';

  renderProdTable(s.productivity   || {});
  renderLimitsTable(s.limits       || {});
  renderWeeklyLimitsTable(s.weeklyLimits || {});
  renderBlockTable(s.blockOnLimit  || {});
  renderScheduleTable(s.scheduledBlocks || []);
  renderNotesTable(s.domainNotes   || {});
  renderIgnoredTags(s.ignoredSites || []);
}

// ─── Productivity Table ───────────────────────────────────────────────────────

function renderProdTable(productivity) {
  const tbody   = document.getElementById('prod-tbody');
  const entries = Object.entries(productivity);

  if (entries.length === 0) {
    tbody.innerHTML = `<tr><td colspan="3" style="color:var(--text3);text-align:center;padding:14px">No labels yet.</td></tr>`;
    return;
  }

  tbody.innerHTML = entries.map(([domain, label]) => `
    <tr>
      <td><input type="text" class="prod-domain" value="${esc(domain)}" placeholder="youtube.com" /></td>
      <td>
        <select class="prod-label">
          <option value="productive" ${label==='productive'?'selected':''}>Productive</option>
          <option value="neutral"    ${label==='neutral'   ?'selected':''}>Neutral</option>
          <option value="distracting"${label==='distracting'?'selected':''}>Distracting</option>
        </select>
      </td>
      <td><button class="btn-remove" title="Remove">&#10005;</button></td>
    </tr>`).join('');

  tbody.querySelectorAll('.btn-remove').forEach(btn => btn.addEventListener('click', () => btn.closest('tr').remove()));
}

document.getElementById('btn-add-prod').addEventListener('click', () => {
  const tbody = document.getElementById('prod-tbody');
  clearEmpty(tbody);
  const tr = document.createElement('tr');
  tr.innerHTML = `
    <td><input type="text" class="prod-domain" placeholder="e.g. github.com" /></td>
    <td>
      <select class="prod-label">
        <option value="productive">Productive</option>
        <option value="neutral" selected>Neutral</option>
        <option value="distracting">Distracting</option>
      </select>
    </td>
    <td><button class="btn-remove">&#10005;</button></td>`;
  tbody.appendChild(tr);
  tr.querySelector('.btn-remove').addEventListener('click', () => tr.remove());
  tr.querySelector('.prod-domain').focus();
});

function collectProductivity() {
  const out = {};
  document.querySelectorAll('#prod-tbody tr').forEach(row => {
    const d = row.querySelector('.prod-domain')?.value.trim().toLowerCase();
    const l = row.querySelector('.prod-label')?.value;
    if (d && l) out[d] = l;
  });
  return out;
}

// ─── Daily Limits Table ───────────────────────────────────────────────────────

function renderLimitsTable(limits) {
  const tbody   = document.getElementById('limits-tbody');
  const entries = Object.entries(limits);
  if (entries.length === 0) {
    tbody.innerHTML = `<tr><td colspan="3" style="color:var(--text3);text-align:center;padding:14px">No limits set.</td></tr>`;
    return;
  }
  tbody.innerHTML = entries.map(([domain, secs]) => `
    <tr>
      <td><input type="text" class="limit-domain" value="${esc(domain)}" placeholder="youtube.com" /></td>
      <td><input type="number" class="limit-minutes" value="${Math.round(secs/60)}" min="1" max="1440" /></td>
      <td><button class="btn-remove">&#10005;</button></td>
    </tr>`).join('');
  tbody.querySelectorAll('.btn-remove').forEach(btn => btn.addEventListener('click', () => btn.closest('tr').remove()));
}

document.getElementById('btn-add-limit').addEventListener('click', () => {
  const tbody = document.getElementById('limits-tbody');
  clearEmpty(tbody);
  const tr = document.createElement('tr');
  tr.innerHTML = `
    <td><input type="text" class="limit-domain" placeholder="e.g. reddit.com" /></td>
    <td><input type="number" class="limit-minutes" value="60" min="1" max="1440" /></td>
    <td><button class="btn-remove">&#10005;</button></td>`;
  tbody.appendChild(tr);
  tr.querySelector('.btn-remove').addEventListener('click', () => tr.remove());
  tr.querySelector('.limit-domain').focus();
});

function collectLimits() {
  const out = {};
  document.querySelectorAll('#limits-tbody tr').forEach(row => {
    const d = row.querySelector('.limit-domain')?.value.trim().toLowerCase();
    const m = parseInt(row.querySelector('.limit-minutes')?.value, 10);
    if (d && !isNaN(m) && m > 0) out[d] = m * 60;
  });
  return out;
}

// ─── Weekly Limits Table ──────────────────────────────────────────────────────

function renderWeeklyLimitsTable(weeklyLimits) {
  const tbody   = document.getElementById('weekly-limits-tbody');
  const entries = Object.entries(weeklyLimits);
  if (entries.length === 0) {
    tbody.innerHTML = `<tr><td colspan="3" style="color:var(--text3);text-align:center;padding:14px">No weekly limits set.</td></tr>`;
    return;
  }
  tbody.innerHTML = entries.map(([domain, secs]) => `
    <tr>
      <td><input type="text" class="wlimit-domain" value="${esc(domain)}" placeholder="youtube.com" /></td>
      <td><input type="number" class="wlimit-hours" value="${(secs/3600).toFixed(1)}" min="0.5" max="168" step="0.5" /></td>
      <td><button class="btn-remove">&#10005;</button></td>
    </tr>`).join('');
  tbody.querySelectorAll('.btn-remove').forEach(btn => btn.addEventListener('click', () => btn.closest('tr').remove()));
}

document.getElementById('btn-add-weekly-limit').addEventListener('click', () => {
  const tbody = document.getElementById('weekly-limits-tbody');
  clearEmpty(tbody);
  const tr = document.createElement('tr');
  tr.innerHTML = `
    <td><input type="text" class="wlimit-domain" placeholder="e.g. youtube.com" /></td>
    <td><input type="number" class="wlimit-hours" value="5" min="0.5" max="168" step="0.5" /></td>
    <td><button class="btn-remove">&#10005;</button></td>`;
  tbody.appendChild(tr);
  tr.querySelector('.btn-remove').addEventListener('click', () => tr.remove());
  tr.querySelector('.wlimit-domain').focus();
});

function collectWeeklyLimits() {
  const out = {};
  document.querySelectorAll('#weekly-limits-tbody tr').forEach(row => {
    const d = row.querySelector('.wlimit-domain')?.value.trim().toLowerCase();
    const h = parseFloat(row.querySelector('.wlimit-hours')?.value);
    if (d && !isNaN(h) && h > 0) out[d] = Math.round(h * 3600);
  });
  return out;
}

// ─── Block Table ──────────────────────────────────────────────────────────────

function renderBlockTable(blockOnLimit) {
  const tbody   = document.getElementById('block-tbody');
  const entries = Object.entries(blockOnLimit);
  if (entries.length === 0) {
    tbody.innerHTML = `<tr><td colspan="3" style="color:var(--text3);text-align:center;padding:14px">No block rules.</td></tr>`;
    return;
  }
  tbody.innerHTML = entries.map(([domain, mode]) => `
    <tr>
      <td><input type="text" class="block-domain" value="${esc(domain)}" placeholder="youtube.com" /></td>
      <td>
        <select class="block-mode">
          <option value="notify" ${mode==='notify'?'selected':''}>Notify only</option>
          <option value="block"  ${mode==='block' ?'selected':''}>Block page</option>
        </select>
      </td>
      <td><button class="btn-remove">&#10005;</button></td>
    </tr>`).join('');
  tbody.querySelectorAll('.btn-remove').forEach(btn => btn.addEventListener('click', () => btn.closest('tr').remove()));
}

document.getElementById('btn-add-block').addEventListener('click', () => {
  const tbody = document.getElementById('block-tbody');
  clearEmpty(tbody);
  const tr = document.createElement('tr');
  tr.innerHTML = `
    <td><input type="text" class="block-domain" placeholder="e.g. twitter.com" /></td>
    <td>
      <select class="block-mode">
        <option value="notify" selected>Notify only</option>
        <option value="block">Block page</option>
      </select>
    </td>
    <td><button class="btn-remove">&#10005;</button></td>`;
  tbody.appendChild(tr);
  tr.querySelector('.btn-remove').addEventListener('click', () => tr.remove());
  tr.querySelector('.block-domain').focus();
});

function collectBlockOnLimit() {
  const out = {};
  document.querySelectorAll('#block-tbody tr').forEach(row => {
    const d = row.querySelector('.block-domain')?.value.trim().toLowerCase();
    const m = row.querySelector('.block-mode')?.value;
    if (d && m) out[d] = m;
  });
  return out;
}

// ─── Scheduled Blocks Table ───────────────────────────────────────────────────

function renderScheduleTable(scheduledBlocks) {
  const tbody = document.getElementById('schedule-tbody');
  if (scheduledBlocks.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" style="color:var(--text3);text-align:center;padding:14px">No scheduled blocks.</td></tr>`;
    return;
  }
  tbody.innerHTML = scheduledBlocks.map((rule) => `
    <tr>
      <td><input type="text" class="sched-domain" value="${esc(rule.domain)}" placeholder="facebook.com" /></td>
      <td>${buildDayButtons(rule.days || [])}</td>
      <td>
        <input type="number" class="sched-shh" value="${rule.startHH||9}"  min="0" max="23" style="width:50px" />:
        <input type="number" class="sched-smm" value="${rule.startMM||0}"  min="0" max="59" style="width:50px" />
      </td>
      <td>
        <input type="number" class="sched-ehh" value="${rule.endHH||17}"   min="0" max="23" style="width:50px" />:
        <input type="number" class="sched-emm" value="${rule.endMM||0}"    min="0" max="59" style="width:50px" />
      </td>
      <td><button class="btn-remove">&#10005;</button></td>
    </tr>`).join('');

  attachDayButtons(tbody);
  tbody.querySelectorAll('.btn-remove').forEach(btn => btn.addEventListener('click', () => btn.closest('tr').remove()));
}

function buildDayButtons(activeDays) {
  return `<div class="days-check">${DAYS.map((d,i) =>
    `<div class="day-btn ${activeDays.includes(i)?'active':''}" data-day="${i}">${d[0]}</div>`
  ).join('')}</div>`;
}

function attachDayButtons(container) {
  container.querySelectorAll('.day-btn').forEach(btn => {
    btn.addEventListener('click', () => btn.classList.toggle('active'));
  });
}

document.getElementById('btn-add-schedule').addEventListener('click', () => {
  const tbody = document.getElementById('schedule-tbody');
  clearEmpty(tbody);
  const tr = document.createElement('tr');
  tr.innerHTML = `
    <td><input type="text" class="sched-domain" placeholder="e.g. reddit.com" /></td>
    <td>${buildDayButtons([1,2,3,4,5])}</td>
    <td>
      <input type="number" class="sched-shh" value="9"  min="0" max="23" style="width:50px" />:
      <input type="number" class="sched-smm" value="0"  min="0" max="59" style="width:50px" />
    </td>
    <td>
      <input type="number" class="sched-ehh" value="17" min="0" max="23" style="width:50px" />:
      <input type="number" class="sched-emm" value="0"  min="0" max="59" style="width:50px" />
    </td>
    <td><button class="btn-remove">&#10005;</button></td>`;
  tbody.appendChild(tr);
  attachDayButtons(tr);
  tr.querySelector('.btn-remove').addEventListener('click', () => tr.remove());
  tr.querySelector('.sched-domain').focus();
});

function collectScheduledBlocks() {
  const out = [];
  document.querySelectorAll('#schedule-tbody tr').forEach(row => {
    const domain = row.querySelector('.sched-domain')?.value.trim().toLowerCase();
    if (!domain) return;
    const days    = [...row.querySelectorAll('.day-btn.active')].map(b => parseInt(b.dataset.day, 10));
    const startHH = parseInt(row.querySelector('.sched-shh')?.value, 10) || 0;
    const startMM = parseInt(row.querySelector('.sched-smm')?.value, 10) || 0;
    const endHH   = parseInt(row.querySelector('.sched-ehh')?.value, 10) || 17;
    const endMM   = parseInt(row.querySelector('.sched-emm')?.value, 10) || 0;
    out.push({ domain, days, startHH, startMM, endHH, endMM });
  });
  return out;
}

// ─── Domain Notes Table ───────────────────────────────────────────────────────

function renderNotesTable(domainNotes) {
  const tbody   = document.getElementById('notes-tbody');
  const entries = Object.entries(domainNotes);
  if (entries.length === 0) {
    tbody.innerHTML = `<tr><td colspan="3" style="color:var(--text3);text-align:center;padding:14px">No notes yet.</td></tr>`;
    return;
  }
  tbody.innerHTML = entries.map(([domain, note]) => `
    <tr>
      <td><input type="text" class="note-domain" value="${esc(domain)}" placeholder="github.com" /></td>
      <td><textarea class="note-text" rows="2">${esc(note)}</textarea></td>
      <td><button class="btn-remove">&#10005;</button></td>
    </tr>`).join('');
  tbody.querySelectorAll('.btn-remove').forEach(btn => btn.addEventListener('click', () => btn.closest('tr').remove()));
}

document.getElementById('btn-add-note').addEventListener('click', () => {
  const tbody = document.getElementById('notes-tbody');
  clearEmpty(tbody);
  const tr = document.createElement('tr');
  tr.innerHTML = `
    <td><input type="text" class="note-domain" placeholder="e.g. github.com" /></td>
    <td><textarea class="note-text" rows="2" placeholder="e.g. work project"></textarea></td>
    <td><button class="btn-remove">&#10005;</button></td>`;
  tbody.appendChild(tr);
  tr.querySelector('.btn-remove').addEventListener('click', () => tr.remove());
  tr.querySelector('.note-domain').focus();
});

function collectDomainNotes() {
  const out = {};
  document.querySelectorAll('#notes-tbody tr').forEach(row => {
    const d = row.querySelector('.note-domain')?.value.trim().toLowerCase();
    const n = row.querySelector('.note-text')?.value.trim();
    if (d) out[d] = n || '';
  });
  return out;
}

// ─── Ignored Sites Tags ───────────────────────────────────────────────────────

let ignoredSites = [];

function renderIgnoredTags(sites) {
  ignoredSites = [...sites];
  const container = document.getElementById('ignored-tags');
  container.innerHTML = ignoredSites.map((site, i) => `
    <div class="tag">
      ${esc(site)}
      <button data-idx="${i}" title="Remove">&#10005;</button>
    </div>`).join('');
  container.querySelectorAll('button').forEach(btn => {
    btn.addEventListener('click', () => {
      ignoredSites.splice(parseInt(btn.dataset.idx, 10), 1);
      renderIgnoredTags(ignoredSites);
    });
  });
}

document.getElementById('btn-add-ignored').addEventListener('click', addIgnored);
document.getElementById('ignored-input').addEventListener('keydown', e => { if (e.key === 'Enter') addIgnored(); });

function addIgnored() {
  const input = document.getElementById('ignored-input');
  const val   = input.value.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (val && !ignoredSites.includes(val)) {
    ignoredSites.push(val);
    renderIgnoredTags(ignoredSites);
  }
  input.value = '';
  input.focus();
}

// ─── Sidebar highlight ────────────────────────────────────────────────────────

document.querySelectorAll('.side-link').forEach(link => {
  link.addEventListener('click', e => {
    const id = link.getAttribute('href').slice(1);
    const el = document.getElementById(id);
    if (el) { e.preventDefault(); el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    document.querySelectorAll('.side-link').forEach(l => l.classList.remove('active'));
    link.classList.add('active');
  });
});

// ─── Save ─────────────────────────────────────────────────────────────────────

document.getElementById('btn-save').addEventListener('click', async () => {
  const goalMins      = parseInt(document.getElementById('goal-minutes').value, 10) || 0;
  const warnThreshold = parseInt(document.getElementById('warn-threshold').value, 10) || 0;
  const idleThreshold = parseInt(document.getElementById('idle-threshold').value,  10) || 5;
  const streakGrace   = parseInt(document.getElementById('streak-grace').value,    10) ?? 1;
  const quietStart    = document.getElementById('quiet-start').value || null;
  const quietEnd      = document.getElementById('quiet-end').value   || null;

  const settings = {
    limitAlerts:          document.getElementById('toggle-limit-alerts').checked,
    warnThreshold,
    cloudSync:            document.getElementById('toggle-sync').checked,
    dailyGoalSeconds:     goalMins * 60,
    goalType:             document.getElementById('goal-type').value,
    streakGraceDays:      streakGrace,
    idleDetection:        document.getElementById('toggle-idle').checked,
    idleThresholdMinutes: idleThreshold,
    quietHoursStart:      quietStart,
    quietHoursEnd:        quietEnd,
    productivity:         collectProductivity(),
    limits:               collectLimits(),
    weeklyLimits:         collectWeeklyLimits(),
    blockOnLimit:         collectBlockOnLimit(),
    scheduledBlocks:      collectScheduledBlocks(),
    domainNotes:          collectDomainNotes(),
    ignoredSites:         [...ignoredSites],
  };

  // Preserve runtime-only fields
  const existing = await getSettings();
  if (existing.focusSession)    settings.focusSession    = existing.focusSession;
  if (existing.trackingPaused)  settings.trackingPaused  = existing.trackingPaused;

  await saveSettings(settings);

  const status = document.getElementById('save-status');
  status.style.display = 'inline';
  setTimeout(() => { status.style.display = 'none'; }, 2500);
});

// ─── Danger Zone ──────────────────────────────────────────────────────────────

document.getElementById('btn-clear-data').addEventListener('click', () => {
  if (!confirm('Permanently delete ALL browsing time data? This cannot be undone.')) return;
  chrome.storage.local.get(null, data => {
    const keys = Object.keys(data).filter(k => /^\d{4}-\d{2}-\d{2}$/.test(k) || k === 'focusHistory' || k === 'meta');
    chrome.storage.local.remove(keys, () => alert('All tracking data cleared.'));
  });
});

document.getElementById('btn-reset-settings').addEventListener('click', async () => {
  if (!confirm('Reset all settings to defaults?')) return;
  await saveSettings(defaultSettings());
  await load();
  alert('Settings reset to defaults.');
});

// ─── Utils ────────────────────────────────────────────────────────────────────

function clearEmpty(tbody) {
  const empty = tbody.querySelector('td[colspan]');
  if (empty) empty.closest('tr').remove();
}

// ─── Init ─────────────────────────────────────────────────────────────────────

load();
