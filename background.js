// background.js — Service Worker v2
// Features: tracking, badge, blocking, scheduled blocking, focus sessions,
//           streaks/goals, auto-archive, productivity scoring, cloud sync

// ─── Helpers ──────────────────────────────────────────────────────────────────

function getToday() { return new Date().toISOString().slice(0, 10); }

function getDomain(url) {
  try {
    const u = new URL(url);
    if (!['http:', 'https:'].includes(u.protocol)) return null;
    return u.hostname.replace(/^www\./, '');
  } catch { return null; }
}

function normalizeUrl(url) {
  try {
    const u = new URL(url);
    if (!['http:', 'https:'].includes(u.protocol)) return null;
    return u.origin + u.pathname + u.search;
  } catch { return null; }
}

function formatBadge(seconds) {
  if (!seconds || seconds < 60) return '';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h > 0) return `${h}h`;
  return `${m}m`;
}

// ─── Storage helpers ──────────────────────────────────────────────────────────

async function getDay(date) {
  return new Promise(r => chrome.storage.local.get([date], res => r(res[date] || {})));
}

async function saveDay(date, data) {
  return new Promise(r => chrome.storage.local.set({ [date]: data }, r));
}

async function getSettings() {
  return new Promise(r => chrome.storage.local.get(['settings'], res => {
    r(res.settings || defaultSettings());
  }));
}

function defaultSettings() {
  return {
    limits: {},
    limitAlerts: true,
    blockOnLimit: {},        // domain -> 'notify' | 'block'
    scheduledBlocks: [],     // [{domain, days:[0-6], startHH, startMM, endHH, endMM}]
    productivity: {},        // domain -> 'productive' | 'neutral' | 'distracting'
    dailyGoalSeconds: 0,     // 0 = no goal
    ignoredSites: [],
    cloudSync: false,
    focusSession: null       // {endTime, ignoreSites:[]}
  };
}

async function getMeta() {
  return new Promise(r => chrome.storage.local.get(['meta'], res => r(res.meta || {})));
}

async function saveMeta(meta) {
  return new Promise(r => chrome.storage.local.set({ meta }, r));
}

// ─── State ────────────────────────────────────────────────────────────────────

let activeTabId = null;
let activeWindowId = null;
let sessionStart = null;
let currentUrl = null;
let currentDomain = null;
let browserFocused = true;

// Per-hour timeline bucket: { "2026-03-02": { "10": { "youtube.com": 300 } } }
// Stored in the day object under key "timeline"

// ─── Core: commit elapsed time ────────────────────────────────────────────────

async function commitElapsed() {
  if (!sessionStart || !browserFocused) return;
  const now = Date.now();
  const elapsed = Math.round((now - sessionStart) / 1000);
  if (elapsed <= 0) return;
  sessionStart = now; // always advance the clock

  const settings = await getSettings();

  // Ignore list check — advance clock but don't record
  if (currentDomain && settings.ignoredSites.includes(currentDomain)) return;

  const date = getToday();
  const day = await getDay(date);

  day['_browser_total'] = (day['_browser_total'] || 0) + elapsed;

  if (currentDomain) {
    day[currentDomain] = (day[currentDomain] || 0) + elapsed;

    // Timeline: track per-hour
    const hour = String(new Date().getHours());
    if (!day['_timeline']) day['_timeline'] = {};
    if (!day['_timeline'][hour]) day['_timeline'][hour] = {};
    day['_timeline'][hour][currentDomain] = (day['_timeline'][hour][currentDomain] || 0) + elapsed;
  }

  if (currentUrl) {
    const urlKey = 'url|' + currentUrl;
    day[urlKey] = (day[urlKey] || 0) + elapsed;
  }

  await saveDay(date, day);

  // Badge update
  await updateBadge(day, settings);

  // Limit checks
  if (currentDomain) {
    await checkLimit(currentDomain, day[currentDomain] || 0, settings);
  }

  // Streak/goal check
  await checkGoal(day, settings);

  // Cloud sync (lightweight: sync today's summary)
  if (settings.cloudSync) await syncToCloud(date, day);
}

