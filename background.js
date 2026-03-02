// background.js — Service Worker v3
// New features: idle detection, visit counts, tab titles, warning alerts,
//   weekly limits, quiet hours, focus session history, badge pause toggle,
//   streak grace period, goal type, domain notes, OVERRIDE_BLOCK alarm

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

function formatSec(s) {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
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
    weeklyLimits: {},          // domain -> seconds per week
    limitAlerts: true,
    warnThreshold: 80,         // percent of limit to warn at (0 = disabled)
    blockOnLimit: {},
    scheduledBlocks: [],
    productivity: {},
    dailyGoalSeconds: 0,
    goalType: 'total',         // 'total' | 'productive'
    ignoredSites: [],
    cloudSync: false,
    focusSession: null,
    idleDetection: true,
    idleThresholdMinutes: 5,
    quietHoursStart: null,     // "22:00"
    quietHoursEnd: null,       // "08:00"
    domainNotes: {},           // domain -> string
    streakGraceDays: 1,        // missed days before streak resets
    trackingPaused: false,
  };
}

async function getMeta() {
  return new Promise(r => chrome.storage.local.get(['meta'], res => r(res.meta || {})));
}

async function saveMeta(meta) {
  return new Promise(r => chrome.storage.local.set({ meta }, r));
}

// Focus session history stored under key 'focusHistory'
async function getFocusHistory() {
  return new Promise(r => chrome.storage.local.get(['focusHistory'], res => r(res.focusHistory || [])));
}
async function saveFocusHistory(h) {
  return new Promise(r => chrome.storage.local.set({ focusHistory: h }, r));
}

// ─── State ────────────────────────────────────────────────────────────────────

let activeTabId    = null;
let activeWindowId = null;
let sessionStart   = null;
let currentUrl     = null;
let currentDomain  = null;
let currentTitle   = null;
let browserFocused = true;
let isIdle         = false;   // set by chrome.idle listener

// ─── Core: commit elapsed time ────────────────────────────────────────────────

async function commitElapsed() {
  const settings = await getSettings();

  if (settings.trackingPaused) return;
  if (!sessionStart || !browserFocused || isIdle) return;

  const now = Date.now();
  const elapsed = Math.round((now - sessionStart) / 1000);
  if (elapsed <= 0) return;
  sessionStart = now; // always advance the clock

  // Ignore list check — advance clock but don't record
  if (currentDomain && settings.ignoredSites.includes(currentDomain)) return;

  const date = getToday();
  const day  = await getDay(date);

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

    // Store tab title alongside URL
    if (currentTitle) {
      day['title|' + currentUrl] = currentTitle;
    }
  }

  await saveDay(date, day);

  // Badge update
  await updateBadge(day, settings);

  // Limit checks
  if (currentDomain) {
    await checkLimit(currentDomain, day[currentDomain] || 0, settings, day);
    await checkWeeklyLimit(currentDomain, settings);
  }

  // Streak/goal check
  await checkGoal(day, settings);

  // Cloud sync
  if (settings.cloudSync) await syncToCloud(date, day);
}

// ─── Badge ────────────────────────────────────────────────────────────────────

async function updateBadge(day, settings) {
  if (settings.trackingPaused) {
    chrome.action.setBadgeText({ text: '⏸' });
    chrome.action.setBadgeBackgroundColor({ color: '#555577' });
    return;
  }
  if (!currentDomain) {
    chrome.action.setBadgeText({ text: '' });
    return;
  }
  const secs = day[currentDomain] || 0;
  const text  = formatBadge(secs);
  chrome.action.setBadgeText({ text });

  const prod   = (settings.productivity || {})[currentDomain] || 'neutral';
  const colors = { productive: '#4ade80', neutral: '#a78bfa', distracting: '#f87171' };
  chrome.action.setBadgeBackgroundColor({ color: colors[prod] || '#a78bfa' });
}

// ─── Quiet hours check ────────────────────────────────────────────────────────

