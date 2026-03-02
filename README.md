# Browser Time Tracker

A privacy-first, fully-featured Chrome extension (Manifest V3) that tracks, analyzes, and helps you control every minute you spend in the browser — all data stays on your machine.

![Manifest V3](https://img.shields.io/badge/Manifest-V3-blue)
![Chrome Extension](https://img.shields.io/badge/Chrome-Extension-yellow)
![License](https://img.shields.io/badge/License-MIT-green)

---

## Features

### Core Tracking
- Tracks time at both **domain** and **full URL** level simultaneously
- Records **visit counts** per domain and per URL
- Stores **page titles** alongside URLs for rich history
- **Always-on** by default — no gaps, no missed time
- `chrome.alarms` data flush every 30 seconds — survives MV3 service worker termination
- **Idle detection** — pause tracking when the system is idle (configurable threshold, default 5 min)
- **Quiet hours** — suppress tracking and notifications on a nightly schedule (supports overnight ranges, e.g. 22:00–08:00)
- **Manual pause / resume** — one click from the popup

### Popup
- Live **productivity score bar** (productive % of total time)
- Today's **total browser time**, **day streak**, and **goal progress**
- **Current site** card with favicon, time-today, and productivity dot
- **Quick-action buttons** on the current site:
  - Change productivity label (Productive / Neutral / Distracting) inline, without opening Settings
  - One-click ignore site — stops tracking it immediately
- **Pause / Resume** tracking with a prominent red banner when paused
- **Dark / Light theme** toggle, persisted in `localStorage`
- Top 7 sites today with relative bar chart and productivity color coding
- **Focus Mode** timer — 15, 25, 50, or 90 minute sessions with live countdown

### Dashboard

| View | What it shows |
|---|---|
| **Overview** | Cards (total, productivity %, sites, pages), top-10 domain bars, donut chart, domain notes |
| **Sites** | Full domain table — time, % of total, visit count, productivity badge, daily limit status, note |
| **Pages** | All URLs visited with title column, filterable by URL keyword |
| **Timeline** | Hourly stacked bar chart showing site activity across the day |
| **Heatmap** | 90-day activity heatmap — **click any cell** to jump to that day's overview |
| **Weekly** | This week vs last week bar chart, daily average, **distraction trend card** (week-over-week %) |
| **Monthly** | Full-month daily bar chart, monthly total, daily average, active days |
| **Daily Summary** | Human-readable summary: total, score, top 5 sites, new sites vs yesterday |
| **Focus History** | All past focus sessions — date, start time, duration, Completed / Stopped badge |
| **All-Time Pages** | Top 50 URLs by total accumulated time across all history, with resolved page titles |
| **Search** | Full-text search across all domains and URLs in stored history with date and time |
| **Export / Import** | CSV and JSON export with date range + include/exclude filters; JSON import merges data |

### Productivity & Goals
- Label any domain **Productive**, **Neutral**, or **Distracting**
- **Daily productivity score** shown in popup and dashboard
- **Daily time goal** — set a target; popup shows % achieved
- **Goal type**: count toward total browser time or productive time only
- **Day streak** — consecutive days meeting your goal, with configurable grace period

### Limits & Blocking
- **Daily time limits** per domain — badge/notification alert when approaching or exceeded
- **Warning threshold** — configurable % of limit to pre-warn at (e.g. 80%)
- **Hard block** option — redirects to a block page when the limit is exceeded
- **Block override** — temporary 5-minute unblock from the block page (alarm-based, MV3-safe)
- **Weekly limits** per domain with separate Mon–Sun tracking
- **Scheduled blocking** — block sites on specific days and time ranges (e.g. Twitter: Mon–Fri 09:00–17:00)

### Focus Sessions
- Pomodoro-style timer with presets (15 / 25 / 50 / 90 min)
- Session countdown persists across popup open/close via background message
- Completed vs manually-stopped sessions tracked in **Focus History** (up to 100 entries)
- Entirely alarm-based — survives MV3 service worker restarts

### Other
- **Ignored sites** — permanently excluded from all tracking
- **Domain notes** — attach a personal note to any domain; visible in Overview and Sites table
- **Auto-archive** — configurable retention to keep storage lean
- **Cloud sync** toggle — uses `chrome.storage.sync` (off by default)
- **Keyboard shortcuts**: `Alt+T` opens popup, `Alt+Shift+T` opens dashboard

---

## Installation

### From source (developer mode)

1. Clone or download this repository:
   ```bash
   git clone https://github.com/iredox10/browser-time-tracker.git
   ```

2. Open Chrome and navigate to `chrome://extensions`

3. Enable **Developer mode** (toggle in the top-right corner)

4. Click **Load unpacked** and select the `time-tracker/` folder

5. The extension icon will appear in your toolbar. Pin it for easy access.

> No build step required — this is plain HTML, CSS, and vanilla JavaScript.

> **Minimum Chrome version:** 88 (Manifest V3)

### From the Chrome Web Store

> Link will be added here once published.

---

## File Structure

```
time-tracker/
├── manifest.json       # MV3 manifest — permissions, keyboard shortcuts, CSP
├── background.js       # Service worker — all tracking logic, alarms, blocking
├── content.js          # Minimal content script stub (injected into every page)
├── block.html          # Block page shown when a hard-blocked site limit is exceeded
├── popup.html          # Extension popup markup
├── popup.js            # Popup logic — data display, pause, theme, quick-actions
├── popup.css           # Popup styles with CSS variables + light/dark theme
├── dashboard.html      # Full dashboard page markup (sidebar nav + all view sections)
├── dashboard.js        # Dashboard logic — all views, charts, export/import, search
├── dashboard.css       # Dashboard styles
├── options.html        # Settings page markup
├── options.js          # Settings page logic — save/load all preferences
└── icons/
    ├── icon16.png
    ├── icon48.png
    └── icon128.png
```

---

## Data Schema

All data is stored in `chrome.storage.local`. Each day is stored under its ISO date string as a top-level key.

### Daily data object (e.g. key `"2025-03-01"`)

```js
{
  "_browser_total": 3600,           // total active seconds that day
  "_timeline": {                    // hourly breakdown
    "14": { "youtube.com": 300 }
  },
  "youtube.com": 1800,              // seconds on domain
  "url|https://youtube.com/watch?v=xyz": 900,   // seconds on full URL
  "title|https://youtube.com/watch?v=xyz": "Video Title Here",
  "visits|youtube.com": 4,          // domain visit count
  "urlvisits|https://youtube.com/watch?v=xyz": 2
}
```

### Settings object (key `"settings"`)

```js
{
  limits: {},                   // domain -> daily limit in seconds
  weeklyLimits: {},             // domain -> weekly limit in seconds
  limitAlerts: true,
  warnThreshold: 80,            // warn at this % of limit (0 = disabled)
  blockOnLimit: {},             // domain -> true to hard-block
  scheduledBlocks: [],          // [{ domain, days:[0-6], start:"09:00", end:"17:00" }]
  productivity: {},             // domain -> "productive"|"neutral"|"distracting"
  dailyGoalSeconds: 0,
  goalType: "total",            // "total" | "productive"
  ignoredSites: [],
  cloudSync: false,
  focusSession: null,           // { endTime, durationMins } when active
  idleDetection: true,
  idleThresholdMinutes: 5,
  quietHoursStart: null,        // "HH:MM" 24h string, e.g. "22:00"
  quietHoursEnd: null,          // "HH:MM" 24h string, e.g. "08:00"
  domainNotes: {},              // domain -> note string
  streakGraceDays: 1,           // missed days tolerated before streak resets
  trackingPaused: false
}
```

### Other storage keys

| Key | Value |
|---|---|
| `"meta"` | `{ streak, lastActiveDate, lastGoalDate, notifiedDomains, notifiedWeekly }` |
| `"focusHistory"` | Array of `{ startTime, endTime, durationMins, completed }` — max 100 entries |

---

## Permissions

| Permission | Why it's needed |
|---|---|
| `tabs` | Read the active tab's URL and title |
| `storage` | Persist all tracking data and settings locally |
| `alarms` | Flush data every 30s (keeps service worker alive); power focus timers and block overrides |
| `notifications` | Alert when daily or weekly limits are reached or nearly reached |
| `idle` | Detect when the user is away from the keyboard |
| `declarativeNetRequest` | Redirect hard-blocked domains to the block page |
| `host_permissions: <all_urls>` | Track time on any website |

---

## Privacy

- **All data is stored locally** in `chrome.storage.local` on your own machine.
- **Nothing is ever sent to any external server.** There is no backend, no analytics, no telemetry.
- Optional cloud sync uses Chrome's built-in `chrome.storage.sync` — your data goes to your own Google account's Chrome sync infrastructure only, and is **off by default**.
- The only outbound request the extension makes is loading favicon images from `https://www.google.com/s2/favicons?domain=<domain>` for display purposes. Only the domain name is included — no personal data or tracking data.
- To remove even favicon requests, replace the `faviconUrl()` helper in `popup.js` and `dashboard.js` with a local fallback icon.

---

## Development Notes

These are implementation details relevant if you want to modify or extend the extension:

- **MV3 service workers** re-execute all top-level code on every wake. Alarms are created via an `ensureAlarms()` guard to prevent duplicates.
- `setTimeout`/`setInterval` are unreliable in MV3 service workers and are not used in `background.js`. All timers go through `chrome.alarms`.
- The block page override (5-minute unblock) works by sending an `OVERRIDE_BLOCK` message to the background, which sets a `chrome.alarm` — this survives service worker restarts, unlike a plain `setTimeout`.
- `commitElapsed()` advances `sessionStart` even when the current site is in `ignoredSites`, so that no time gap opens on the next non-ignored visit.
- The 30-second flush alarm doubles as a keep-alive ping to prevent the service worker from being terminated mid-session.

---

## Contributing

Pull requests are welcome. For major changes, please open an issue first to discuss what you'd like to change.

1. Fork the repository
2. Create a feature branch: `git checkout -b feature/my-feature`
3. Commit your changes: `git commit -m 'add my feature'`
4. Push to the branch: `git push origin feature/my-feature`
5. Open a pull request

### Coding conventions
- Vanilla JS only — no build step, no bundler, no framework dependencies
- All storage reads/writes go through the helpers in `background.js` (`getDay`, `saveDay`, `getSettings`)
- New daily data key prefixes must be added to the filter list in `parseDayData()` in both `dashboard.js` and `popup.js` to avoid them appearing as domain entries

---

## License

MIT — see [LICENSE](LICENSE) for details.