// ─── Badge ────────────────────────────────────────────────────────────────────

async function updateBadge(day, settings) {
  if (!currentDomain) {
    chrome.action.setBadgeText({ text: '' });
    return;
  }
  const secs = day[currentDomain] || 0;
  const text = formatBadge(secs);
  chrome.action.setBadgeText({ text });

  // Color by productivity
  const prod = (settings.productivity || {})[currentDomain] || 'neutral';
  const colors = { productive: '#4ade80', neutral: '#a78bfa', distracting: '#f87171' };
  chrome.action.setBadgeBackgroundColor({ color: colors[prod] || '#a78bfa' });
}

// ─── Limit / blocking ─────────────────────────────────────────────────────────

const notifiedToday = {};

async function checkLimit(domain, totalSeconds, settings) {
  const limit = (settings.limits || {})[domain];
  if (!limit) return;

  const today = getToday();
  const key = `${today}|${domain}`;
  if (notifiedToday[key]) return; // already handled this session

  if (totalSeconds >= limit) {
    notifiedToday[key] = true;
    const mode = (settings.blockOnLimit || {})[domain] || 'notify';

    if (mode === 'block') {
      // Tell content script to redirect
      const tabs = await chrome.tabs.query({});
      for (const tab of tabs) {
        if (getDomain(tab.url || '') === domain) {
          chrome.tabs.update(tab.id, {
            url: chrome.runtime.getURL('block.html') + '?domain=' + encodeURIComponent(domain)
          });
        }
      }
    }

    if (settings.limitAlerts) {
      chrome.notifications.create(`limit-${key}`, {
        type: 'basic',
        iconUrl: 'icons/icon48.png',
        title: 'Time Limit Reached',
        message: `You've hit your daily limit for ${domain} (${formatSec(limit)}).`
      });
    }
  }
}

function formatSec(s) {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

// ─── Scheduled blocking ───────────────────────────────────────────────────────

async function checkScheduledBlocks() {
  const settings = await getSettings();
  const blocks = settings.scheduledBlocks || [];
  if (blocks.length === 0) return;

  const now = new Date();
  const dayOfWeek = now.getDay(); // 0=Sun
  const hh = now.getHours();
  const mm = now.getMinutes();
  const nowMins = hh * 60 + mm;

  for (const rule of blocks) {
    if (!rule.days.includes(dayOfWeek)) continue;
    const start = rule.startHH * 60 + rule.startMM;
    const end = rule.endHH * 60 + rule.endMM;
    const active = start <= end ? (nowMins >= start && nowMins < end)
                                : (nowMins >= start || nowMins < end);
    if (!active) continue;

    // Block any open tabs matching this domain
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (getDomain(tab.url || '') === rule.domain) {
        chrome.tabs.update(tab.id, {
          url: chrome.runtime.getURL('block.html') +
               '?domain=' + encodeURIComponent(rule.domain) +
               '&reason=schedule'
        });
      }
    }
  }
}

// ─── Focus session ────────────────────────────────────────────────────────────

async function checkFocusSession() {
  const settings = await getSettings();
  const focus = settings.focusSession;
  if (!focus || !focus.endTime) return;

  const now = Date.now();
  if (now >= focus.endTime) {
    // Session ended
    settings.focusSession = null;
    await chrome.storage.local.set({ settings });
    chrome.notifications.create('focus-done', {
      type: 'basic',
      iconUrl: 'icons/icon48.png',
      title: 'Focus Session Complete!',
      message: 'Great work. Your focus session has ended.'
    });
    chrome.action.setBadgeText({ text: '' });
    return;
  }

  // Update countdown badge
  const remaining = Math.ceil((focus.endTime - now) / 60000);
  chrome.action.setBadgeText({ text: `${remaining}m` });
  chrome.action.setBadgeBackgroundColor({ color: '#4ade80' });
}

// ─── Streaks & Goals ──────────────────────────────────────────────────────────