function isInQuietHours(settings) {
  if (!settings.quietHoursStart || !settings.quietHoursEnd) return false;
  const now = new Date();
  const nowMins = now.getHours() * 60 + now.getMinutes();
  const [sh, sm] = settings.quietHoursStart.split(':').map(Number);
  const [eh, em] = settings.quietHoursEnd.split(':').map(Number);
  const start = sh * 60 + sm;
  const end   = eh * 60 + em;
  // handles overnight ranges (e.g. 22:00–08:00)
  return start <= end
    ? (nowMins >= start && nowMins < end)
    : (nowMins >= start || nowMins < end);
}

function maybeNotify(id, opts, settings) {
  if (isInQuietHours(settings)) return;
  if (!settings.limitAlerts) return;
  chrome.notifications.create(id, { type: 'basic', iconUrl: 'icons/icon48.png', ...opts });
}

// ─── Limit / blocking ─────────────────────────────────────────────────────────

const notifiedToday  = {}; // key: date|domain  value: 'warn' | 'limit'

async function checkLimit(domain, totalSeconds, settings, day) {
  const limit = (settings.limits || {})[domain];
  if (!limit) return;

  const today = getToday();
  const key   = `${today}|${domain}`;
  const state = notifiedToday[key]; // undefined | 'warn' | 'limit'

  // 80% warning
  const warnPct = settings.warnThreshold || 80;
  if (warnPct > 0 && state === undefined && totalSeconds >= limit * (warnPct / 100)) {
    notifiedToday[key] = 'warn';
    const remaining = limit - totalSeconds;
    maybeNotify(`warn-${key}`, {
      title: `Approaching limit — ${domain}`,
      message: `${warnPct}% of your daily limit used. ${formatSec(remaining)} remaining.`
    }, settings);
  }

  // 100% limit reached
  if (state !== 'limit' && totalSeconds >= limit) {
    notifiedToday[key] = 'limit';
    const mode = (settings.blockOnLimit || {})[domain] || 'notify';

    if (mode === 'block') {
      const tabs = await chrome.tabs.query({});
      for (const tab of tabs) {
        if (getDomain(tab.url || '') === domain) {
          chrome.tabs.update(tab.id, {
            url: chrome.runtime.getURL('block.html') + '?domain=' + encodeURIComponent(domain)
          });
        }
      }
    }

    maybeNotify(`limit-${key}`, {
      title: 'Time Limit Reached',
      message: `You've hit your daily limit for ${domain} (${formatSec(limit)}).`
    }, settings);
  }
}

// ─── Weekly limits ────────────────────────────────────────────────────────────

const notifiedWeekly = {}; // key: weekStart|domain  value: true

async function checkWeeklyLimit(domain, settings) {
  const limit = (settings.weeklyLimits || {})[domain];
  if (!limit) return;

  // Compute this week's total for domain
  const today    = new Date(getToday() + 'T12:00:00');
  const dow      = today.getDay();
  const mondayOffset = dow === 0 ? -6 : 1 - dow;
  const monday   = new Date(today);
  monday.setDate(today.getDate() + mondayOffset);
  const weekStart = monday.toISOString().slice(0, 10);

  const key = `${weekStart}|${domain}`;
  if (notifiedWeekly[key]) return;

  let weekTotal = 0;
  for (let i = 0; i < 7; i++) {
    const d = new Date(monday); d.setDate(monday.getDate() + i);
    const dateStr = d.toISOString().slice(0, 10);
    const dayData = await getDay(dateStr);
    weekTotal += dayData[domain] || 0;
  }

  if (weekTotal >= limit) {
    notifiedWeekly[key] = true;
    const s = await getSettings();
    maybeNotify(`weekly-${key}`, {
      title: 'Weekly Limit Reached',
      message: `You've used ${formatSec(weekTotal)} on ${domain} this week (limit: ${formatSec(limit)}).`
    }, s);
  }
}

// ─── Scheduled blocking ───────────────────────────────────────────────────────

