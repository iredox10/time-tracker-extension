// background.js — Service Worker: Core Tracking Engine
// Tracks time spent on each tab (domain + full URL) and total browser time.

// ─── State ────────────────────────────────────────────────────────────────────
let activeTabId = null;
let activeWindowId = null;
let sessionStart = null;       // ms timestamp when current session began
let currentUrl = null;
let currentDomain = null;
let browserFocused = true;

// ─── Helpers ──────────────────────────────────────────────────────────────────

function getToday() {
  return new Date().toISOString().slice(0, 10); // "YYYY-MM-DD"
}

function getDomain(url) {
  try {
    const u = new URL(url);
    // skip chrome-internal, extension, and empty pages
    if (!['http:', 'https:'].includes(u.protocol)) return null;
    return u.hostname;
  } catch {
    return null;
  }
}

function normalizeUrl(url) {
  try {
    const u = new URL(url);
    if (!['http:', 'https:'].includes(u.protocol)) return null;
    // strip fragment, keep path + query
    return u.origin + u.pathname + u.search;
  } catch {
    return null;
  }
}

// ─── Storage helpers ──────────────────────────────────────────────────────────

async function getDay(date) {
  return new Promise(resolve => {
    chrome.storage.local.get([date], result => {
      resolve(result[date] || {});
    });
  });
}

async function saveDay(date, data) {
  return new Promise(resolve => {
    chrome.storage.local.set({ [date]: data }, resolve);
  });
}

async function getSettings() {
  return new Promise(resolve => {
    chrome.storage.local.get(['settings'], result => {
      resolve(result.settings || { limits: {}, limitAlerts: true });
    });
  });
}

// ─── Core: commit elapsed time ────────────────────────────────────────────────

async function commitElapsed() {
  if (!sessionStart || !browserFocused) return;

  const now = Date.now();
  const elapsed = Math.round((now - sessionStart) / 1000); // seconds
  if (elapsed <= 0) return;

  sessionStart = now; // reset for next flush

  const date = getToday();
  const day = await getDay(date);

  // Always accumulate browser total
  day['_browser_total'] = (day['_browser_total'] || 0) + elapsed;

  if (currentDomain) {
    day[currentDomain] = (day[currentDomain] || 0) + elapsed;
  }

  if (currentUrl) {
    const urlKey = 'url|' + currentUrl;
    day[urlKey] = (day[urlKey] || 0) + elapsed;
  }

  await saveDay(date, day);

  // Check limits after saving
  if (currentDomain) {
    await checkLimit(currentDomain, day[currentDomain] || 0);
  }
}

// ─── Limit checking ───────────────────────────────────────────────────────────

const notifiedToday = new Set(); // avoid spam

async function checkLimit(domain, totalSeconds) {
  const settings = await getSettings();
  if (!settings.limitAlerts) return;
  const limit = settings.limits[domain];
  if (!limit) return;

  const key = `${getToday()}|${domain}`;
  if (totalSeconds >= limit && !notifiedToday.has(key)) {
    notifiedToday.add(key);
    chrome.notifications.create({
      type: 'basic',
      iconUrl: 'icons/icon48.png',
      title: 'Time Limit Reached',
      message: `You've hit your daily limit for ${domain} (${formatSeconds(limit)}).`
    });
  }
}

function formatSeconds(s) {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

// ─── Tab / window listeners ───────────────────────────────────────────────────

async function switchTo(tabId, windowId) {
  // Commit time for the outgoing session first
  await commitElapsed();

  activeTabId = tabId;
  activeWindowId = windowId;

  if (tabId == null) {
    currentUrl = null;
    currentDomain = null;
    sessionStart = null;
    return;
  }

  try {
    const tab = await chrome.tabs.get(tabId);
    currentUrl = normalizeUrl(tab.url || '');
    currentDomain = getDomain(tab.url || '');
  } catch {
    currentUrl = null;
    currentDomain = null;
  }

  sessionStart = Date.now();
}

// Tab activated (switched tabs)
chrome.tabs.onActivated.addListener(async ({ tabId, windowId }) => {
  await switchTo(tabId, windowId);
});

// Tab URL updated (navigation within tab)
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (tabId !== activeTabId) return;
  if (changeInfo.status !== 'complete') return;
  await commitElapsed();
  currentUrl = normalizeUrl(tab.url || '');
  currentDomain = getDomain(tab.url || '');
  sessionStart = Date.now();
});

// Tab closed
chrome.tabs.onRemoved.addListener(async (tabId) => {
  if (tabId !== activeTabId) return;
  await commitElapsed();
  activeTabId = null;
  currentUrl = null;
  currentDomain = null;
  sessionStart = null;
});

// Window focus changed
chrome.windows.onFocusChanged.addListener(async (windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) {
    // Browser lost focus entirely
    await commitElapsed();
    browserFocused = false;
    sessionStart = null;
  } else {
    browserFocused = true;
    activeWindowId = windowId;
    // Find the active tab in this window
    try {
      const [tab] = await chrome.tabs.query({ active: true, windowId });
      if (tab) {
        await switchTo(tab.id, windowId);
      }
    } catch {
      // ignore
    }
  }
});

// ─── Alarm: periodic flush every 30s ─────────────────────────────────────────

chrome.alarms.create('flush', { periodInMinutes: 0.5 }); // 30 seconds

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === 'flush') {
    await commitElapsed();
    // Reset notifiedToday at midnight
    const today = getToday();
    if (!notifiedToday._date || notifiedToday._date !== today) {
      notifiedToday.clear();
      notifiedToday._date = today;
    }
  }
});

// ─── Startup: restore active tab ─────────────────────────────────────────────

async function init() {
  try {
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
  } catch (e) {
    console.error('[TimeTracker] init error', e);
  }
}

init();