async function checkGoal(day, settings) {
  if (!settings.dailyGoalSeconds) return;
  const total = day['_browser_total'] || 0;
  const today = getToday();
  const meta = await getMeta();

  const prevGoalDate = meta.lastGoalHitDate;
  if (prevGoalDate === today) return; // already notified today

  if (total < settings.dailyGoalSeconds) return; // not yet reached goal

  // Notify once when goal is first reached/exceeded today
  meta.lastGoalHitDate = today;

  // Update streak
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  if (meta.lastStreakDate === yesterday) {
    meta.streak = (meta.streak || 0) + 1;
  } else if (meta.lastStreakDate !== today) {
    meta.streak = 1;
  }
  meta.lastStreakDate = today;
  await saveMeta(meta);

  if (settings.limitAlerts) {
    chrome.notifications.create('goal-hit', {
      type: 'basic',
      iconUrl: 'icons/icon48.png',
      title: 'Daily Goal Reached',
        message: `You've hit your daily browser time goal of ${formatSec(settings.dailyGoalSeconds)} (${formatSec(total)} used today).`
    });
  }
}

// ─── Auto-archive: drop days older than 90 days ───────────────────────────────

async function autoArchive() {
  const cutoff = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
  chrome.storage.local.get(null, data => {
    const old = Object.keys(data).filter(k => /^\d{4}-\d{2}-\d{2}$/.test(k) && k < cutoff);
    if (old.length > 0) chrome.storage.local.remove(old);
  });
}

// ─── Cloud sync (chrome.storage.sync — summary only) ─────────────────────────

async function syncToCloud(date, day) {
  try {
    // Only sync domain totals (no url| entries) to stay under sync quota
    const summary = { _browser_total: day['_browser_total'] || 0 };
    for (const [k, v] of Object.entries(day)) {
      if (!k.startsWith('url|') && k !== '_browser_total' && !k.startsWith('_')) {
        summary[k] = v;
      }
    }
    chrome.storage.sync.set({ [`sync_${date}`]: summary });
  } catch (e) { /* quota exceeded — ignore */ }
}

// ─── Tab / window listeners ───────────────────────────────────────────────────

async function switchTo(tabId, windowId) {
  await commitElapsed();
  activeTabId = tabId;
  activeWindowId = windowId;

  if (tabId == null) {
    currentUrl = null; currentDomain = null; sessionStart = null;
    return;
  }

  try {
    const tab = await chrome.tabs.get(tabId);
    currentUrl = normalizeUrl(tab.url || '');
    currentDomain = getDomain(tab.url || '');
  } catch {
    currentUrl = null; currentDomain = null;
  }

  sessionStart = Date.now();
  await checkScheduledBlocks();
}

chrome.tabs.onActivated.addListener(async ({ tabId, windowId }) => {
  await switchTo(tabId, windowId);
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (tabId !== activeTabId || changeInfo.status !== 'complete') return;
  await commitElapsed();
  currentUrl = normalizeUrl(tab.url || '');
  currentDomain = getDomain(tab.url || '');
  sessionStart = Date.now();
  await checkScheduledBlocks();
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  if (tabId !== activeTabId) return;
  await commitElapsed();
  activeTabId = null; currentUrl = null; currentDomain = null; sessionStart = null;
  chrome.action.setBadgeText({ text: '' });
});

chrome.windows.onFocusChanged.addListener(async (windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) {
    await commitElapsed();
    browserFocused = false;
    sessionStart = null;
    chrome.action.setBadgeText({ text: '' });
  } else {
    browserFocused = true;
    activeWindowId = windowId;
    try {
      const [tab] = await chrome.tabs.query({ active: true, windowId });
      if (tab) await switchTo(tab.id, windowId);
    } catch { /* ignore */ }
  }
});

// ─── Keyboard command ─────────────────────────────────────────────────────────

chrome.commands.onCommand.addListener(cmd => {
  if (cmd === 'open_dashboard') {
    chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html') });
  }
});

// ─── Alarms ───────────────────────────────────────────────────────────────────