async function checkScheduledBlocks() {
  const settings = await getSettings();
  const blocks   = settings.scheduledBlocks || [];
  if (blocks.length === 0) return;

  const now      = new Date();
  const dayOfWeek = now.getDay();
  const nowMins  = now.getHours() * 60 + now.getMinutes();

  for (const rule of blocks) {
    if (!rule.days.includes(dayOfWeek)) continue;
    const start  = rule.startHH * 60 + rule.startMM;
    const end    = rule.endHH   * 60 + rule.endMM;
    const active = start <= end
      ? (nowMins >= start && nowMins < end)
      : (nowMins >= start || nowMins < end);
    if (!active) continue;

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
  const focus    = settings.focusSession;
  if (!focus || !focus.endTime) return;

  const now = Date.now();
  if (now >= focus.endTime) {
    // Log to history
    const hist = await getFocusHistory();
    hist.unshift({
      startTime:    focus.startTime || (focus.endTime - focus.durationMinutes * 60000),
      endTime:      focus.endTime,
      durationMins: focus.durationMinutes || Math.round((focus.endTime - (focus.startTime || 0)) / 60000),
      completed:    true,
    });
    if (hist.length > 100) hist.length = 100; // keep last 100
    await saveFocusHistory(hist);

    settings.focusSession = null;
    await chrome.storage.local.set({ settings });

    chrome.notifications.create('focus-done', {
      type: 'basic', iconUrl: 'icons/icon48.png',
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

  const goalType = settings.goalType || 'total';
  let relevant = 0;

  if (goalType === 'total') {
    relevant = day['_browser_total'] || 0;
  } else {
    // 'productive' — sum seconds on domains labelled productive
    const prod = settings.productivity || {};
    for (const [k, v] of Object.entries(day)) {
      if (!k.startsWith('url|') && !k.startsWith('_') && !k.startsWith('title|')) {
        if ((prod[k] || 'neutral') === 'productive') relevant += v;
      }
    }
  }

  const today = getToday();
  const meta  = await getMeta();
  if (meta.lastGoalHitDate === today) return;
  if (relevant < settings.dailyGoalSeconds) return;

  meta.lastGoalHitDate = today;

  // Streak with grace period
  const graceDays = settings.streakGraceDays ?? 1;
  let streakBroken = true;
  for (let g = 1; g <= graceDays + 1; g++) {
    const candidate = new Date(Date.now() - g * 86400000).toISOString().slice(0, 10);
    if (meta.lastStreakDate === candidate) {
      streakBroken = false;
      break;
    }
  }

  if (!streakBroken || meta.lastStreakDate === today) {
    meta.streak = (meta.streak || 0) + 1;
  } else {
    meta.streak = 1;
  }
  meta.lastStreakDate = today;
  await saveMeta(meta);

  const label = goalType === 'productive' ? 'productive browsing' : 'browser time';
  maybeNotify('goal-hit', {
    title: 'Daily Goal Reached',
    message: `You've hit your daily goal of ${formatSec(settings.dailyGoalSeconds)} ${label}!`
  }, settings);
}

// ─── Auto-archive ─────────────────────────────────────────────────────────────

async function autoArchive() {
  const cutoff = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
  chrome.storage.local.get(null, data => {
    const old = Object.keys(data).filter(k => /^\d{4}-\d{2}-\d{2}$/.test(k) && k < cutoff);
    if (old.length > 0) chrome.storage.local.remove(old);
  });
}

// ─── Cloud sync ───────────────────────────────────────────────────────────────

async function syncToCloud(date, day) {
  try {
    const summary = { _browser_total: day['_browser_total'] || 0 };
    for (const [k, v] of Object.entries(day)) {
      if (!k.startsWith('url|') && !k.startsWith('title|') && k !== '_browser_total' && !k.startsWith('_')) {
        summary[k] = v;
      }
    }
    chrome.storage.sync.set({ [`sync_${date}`]: summary });
  } catch { /* quota exceeded */ }
}

// ─── Tab / window listeners ───────────────────────────────────────────────────

async function switchTo(tabId, windowId) {
  await commitElapsed();
  activeTabId    = tabId;
  activeWindowId = windowId;

  if (tabId == null) {
    currentUrl = null; currentDomain = null; currentTitle = null; sessionStart = null;
    return;
  }

  try {
    const tab  = await chrome.tabs.get(tabId);
    currentUrl    = normalizeUrl(tab.url || '');
    currentDomain = getDomain(tab.url || '');
    currentTitle  = tab.title || null;
  } catch {
    currentUrl = null; currentDomain = null; currentTitle = null;
  }

  // Record visit count
  if (currentDomain) await recordVisit(currentDomain, currentUrl);

  sessionStart = Date.now();
  await checkScheduledBlocks();
}

async function recordVisit(domain, url) {
  const date = getToday();
  const day  = await getDay(date);
  const visitKey = 'visits|' + domain;
  day[visitKey] = (day[visitKey] || 0) + 1;
  if (url) {
    const urlVisitKey = 'urlvisits|' + url;
    day[urlVisitKey] = (day[urlVisitKey] || 0) + 1;
  }
  await saveDay(date, day);
}

chrome.tabs.onActivated.addListener(async ({ tabId, windowId }) => {
  await switchTo(tabId, windowId);
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (tabId !== activeTabId) return;
  // Update title whenever it changes
  if (changeInfo.title) currentTitle = changeInfo.title;
  if (changeInfo.status !== 'complete') return;
  await commitElapsed();
  currentUrl    = normalizeUrl(tab.url || '');
  currentDomain = getDomain(tab.url || '');
  currentTitle  = tab.title || null;
  if (currentDomain) await recordVisit(currentDomain, currentUrl);
  sessionStart = Date.now();
  await checkScheduledBlocks();
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  if (tabId !== activeTabId) return;
  await commitElapsed();
  activeTabId = null; currentUrl = null; currentDomain = null; currentTitle = null; sessionStart = null;
  chrome.action.setBadgeText({ text: '' });
});

chrome.windows.onFocusChanged.addListener(async (windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) {
    await commitElapsed();
    browserFocused = false;
    sessionStart   = null;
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

// ─── Idle detection ───────────────────────────────────────────────────────────

chrome.idle.onStateChanged.addListener(async (state) => {
  const settings = await getSettings();
  if (!settings.idleDetection) return;

  if (state === 'active') {
    if (isIdle) {
      isIdle       = false;
      sessionStart = Date.now(); // restart clock from now (don't count idle gap)
    }
  } else {
    // 'idle' or 'locked'
    if (!isIdle) {
      await commitElapsed(); // flush what was active
      isIdle       = true;
      sessionStart = null;
    }
  }
});

async function applyIdleThreshold(settings) {
  const mins = settings.idleDetection ? (settings.idleThresholdMinutes || 5) : 0;
  if (mins > 0) {
    chrome.idle.setDetectionInterval(mins * 60);
  }
}

// ─── Badge click → toggle pause ───────────────────────────────────────────────

chrome.action.onClicked && chrome.action.onClicked.addListener(async () => {
  // This only fires when there is NO popup. Since we have a popup defined in manifest,
  // we handle this via message from popup instead (see GET_PAUSE_STATE / TOGGLE_PAUSE).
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
  const names    = new Set(existing.map(a => a.name));
  if (!names.has('flush'))          chrome.alarms.create('flush',          { periodInMinutes: 0.5 });
  if (!names.has('schedule-check')) chrome.alarms.create('schedule-check', { periodInMinutes: 1   });
  if (!names.has('archive'))        chrome.alarms.create('archive',        { periodInMinutes: 60  });
  if (!names.has('focus-check'))    chrome.alarms.create('focus-check',    { periodInMinutes: 0.5 });
}

ensureAlarms();

chrome.alarms.onAlarm.addListener(async (alarm) => {
  // Re-enable block after override period expires
  if (alarm.name.startsWith('reblock|')) {
    const domain   = alarm.name.slice('reblock|'.length);
    const settings = await getSettings();
    if (!settings.blockOnLimit) settings.blockOnLimit = {};
    settings.blockOnLimit[domain] = 'block';
    await chrome.storage.local.set({ settings });
    return;
  }

  if (alarm.name === 'flush') {
    await commitElapsed();
    // Reset daily notification state at midnight
    const today = getToday();
    for (const k of Object.keys(notifiedToday)) {
      if (!k.startsWith(today)) delete notifiedToday[k];
    }
  }
  if (alarm.name === 'schedule-check') await checkScheduledBlocks();
  if (alarm.name === 'archive')        await autoArchive();
  if (alarm.name === 'focus-check')    await checkFocusSession();
});

// ─── Message API ──────────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {

  if (msg.type === 'START_FOCUS') {
    const { durationMinutes, ignoreSites } = msg;
    getSettings().then(async settings => {
      const now = Date.now();
      settings.focusSession = {
        startTime:       now,
        endTime:         now + durationMinutes * 60000,
        durationMinutes: durationMinutes,
        ignoreSites:     ignoreSites || []
      };
      await chrome.storage.local.set({ settings });
      chrome.notifications.create('focus-start', {
        type: 'basic', iconUrl: 'icons/icon48.png',
        title: 'Focus Session Started',
        message: `Stay focused for ${durationMinutes} minutes. You've got this!`
      });
      sendResponse({ ok: true });
    });
    return true;
  }

  if (msg.type === 'STOP_FOCUS') {
    getSettings().then(async settings => {
      // Log as incomplete if stopped early
      if (settings.focusSession) {
        const f    = settings.focusSession;
        const hist = await getFocusHistory();
        hist.unshift({
          startTime:    f.startTime || Date.now(),
          endTime:      Date.now(),
          durationMins: f.durationMinutes || 0,
          completed:    false,
        });
        if (hist.length > 100) hist.length = 100;
        await saveFocusHistory(hist);
      }
      settings.focusSession = null;
      await chrome.storage.local.set({ settings });
      chrome.action.setBadgeText({ text: '' });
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
    sendResponse({ domain: currentDomain, url: currentUrl, title: currentTitle });
  }

  if (msg.type === 'OVERRIDE_BLOCK') {
    const { domain, minutes } = msg;
    getSettings().then(async settings => {
      if (settings.blockOnLimit) delete settings.blockOnLimit[domain];
      const today = getToday();
      delete notifiedToday[`${today}|${domain}`];
      await chrome.storage.local.set({ settings });
      await chrome.alarms.create(`reblock|${domain}`, { delayInMinutes: minutes });
      sendResponse({ ok: true });
    });
    return true;
  }

  if (msg.type === 'TOGGLE_PAUSE') {
    getSettings().then(async settings => {
      settings.trackingPaused = !settings.trackingPaused;
      await chrome.storage.local.set({ settings });
      if (settings.trackingPaused) {
        await commitElapsed();
        sessionStart = null;
        chrome.action.setBadgeText({ text: '⏸' });
        chrome.action.setBadgeBackgroundColor({ color: '#555577' });
      } else {
        sessionStart = Date.now();
        chrome.action.setBadgeText({ text: '' });
      }
      sendResponse({ paused: settings.trackingPaused });
    });
    return true;
  }

  if (msg.type === 'GET_PAUSE_STATE') {
    getSettings().then(settings => sendResponse({ paused: !!settings.trackingPaused }));
    return true;
  }

  if (msg.type === 'GET_FOCUS_HISTORY') {
    getFocusHistory().then(hist => sendResponse({ history: hist }));
    return true;
  }
});

// ─── Startup ──────────────────────────────────────────────────────────────────

async function init() {
  try {
    await autoArchive();
    const settings = await getSettings();
    await applyIdleThreshold(settings);

    const windows = await chrome.windows.getAll({ populate: false });
    const focused = windows.find(w => w.focused);
    if (focused) {
      const [tab] = await chrome.tabs.query({ active: true, windowId: focused.id });
      if (tab) {
        activeWindowId = focused.id;
        currentUrl     = normalizeUrl(tab.url || '');
        currentDomain  = getDomain(tab.url || '');
        currentTitle   = tab.title || null;
        activeTabId    = tab.id;
        sessionStart   = Date.now();
        browserFocused = true;
      }
    }
  } catch (e) { console.error('[TimeTracker] init error', e); }
}

init();