async function ensureAlarms() {
  const existing = await chrome.alarms.getAll();
  const names = new Set(existing.map(a => a.name));
  if (!names.has('flush'))          chrome.alarms.create('flush',          { periodInMinutes: 0.5 });
  if (!names.has('schedule-check')) chrome.alarms.create('schedule-check', { periodInMinutes: 1   });
  if (!names.has('archive'))        chrome.alarms.create('archive',        { periodInMinutes: 60  });
  if (!names.has('focus-check'))    chrome.alarms.create('focus-check',    { periodInMinutes: 0.5 });
}

ensureAlarms();

chrome.alarms.onAlarm.addListener(async (alarm) => {
  // Re-enable block after override period expires
  if (alarm.name.startsWith('reblock|')) {
    const domain = alarm.name.slice('reblock|'.length);
    const settings = await getSettings();
    if (!settings.blockOnLimit) settings.blockOnLimit = {};
    settings.blockOnLimit[domain] = 'block';
    await chrome.storage.local.set({ settings });
    return;
  }

  if (alarm.name === 'flush') {    await commitElapsed();
    // Reset daily notification state at midnight
    const today = getToday();
    for (const k of Object.keys(notifiedToday)) {
      if (!k.startsWith(today)) delete notifiedToday[k];
    }
  }
  if (alarm.name === 'schedule-check') await checkScheduledBlocks();
  if (alarm.name === 'archive') await autoArchive();
  if (alarm.name === 'focus-check') await checkFocusSession();
});

// ─── Message API (from popup/dashboard) ──────────────────────────────────────

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'START_FOCUS') {
    const { durationMinutes, ignoreSites } = msg;
    getSettings().then(async settings => {
      settings.focusSession = {
        endTime: Date.now() + durationMinutes * 60000,
        ignoreSites: ignoreSites || []
      };
      await chrome.storage.local.set({ settings });
      chrome.notifications.create('focus-start', {
        type: 'basic',
        iconUrl: 'icons/icon48.png',
        title: 'Focus Session Started',
        message: `Stay focused for ${durationMinutes} minutes. You've got this!`
      });
      sendResponse({ ok: true });
    });
    return true;
  }

  if (msg.type === 'STOP_FOCUS') {
    getSettings().then(async settings => {
      settings.focusSession = null;
      await chrome.storage.local.set({ settings });
      chrome.action.setBadgeText({ text: '' });
      sendResponse({ ok: true });
    });
    return true;
  }

  if (msg.type === 'OVERRIDE_BLOCK') {
    const { domain, minutes } = msg;
    getSettings().then(async settings => {
      // Temporarily remove block for this domain
      if (settings.blockOnLimit) delete settings.blockOnLimit[domain];
      // Also clear the notified flag so the limit check can fire again after override
      const today = getToday();
      delete notifiedToday[`${today}|${domain}`];
      await chrome.storage.local.set({ settings });
      // Schedule re-enable via alarm (service-worker safe)
      await chrome.alarms.create(`reblock|${domain}`, { delayInMinutes: minutes });
      sendResponse({ ok: true });
    });
    return true;
  }

  if (msg.type === 'GET_FOCUS') {
    getSettings().then(settings => {
      sendResponse({ focusSession: settings.focusSession || null });
    });
    return true;
  }

  if (msg.type === 'GET_META') {
    getMeta().then(meta => sendResponse({ meta }));
    return true;
  }

  if (msg.type === 'GET_CURRENT') {
    sendResponse({ domain: currentDomain, url: currentUrl });
  }
});

// ─── Startup ──────────────────────────────────────────────────────────────────

async function init() {
  try {
    await autoArchive();
    const windows = await chrome.windows.getAll({ populate: false });
    const focused = windows.find(w => w.focused);
    if (focused) {
      const [tab] = await chrome.tabs.query({ active: true, windowId: focused.id });
      if (tab) {
        activeWindowId = focused.id;
        currentUrl = normalizeUrl(tab.url || '');
        currentDomain = getDomain(tab.url || '');
        activeTabId = tab.id;
        sessionStart = Date.now();
        browserFocused = true;
      }
    }
  } catch (e) { console.error('[TimeTracker] init error', e); }
}

init();
