import {
  getSettings, setSettings, getAllSeen, getAllLabels, getAllArchived,
  getCustomOrder, setCustomOrder,
  getFavorites, addFavorite, updateFavoriteUrl, renameFavorite, clearFavoriteLabel,
  deleteFavorite, setFavoriteArchived, reorderFavorites, normalizeFavoriteUrl,
  getDebugLog, appendDebugLog, clearDebugLog
} from "./storage.js";

// ===== Static DOM refs =====
const dynProjectsEl       = document.getElementById("dynamic-projects");
const dynArchiveEl        = document.getElementById("dynamic-archive");
const dynSystemEl         = document.getElementById("dynamic-system");
const dynSettingsEl       = document.getElementById("dynamic-settings");
const dynFavoritesEl      = document.getElementById("dynamic-favorites");
const dynFavArchiveEl     = document.getElementById("dynamic-fav-archive");
const addFavoriteEl       = document.getElementById("add-favorite-row");
const favArchiveToggleEl  = document.getElementById("fav-archive-toggle");
const favSpacerEl         = document.getElementById("fav-spacer");
const emptyEl             = document.getElementById("empty");
const statusTextEl        = document.getElementById("status-text");
const barFillEl           = document.getElementById("bar-fill");
const termTitleEl         = document.getElementById("term-title-text");
const scanRow             = document.getElementById("scan-row");
const scanSpinEl          = document.getElementById("scan-spin");
const scanNameEl          = document.getElementById("scan-name");
const archiveToggleEl     = document.getElementById("archive-toggle");
const sysToggleEl         = document.getElementById("sys-toggle");
const settingsToggleEl    = document.getElementById("settings-toggle");
const fullscanRowEl       = document.getElementById("fullscan-row");
const decorationsRowEl    = document.getElementById("decorations-row");
const tableHeaderRowEl    = document.getElementById("tableheader-row");
const debugToggleEl       = document.getElementById("debug-toggle");
const debugBodyEl         = document.getElementById("debug-body");
const debugOutEl          = document.getElementById("debug-out");
const debugCopyEl         = document.getElementById("debug-copy");
const debugClearEl        = document.getElementById("debug-clear");

// ===== State =====
const hits = new Map();       // port -> hit
let seenMap = {};             // fpHash -> seen entry (offline cache)
let labelsMap = {};           // fpHash -> label entry (for offline rows)
let archivedMap = {};         // fpHash -> { archivedAt } (user-hidden servers)
const firstSeenLocal = new Map(); // fpHash -> firstSeen ts (stable ordering)
let currentTier = 1;
let sysOpen = false;
let archiveOpen = false;
let settingsOpen = false;
let port; // chrome.runtime port
let selectedKey = null;       // identity of currently selected row (port + offline flag)
let customOrder = [];         // user-defined ordering of main projects (array of fpHash)
let favoritesArr = [];        // array of { id, url, label?, archived? }
let favArchiveOpen = false;
let reorderMode = false;      // true when the user is reordering rows with R
let reorderScope = "projects"; // "projects" | "favorites" | "fav-archive", set on reorder entry
let reorderSnapshot = null;   // { persistedOrder: string[] } or { favorites: [...] } captured at mode entry
let helpRowEl = null;         // captured at boot, used to swap the help hint
let helpDefaultHTML = "";     // captured at boot: original help row content
let debugLogOpen = false;     // expand state of the debug log panel (persisted)

// ===== Debug log =====
// Captures everything observable from the newtab: page console.*, unhandled JS
// errors, every Port message from the service worker, and bg-log lines the
// background forwards. In-memory ring buffer is the source of truth; it's
// hydrated from chrome.storage.local on boot and flushed back debounced.
const DEBUG_MAX = 800;
const debugBuf = [];          // [{ t, level, src, msg }]
let debugFlushTimer = null;
let debugPersistedLen = 0;    // entries already written to storage (delta flush)

function fmtTime(t) {
  const d = new Date(t);
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

function fmtArg(a) {
  if (typeof a === "string") return a;
  if (a instanceof Error) return a.stack || `${a.name}: ${a.message}`;
  try { return JSON.stringify(a); } catch { return String(a); }
}

function debugEntryEl(entry) {
  const line = document.createElement("span");
  line.className = `debug-entry lvl-${entry.level}`;
  const time = document.createElement("span");
  time.className = "debug-time";
  time.textContent = fmtTime(entry.t);
  const tag = document.createElement("span");
  tag.className = "debug-tag";
  tag.textContent = ` [${entry.src}/${entry.level}] `;
  line.append(time, tag, document.createTextNode(entry.msg + "\n"));
  return line;
}

function scheduleDebugFlush() {
  if (debugFlushTimer) return;
  debugFlushTimer = setTimeout(async () => {
    debugFlushTimer = null;
    const delta = debugBuf.slice(debugPersistedLen);
    if (!delta.length) return;
    debugPersistedLen = debugBuf.length;
    try { await appendDebugLog(delta); } catch {}
  }, 500);
}

function recordLog(level, src, ...args) {
  const entry = { t: Date.now(), level, src, msg: args.map(fmtArg).join(" ") };
  debugBuf.push(entry);
  if (debugBuf.length > DEBUG_MAX) {
    debugBuf.splice(0, debugBuf.length - DEBUG_MAX);
    debugPersistedLen = Math.max(0, debugPersistedLen - 1);
  }
  if (debugOutEl) {
    const atBottom = debugOutEl.scrollTop + debugOutEl.clientHeight >= debugOutEl.scrollHeight - 4;
    debugOutEl.appendChild(debugEntryEl(entry));
    while (debugOutEl.childElementCount > DEBUG_MAX) debugOutEl.removeChild(debugOutEl.firstChild);
    if (atBottom) debugOutEl.scrollTop = debugOutEl.scrollHeight;
  }
  updateDebugLabel();
  scheduleDebugFlush();
}

function updateDebugLabel() {
  if (!debugToggleEl) return;
  const label = debugToggleEl.querySelector(".toggle-label");
  if (label && !debugLogOpen) label.textContent = `debug log (${debugBuf.length})`;
}

function renderDebugLog() {
  if (!debugOutEl) return;
  debugOutEl.textContent = "";
  const frag = document.createDocumentFragment();
  for (const entry of debugBuf) frag.appendChild(debugEntryEl(entry));
  debugOutEl.appendChild(frag);
  debugOutEl.scrollTop = debugOutEl.scrollHeight;
}

function setDebugOpen(open) {
  debugLogOpen = open;
  debugBodyEl.hidden = !open;
  const glyph = debugToggleEl.querySelector(".toggle-glyph");
  const label = debugToggleEl.querySelector(".toggle-label");
  glyph.textContent = open ? "←" : "▶";
  label.textContent = open ? "close" : `debug log (${debugBuf.length})`;
  if (open) renderDebugLog();
}

// Install console interception + global error capture as early as possible.
const _origConsole = {};
for (const lvl of ["log", "info", "warn", "error"]) {
  _origConsole[lvl] = console[lvl].bind(console);
  console[lvl] = (...args) => {
    _origConsole[lvl](...args);
    try { recordLog(lvl === "log" || lvl === "info" ? "log" : lvl, "page", ...args); } catch {}
  };
}
window.addEventListener("error", (e) => {
  recordLog("error", "page", e.message, e.filename ? `(${e.filename}:${e.lineno}:${e.colno})` : "");
});
window.addEventListener("unhandledrejection", (e) => {
  recordLog("error", "page", "unhandledrejection", fmtArg(e.reason));
});

// Compact summary of a Port message so payloads (hits, favicons) don't bloat the log.
function summarizePortMsg(msg) {
  switch (msg.type) {
    case "hit": return `port=${msg.hit?.port} tier=${msg.tier} cat=${msg.hit?.category} fw=${msg.hit?.framework || "-"}`;
    case "rendered-title": return `port=${msg.port} title=${JSON.stringify(msg.title || "")} fp=${msg.fpHash}`;
    case "favicon": return `port=${msg.port} favicon`;
    case "tier-start": return `tier=${msg.tier} total=${msg.total}`;
    case "tier-done": return `tier=${msg.tier}`;
    case "ports-disappeared": return `ports=${(msg.ports || []).join(",")}`;
    case "label-updated": return `fp=${msg.fpHash} label=${msg.label?.name ?? "null"}`;
    case "archived-updated": return `fp=${msg.fpHash} archived=${msg.archived}`;
    case "scan-error": return msg.message || "";
    case "scan-init": return `bootId=${msg.bootId}`;
    default: return "";
  }
}

function wireDebugPanel() {
  debugToggleEl.addEventListener("click", (e) => {
    e.preventDefault();
    setDebugOpen(!debugLogOpen);
    setSettings({ debugLogOpen }).catch(() => {});
  });
  debugCopyEl.addEventListener("click", async () => {
    const text = debugBuf.map((e) => `${fmtTime(e.t)} [${e.src}/${e.level}] ${e.msg}`).join("\n");
    try {
      await navigator.clipboard.writeText(text);
      debugCopyEl.textContent = "copied";
      setTimeout(() => { debugCopyEl.textContent = "copy all"; }, 1200);
    } catch {
      debugCopyEl.textContent = "copy failed";
      setTimeout(() => { debugCopyEl.textContent = "copy all"; }, 1200);
    }
  });
  debugClearEl.addEventListener("click", async () => {
    debugBuf.length = 0;
    debugPersistedLen = 0;
    if (debugOutEl) debugOutEl.textContent = "";
    updateDebugLabel();
    try { await clearDebugLog(); } catch {}
  });
}

// ===== Column widths (monospace padding) =====
const NAME_W = 50;
const FW_W = 11;
const OFFLINE_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;

// ===== Framework key mapping (for data-fw attribute / colors) =====
// Stable firstSeen lookup, cached locally so a project's position never changes
// once we've seen it, regardless of seenMap refresh timing.
function getFirstSeen(fpHash) {
  if (!fpHash) return Date.now();
  if (firstSeenLocal.has(fpHash)) return firstSeenLocal.get(fpHash);
  const ts = seenMap[fpHash]?.firstSeen || Date.now();
  firstSeenLocal.set(fpHash, ts);
  return ts;
}

function frameworkKey(fw) {
  if (!fw) return "unknown";
  if (fw === "next" || fw === "next.js") return "next";
  if (fw === "vite") return "vite";
  if (fw === "sveltekit" || fw === "svelte") return "svelte";
  if (fw === "astro") return "astro";
  if (fw === "flask") return "flask";
  if (fw === "storybook") return "story";
  return "unknown";
}

// ===== HTML escape =====
function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

// ===== Monospace right-pad with ellipsis truncation =====
function pad(s, w) {
  const str = String(s ?? "");
  if (str.length >= w) return str.slice(0, w - 1) + "…";
  return str + " ".repeat(w - str.length);
}

// ===== Display name fallback chain =====
function displayName(hit) {
  if (hit.label?.name) return hit.label.name;
  if (hit.title) return hit.title;
  if (hit.systemLabel) return hit.systemLabel;
  if (hit.serverHeader) return hit.serverHeader;
  return `Untitled (:${hit.port})`;
}

// ===== Row builders =====
function buildRow({ classes, dataFw, port: portNum, statusGlyph, name, framework, portText, key, href }) {
  const a = document.createElement("a");
  a.className = ["row", ...(classes || [])].join(" ");
  a.dataset.fw = dataFw || "unknown";
  if (portNum != null) a.dataset.port = portNum;
  if (key) a.dataset.key = key;
  a.href = href || "#";
  a.innerHTML =
    `<span class="cursor">▸ </span>` +
    `<span class="c-status">${statusGlyph}</span>` +
    `<span class="c-name">${esc(pad(name, NAME_W))}</span>  ` +
    `<span class="c-fw">${esc(pad(framework, FW_W))}</span>  ` +
    `<span class="c-port">${esc(portText)}</span>`;
  return a;
}

function renderActiveRow(hit) {
  const name = displayName(hit);
  return buildRow({
    classes: hit.label?.name ? ["known"] : [],
    dataFw: frameworkKey(hit.framework),
    port: hit.port,
    statusGlyph: "● ",
    name,
    framework: hit.framework || "",
    portText: String(hit.port),
    key: `p:${hit.port}`,
    href: `http://localhost:${hit.port}`
  });
}

function renderOfflineRow(entry) {
  const label = labelsMap[entry.fpHash] || null;
  const name = label?.name || entry.title || `Untitled (:${entry.lastPort})`;
  return buildRow({
    classes: ["offline"],
    dataFw: frameworkKey(entry.framework),
    port: entry.lastPort,
    statusGlyph: "○ ",
    name,
    framework: entry.framework || "",
    portText: "",
    key: `o:${entry.fpHash}`,
    href: `http://localhost:${entry.lastPort}`
  });
}

function renderSystemRow(hit) {
  const name = displayName(hit);
  return buildRow({
    classes: ["system", "sys-row"],
    dataFw: "unknown",
    port: hit.port,
    statusGlyph: "· ",
    name,
    framework: hit.framework || "",
    portText: String(hit.port),
    key: `s:${hit.port}`,
    href: `http://localhost:${hit.port}`
  });
}

function renderFavoriteRow(fav) {
  const classes = ["favorite"];
  if (fav.archived) classes.push("fav-archived");
  return buildRow({
    classes,
    dataFw: "unknown",
    statusGlyph: "★ ",
    name: fav.label || fav.url,
    framework: "",
    portText: "",
    key: `f:${fav.id}`,
    href: fav.url
  });
}

// ===== Main render =====
function render() {
  const arr = Array.from(hits.values());
  const activeHits = arr.filter((h) => h.category !== "system");
  const systemHits = arr.filter((h) => h.category === "system").sort((a, b) => a.port - b.port);

  const now = Date.now();
  const activeFpHashes = new Set();
  for (const h of arr) {
    if (h.fpHash) activeFpHashes.add(h.fpHash);
    if (h.altFpHash) activeFpHashes.add(h.altFpHash);
  }

  // Build alias groups from seenMap (union-find on .aliases) so that two
  // seen entries representing the same server (e.g. pre-login vs post-login
  // titles) collapse into a single offline row at boot, before any hit
  // arrives with its altFpHash.
  const parent = new Map();
  const findRoot = (x) => {
    while (parent.get(x) !== x) {
      const gp = parent.get(parent.get(x));
      parent.set(x, gp);
      x = gp;
    }
    return x;
  };
  const union = (a, b) => {
    const ra = findRoot(a), rb = findRoot(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  for (const k of Object.keys(seenMap)) parent.set(k, k);
  for (const [k, e] of Object.entries(seenMap)) {
    for (const alias of (e?.aliases || [])) {
      if (parent.has(alias)) union(k, alias);
    }
  }
  // Heuristic merge: entries within the offline window that share the same
  // lastPort are very likely the same server with a changing title (e.g.
  // pre/post login). Catches legacy entries persisted before `aliases`
  // tracking was added.
  const portToFps = new Map();
  for (const [k, e] of Object.entries(seenMap)) {
    if (!e || (e.lastSeen || 0) < now - OFFLINE_LOOKBACK_MS) continue;
    if (e.lastPort == null) continue;
    if (!portToFps.has(e.lastPort)) portToFps.set(e.lastPort, []);
    portToFps.get(e.lastPort).push(k);
  }
  for (const fps of portToFps.values()) {
    for (let i = 1; i < fps.length; i++) union(fps[0], fps[i]);
  }
  // Group entries by root
  const groups = new Map(); // root -> { members, firstSeen, lastSeen, hashSet }
  for (const [k, e] of Object.entries(seenMap)) {
    if (!e) continue;
    const root = findRoot(k);
    if (!groups.has(root)) {
      groups.set(root, { members: [], firstSeen: Infinity, lastSeen: 0, hashSet: new Set() });
    }
    const g = groups.get(root);
    g.members.push({ fpHash: k, entry: e });
    g.hashSet.add(k);
    if (e.firstSeen && e.firstSeen < g.firstSeen) g.firstSeen = e.firstSeen;
    if (e.lastSeen  && e.lastSeen  > g.lastSeen)  g.lastSeen  = e.lastSeen;
  }
  // Cache group firstSeen back into firstSeenLocal so getFirstSeen() returns
  // the group's value even for hashes hit before seen refresh.
  for (const g of groups.values()) {
    if (!isFinite(g.firstSeen)) continue;
    for (const m of g.members) firstSeenLocal.set(m.fpHash, g.firstSeen);
  }

  // Helper: find group root for a hit's fpHash or altFpHash
  function groupFirstSeenForHit(h) {
    const cand = [h.fpHash, h.altFpHash].filter(Boolean);
    for (const c of cand) {
      if (parent.has(c)) {
        const g = groups.get(findRoot(c));
        if (g && isFinite(g.firstSeen)) return g.firstSeen;
      }
    }
    return getFirstSeen(h.fpHash);
  }

  const projectEntries = [];
  for (const h of activeHits) {
    projectEntries.push({
      kind: "active",
      hit: h,
      firstSeen: groupFirstSeenForHit(h)
    });
  }
  for (const [root, g] of groups) {
    if (g.lastSeen < now - OFFLINE_LOOKBACK_MS) continue;
    // Skip the whole group if any member is currently active.
    const covered = g.members.some((m) => activeFpHashes.has(m.fpHash));
    if (covered) continue;
    // Representative = the member with the most recent lastSeen.
    const rep = g.members.reduce((a, b) =>
      (b.entry.lastSeen || 0) > (a.entry.lastSeen || 0) ? b : a
    );
    projectEntries.push({
      kind: "offline",
      entry: { ...rep.entry, fpHash: rep.fpHash },
      firstSeen: g.firstSeen
    });
  }
  // Split into main vs archived. Archive lookup checks the entry's primary
  // fpHash, altFpHash and the seen-alias closure so a hash archived under any
  // sibling identity still hides every member of the group.
  function entryIsArchived(p) {
    const candidates = [];
    if (p.kind === "active") {
      candidates.push(p.hit.fpHash);
      if (p.hit.altFpHash) candidates.push(p.hit.altFpHash);
    } else {
      candidates.push(p.entry.fpHash);
    }
    for (const c of candidates) {
      if (!c) continue;
      if (archivedMap[c]) return true;
      for (const a of (seenMap[c]?.aliases || [])) {
        if (archivedMap[a]) return true;
      }
      if (parent.has(c)) {
        const g = groups.get(findRoot(c));
        if (g) {
          for (const m of g.members) {
            if (archivedMap[m.fpHash]) return true;
          }
        }
      }
    }
    return false;
  }
  const mainEntries = [];
  const archivedEntries = [];
  for (const p of projectEntries) {
    if (entryIsArchived(p)) archivedEntries.push(p);
    else mainEntries.push(p);
  }

  // Collect every fpHash candidate for an entry (primary + altFpHash + seen
  // aliases + alias-group siblings). Used to match against the custom order
  // map so an entry that was reordered under one identity still resolves
  // after a pre/post-hydration title swap.
  function entryFpCandidates(p) {
    const out = [];
    const push = (x) => { if (x && !out.includes(x)) out.push(x); };
    if (p.kind === "active") {
      push(p.hit.fpHash);
      push(p.hit.altFpHash);
    } else {
      push(p.entry.fpHash);
    }
    for (const c of [...out]) {
      for (const a of (seenMap[c]?.aliases || [])) push(a);
      if (parent.has(c)) {
        const g = groups.get(findRoot(c));
        if (g) for (const m of g.members) push(m.fpHash);
      }
    }
    return out;
  }

  if (customOrder.length > 0) {
    const orderIdx = new Map();
    customOrder.forEach((h, i) => orderIdx.set(h, i));
    const ordered = [];
    const unordered = [];
    for (const p of mainEntries) {
      let best = -1;
      for (const c of entryFpCandidates(p)) {
        if (orderIdx.has(c)) {
          const i = orderIdx.get(c);
          if (best === -1 || i < best) best = i;
        }
      }
      if (best >= 0) ordered.push({ p, idx: best });
      else unordered.push(p);
    }
    ordered.sort((a, b) => a.idx - b.idx);
    unordered.sort((a, b) => (b.firstSeen || 0) - (a.firstSeen || 0));
    mainEntries.length = 0;
    for (const o of ordered) mainEntries.push(o.p);
    for (const u of unordered) mainEntries.push(u);
  } else {
    mainEntries.sort((a, b) => (b.firstSeen || 0) - (a.firstSeen || 0));
  }
  archivedEntries.sort((a, b) => (b.firstSeen || 0) - (a.firstSeen || 0));

  // Active projects always sit above offline ones; the custom order and the
  // firstSeen fallback still decide the order inside each group.
  for (const list of [mainEntries, archivedEntries]) {
    const active = list.filter((p) => p.kind === "active");
    const offline = list.filter((p) => p.kind !== "active");
    list.splice(0, list.length, ...active, ...offline);
  }

  // Hide empty-state hint also when favorites exist
  const mainFavs = favoritesArr.filter((f) => !f.archived);
  const arcFavs  = favoritesArr.filter((f) =>  f.archived);
  emptyEl.hidden = !(
    mainEntries.length === 0 &&
    archivedEntries.length === 0 &&
    systemHits.length === 0 &&
    mainFavs.length === 0 &&
    arcFavs.length === 0
  );

  // Preserve selection by key
  const prevKey = selectedKey;

  // Rebuild favorites rows
  dynFavoritesEl.innerHTML = "";
  for (const f of mainFavs) dynFavoritesEl.appendChild(renderFavoriteRow(f));

  dynFavArchiveEl.innerHTML = "";
  for (const f of arcFavs) {
    const row = renderFavoriteRow(f);
    if (!favArchiveOpen) row.hidden = true;
    dynFavArchiveEl.appendChild(row);
  }

  // "Add Favorite" visible only when no active favorites
  addFavoriteEl.hidden = mainFavs.length > 0;

  // Archived favorites toggle visibility + label
  if (arcFavs.length === 0) {
    favArchiveToggleEl.hidden = true;
    favArchiveOpen = false;
  } else {
    favArchiveToggleEl.hidden = false;
    favArchiveToggleEl.querySelector(".toggle-label").textContent =
      favArchiveOpen ? "close" : `archived favorites (${arcFavs.length})`;
    favArchiveToggleEl.querySelector(".toggle-glyph").textContent =
      favArchiveOpen ? "←" : "▶";
  }

  // Rebuild project rows (active first, then offline)
  dynProjectsEl.innerHTML = "";
  for (const p of mainEntries) {
    if (p.kind === "active") dynProjectsEl.appendChild(renderActiveRow(p.hit));
    else                     dynProjectsEl.appendChild(renderOfflineRow(p.entry));
  }

  // Rebuild archived rows
  dynArchiveEl.innerHTML = "";
  for (const p of archivedEntries) {
    const row = p.kind === "active"
      ? renderActiveRow(p.hit)
      : renderOfflineRow(p.entry);
    row.classList.add("arc-row");
    if (!archiveOpen) row.hidden = true;
    dynArchiveEl.appendChild(row);
  }

  // Rebuild system rows
  dynSystemEl.innerHTML = "";
  for (const h of systemHits) {
    const row = renderSystemRow(h);
    if (!sysOpen) row.hidden = true;
    dynSystemEl.appendChild(row);
  }

  // Update archive-toggle visibility and label
  if (archivedEntries.length === 0) {
    archiveToggleEl.hidden = true;
    archiveOpen = false;
  } else {
    archiveToggleEl.hidden = false;
    const arcLabel = archiveToggleEl.querySelector(".toggle-label");
    const arcGlyph = archiveToggleEl.querySelector(".toggle-glyph");
    arcLabel.textContent = archiveOpen ? "close" : `archive (${archivedEntries.length})`;
    arcGlyph.textContent = archiveOpen ? "←" : "▶";
  }

  // Update sys-toggle label count
  const sysLabelEl = sysToggleEl.querySelector(".toggle-label");
  sysLabelEl.textContent = sysOpen
    ? "close"
    : `system / empty ports (${systemHits.length})`;
  sysToggleEl.querySelector(".toggle-glyph").textContent = sysOpen ? "←" : "▶";

  // Update title bar text: only counts main (non-archived) projects
  const activeMain = mainEntries.filter((p) => p.kind === "active").length;
  const offMain    = mainEntries.filter((p) => p.kind === "offline").length;
  termTitleEl.textContent =
    `localhost · ${activeMain} active` +
    (offMain > 0 ? ` · ${offMain} offline` : "");

  // Wire hover for newly-created rows
  attachRowHovers();

  // Restore selection
  restoreSelection(prevKey);
}

// ===== Selection / nav =====
function navRows() {
  return Array.from(document.querySelectorAll(
    ".row:not(.row-header):not(.row-divider):not(.row-scanning):not(.row-spacer):not(.row-help):not(.row-group)"
  )).filter((r) => r.offsetParent !== null);
}
let selectedIdx = 0;
function setSelected(idx) {
  const rows = navRows();
  if (rows.length === 0) return;
  selectedIdx = (idx + rows.length) % rows.length;
  rows.forEach((r, i) => r.classList.toggle("is-selected", i === selectedIdx));
  selectedKey = rows[selectedIdx].dataset.key || null;
  rows[selectedIdx].scrollIntoView({ block: "nearest" });
  updateHelpHint();
}
function restoreSelection(prevKey) {
  const rows = navRows();
  if (rows.length === 0) return;
  let idx = 0;
  if (prevKey) {
    const found = rows.findIndex((r) => r.dataset.key === prevKey);
    if (found >= 0) idx = found;
  }
  setSelected(idx);
}
function attachRowHovers() {
  document.querySelectorAll(
    ".row:not(.row-header):not(.row-divider):not(.row-scanning):not(.row-spacer):not(.row-help):not(.row-group)"
  ).forEach((row) => {
    if (row.dataset.hoverBound) return;
    row.dataset.hoverBound = "1";
    row.addEventListener("mouseenter", () => {
      const idx = navRows().indexOf(row);
      if (idx >= 0) setSelected(idx);
    });
    if (row.tagName === "A") {
      row.addEventListener("click", (e) => {
        // Special rows handle their own behavior elsewhere
        if (row.id === "settings-row" || row.id === "sys-toggle") {
          e.preventDefault();
        }
      });
    }
  });
}

// ===== System toggle =====
function setSysOpen(open) {
  sysOpen = open;
  dynSystemEl.querySelectorAll(".sys-row").forEach((r) => { r.hidden = !open; });
  const glyph = sysToggleEl.querySelector(".toggle-glyph");
  const label = sysToggleEl.querySelector(".toggle-label");
  glyph.textContent = open ? "←" : "▶";
  const sysCount = dynSystemEl.querySelectorAll(".sys-row").length;
  label.textContent = open ? "close" : `system / empty ports (${sysCount})`;
  setSelected(navRows().indexOf(sysToggleEl));
}
sysToggleEl.addEventListener("click", (e) => {
  e.preventDefault();
  setSysOpen(!sysOpen);
});

// ===== Archive toggle =====
function setArchiveOpen(open) {
  archiveOpen = open;
  dynArchiveEl.querySelectorAll(".arc-row").forEach((r) => { r.hidden = !open; });
  const glyph = archiveToggleEl.querySelector(".toggle-glyph");
  const label = archiveToggleEl.querySelector(".toggle-label");
  const arcCount = dynArchiveEl.querySelectorAll(".arc-row").length;
  glyph.textContent = open ? "←" : "▶";
  label.textContent = open ? "close" : `archive (${arcCount})`;
  setSelected(navRows().indexOf(archiveToggleEl));
}
archiveToggleEl.addEventListener("click", (e) => {
  e.preventDefault();
  setArchiveOpen(!archiveOpen);
});

// ===== Favorites: archive toggle =====
function setFavArchiveOpen(open) {
  favArchiveOpen = open;
  dynFavArchiveEl.querySelectorAll(".favorite").forEach((r) => { r.hidden = !open; });
  const glyph = favArchiveToggleEl.querySelector(".toggle-glyph");
  const label = favArchiveToggleEl.querySelector(".toggle-label");
  const count = dynFavArchiveEl.querySelectorAll(".favorite").length;
  glyph.textContent = open ? "←" : "▶";
  label.textContent = open ? "close" : `archived favorites (${count})`;
  setSelected(navRows().indexOf(favArchiveToggleEl));
}
favArchiveToggleEl.addEventListener("click", (e) => {
  e.preventDefault();
  setFavArchiveOpen(!favArchiveOpen);
});

// ===== Favorites: Add Favorite click =====
addFavoriteEl.addEventListener("click", (e) => {
  e.preventDefault();
  startAddFavoriteInline();
});

// ===== Settings toggle =====
function setSettingsOpen(open) {
  settingsOpen = open;
  dynSettingsEl.querySelectorAll(".set-row").forEach((r) => { r.hidden = !open; });
  const glyph = settingsToggleEl.querySelector(".toggle-glyph");
  const label = settingsToggleEl.querySelector(".toggle-label");
  glyph.textContent = open ? "←" : "▶";
  label.textContent = open ? "close" : "settings";
  setSelected(navRows().indexOf(settingsToggleEl));
}
settingsToggleEl.addEventListener("click", (e) => {
  e.preventDefault();
  setSettingsOpen(!settingsOpen);
});

// Render guard: while in reorder mode, background events mutate state but
// the DOM stays put. The mode's commit/cancel triggers a final render().
// The inline editors (label, favorite URL or name) live inside the rows that
// render() rebuilds. A background update while one is open (a server starting
// or stopping, a late page title) would remove the input, commit half a word on
// blur and send the next keystrokes to the list shortcuts. So updates wait
// until the edit is over, then render once.
let labelEditInProgress = false;
let renderDeferred = false;

function inlineEditOpen() {
  return labelEditInProgress || favEditInProgress;
}

function maybeRender() {
  if (reorderMode) return;
  if (inlineEditOpen()) {
    renderDeferred = true;
    return;
  }
  render();
}

// Called by each inline editor once it has committed or cancelled.
function afterInlineEdit() {
  setTimeout(() => {
    if (!renderDeferred || inlineEditOpen() || reorderMode) return;
    renderDeferred = false;
    render();
  }, 0);
}

// ===== Reorder mode =====
function reorderContainerForKey(key) {
  if (key?.startsWith("f:")) {
    const fav = favoritesArr.find((f) => f.id === key.slice(2));
    return fav?.archived ? dynFavArchiveEl : dynFavoritesEl;
  }
  return dynProjectsEl;
}

function reorderScopeForKey(key) {
  if (key?.startsWith("f:")) {
    const fav = favoritesArr.find((f) => f.id === key.slice(2));
    return fav?.archived ? "fav-archive" : "favorites";
  }
  return "projects";
}

function mainRowsInDom() {
  const container = reorderMode
    ? containerForReorderScope(reorderScope)
    : reorderContainerForKey(selectedKey);
  return Array.from(container.children).filter((r) =>
    r.classList?.contains("row") && !r.hidden
  );
}

function containerForReorderScope(scope) {
  if (scope === "favorites") return dynFavoritesEl;
  if (scope === "fav-archive") return dynFavArchiveEl;
  return dynProjectsEl;
}

function enterReorderMode() {
  if (reorderMode) return;
  reorderScope = reorderScopeForKey(selectedKey);
  const rows = mainRowsInDom();
  if (rows.length === 0) return;
  const onMain = selectedKey && rows.some((r) => r.dataset.key === selectedKey);
  if (!onMain) {
    const navIdx = navRows().indexOf(rows[0]);
    if (navIdx >= 0) setSelected(navIdx);
  }
  if (reorderScope === "projects") {
    reorderSnapshot = { persistedOrder: [...customOrder] };
  } else {
    reorderSnapshot = { favorites: favoritesArr.map((f) => ({ ...f })) };
  }
  reorderMode = true;
  document.body.classList.add("is-reorder");
  updateHelpHint();
}

function moveSelectedRow(delta) {
  const rows = mainRowsInDom();
  const container = containerForReorderScope(reorderScope);
  const cur = rows.findIndex((r) => r.dataset.key === selectedKey);
  if (cur < 0) return;
  const next = cur + delta;
  if (next < 0 || next >= rows.length) return;
  const target = rows[cur];
  const neighbor = rows[next];
  // Projects can't cross the active/offline boundary: render() would put
  // them back in their group anyway.
  if (reorderScope === "projects" &&
      target.classList.contains("offline") !== neighbor.classList.contains("offline")) return;
  if (delta < 0) container.insertBefore(target, neighbor);
  else container.insertBefore(target, neighbor.nextSibling);
  const newIdx = navRows().indexOf(target);
  if (newIdx >= 0) setSelected(newIdx);
}

async function commitReorder() {
  const rows = mainRowsInDom();
  if (reorderScope === "projects") {
    const order = [];
    for (const r of rows) {
      const key = r.dataset.key;
      if (!key) continue;
      let fp = null;
      if (key.startsWith("p:")) {
        const portNum = parseInt(key.slice(2), 10);
        fp = hits.get(portNum)?.fpHash || null;
      } else if (key.startsWith("o:")) {
        fp = key.slice(2);
      }
      // Only "t:" hashes are stable identities: skip anon:PORT and others.
      if (fp && fp.startsWith("t:")) order.push(fp);
    }
    await setCustomOrder(order);
    customOrder = order;
  } else {
    const ids = rows
      .map((r) => r.dataset.key)
      .filter((k) => k?.startsWith("f:"))
      .map((k) => k.slice(2));
    await reorderFavorites(ids, { archived: reorderScope === "fav-archive" });
    favoritesArr = await getFavorites();
  }
  reorderMode = false;
  reorderSnapshot = null;
  document.body.classList.remove("is-reorder");
  updateHelpHint();
  render();
}

function cancelReorder() {
  if (reorderScope === "projects") {
    if (reorderSnapshot) customOrder = reorderSnapshot.persistedOrder;
  } else {
    if (reorderSnapshot?.favorites) favoritesArr = reorderSnapshot.favorites;
  }
  reorderMode = false;
  reorderSnapshot = null;
  document.body.classList.remove("is-reorder");
  updateHelpHint();
  render();
}

function handleReorderKey(e) {
  if (e.key === "ArrowUp" || e.key === "k") {
    e.preventDefault();
    moveSelectedRow(-1);
  } else if (e.key === "ArrowDown" || e.key === "j") {
    e.preventDefault();
    moveSelectedRow(+1);
  } else if (e.key === "Enter") {
    e.preventDefault();
    commitReorder();
  } else if (e.key === "Escape") {
    e.preventDefault();
    cancelReorder();
  } else {
    // Swallow other keys so label/archive/etc don't fire mid-reorder.
    e.preventDefault();
  }
}

function updateHelpHint() {
  if (!helpRowEl) return;
  if (reorderMode) {
    helpRowEl.innerHTML =
      '    <span class="kbd">↑↓</span> move    ' +
      '<span class="kbd">enter</span> save    ' +
      '<span class="kbd">esc</span> cancel';
    return;
  }
  helpRowEl.innerHTML = buildHelpHintForRow(navRows()[selectedIdx]);
}

// Build the legend HTML scoped to the currently-selected row. Shows only
// shortcuts that actually do something on that row. The label/delete pair is
// unified into one slot whose text depends on whether the row currently has
// a label.
function buildHelpHintForRow(row) {
  const kbd = (k, t) => `<span class="kbd">${k}</span> ${t}`;
  const parts = [kbd("↑↓", "navigate")];
  if (!row) return "    " + parts.join("    ");

  const isFavorite     = row.classList.contains("favorite");
  const isFavArchived  = row.classList.contains("fav-archived");
  const isFavActive    = isFavorite && !isFavArchived;
  const isRowCmd       = row.classList.contains("row-cmd");
  const isToggle       = row.classList.contains("row-toggle");
  const isSetRow       = row.classList.contains("set-row");
  const isSysRow       = row.classList.contains("sys-row");
  const isArcRow       = row.classList.contains("arc-row");
  const isAddFav       = row.id === "add-favorite-row";
  const isProject      = !isFavorite && !isRowCmd && !isSysRow && !isArcRow && !isAddFav;

  // Detect label presence for the unified L/del slot
  let hasLabel = false;
  if (isFavorite) {
    const id = row.dataset.key?.slice(2);
    const fav = favoritesArr.find((f) => f.id === id);
    hasLabel = !!fav?.label;
  } else if (isProject || isArcRow) {
    const portNum = parseInt(row.dataset.port, 10);
    const hit = hits.get(portNum) || offlineHitFromRow(row);
    hasLabel = !!hit?.label;
  }

  // enter: applies to anything that has a meaningful click action
  if (isToggle) {
    parts.push(kbd("enter", "toggle"));
  } else if (isSetRow) {
    parts.push(kbd("enter", "toggle"));
  } else if (isAddFav) {
    parts.push(kbd("enter", "add"));
  } else {
    parts.push(kbd("enter", "open"));
  }

  // ⌘+enter: active favorites open in a new tab
  if (isFavActive) parts.push(kbd("⌘+enter", "new tab"));

  // Unified label slot: L when no label, del when a label exists
  if (isFavActive || isProject || isArcRow) {
    parts.push(hasLabel ? kbd("del", "remove label") : kbd("L", "label"));
  }

  // Archive / unarchive
  if (isFavActive)          parts.push(kbd("A", "archive"));
  else if (isFavArchived)   parts.push(kbd("A", "unarchive"));
  else if (isProject)       parts.push(kbd("A", "archive"));
  else if (isArcRow)        parts.push(kbd("A", "unarchive"));

  // Reorder
  if (isFavorite || isProject) parts.push(kbd("R", "reorder"));

  // New favorite: only active favorites support the N shortcut
  if (isFavActive) parts.push(kbd("N", "new fav"));

  // Forget: del cancels the favorite only when it has no label to strip first
  if (isFavorite && !hasLabel) parts.push(kbd("del", "forget"));

  return "    " + parts.join("    ");
}

// ===== Keyboard navigation =====
document.addEventListener("keydown", (e) => {
  if (e.target.closest("input, textarea, [contenteditable='true']")) return;
  // Cmd+Enter on a favorite row → open URL in a new tab.
  if (e.metaKey && e.key === "Enter") {
    const row = navRows()[selectedIdx];
    if (row?.classList.contains("favorite")) {
      e.preventDefault();
      window.open(row.href, "_blank");
      return;
    }
  }
  // Let the browser handle anything else with a modifier (Cmd+R reload, etc.)
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (reorderMode) {
    handleReorderKey(e);
    return;
  }
  if (e.key === "ArrowDown" || e.key === "j") {
    e.preventDefault();
    setSelected(selectedIdx + 1);
  } else if (e.key === "ArrowUp" || e.key === "k") {
    e.preventDefault();
    setSelected(selectedIdx - 1);
  } else if (e.key === "Enter") {
    e.preventDefault();
    const rows = navRows();
    rows[selectedIdx]?.click();
  } else if (e.key === "n" || e.key === "N") {
    const rows = navRows();
    const row = rows[selectedIdx];
    if (row?.classList.contains("favorite") && !row.classList.contains("fav-archived")) {
      e.preventDefault();
      const id = row.dataset.key?.slice(2);
      createFavoriteDraftAfter(id);
    }
  } else if (e.key === "l" || e.key === "L") {
    const rows = navRows();
    const row = rows[selectedIdx];
    if (row?.classList.contains("favorite")) {
      e.preventDefault();
      const id = row.dataset.key?.slice(2);
      const fav = favoritesArr.find((f) => f.id === id);
      if (fav) startFavoriteLabel(row, fav);
    } else if (row && !row.classList.contains("row-cmd") && !row.classList.contains("system")) {
      e.preventDefault();
      const portNum = parseInt(row.dataset.port, 10);
      const hit = hits.get(portNum) || offlineHitFromRow(row);
      if (hit) startLabel(row, hit);
    }
  } else if (e.key === "a" || e.key === "A") {
    const rows = navRows();
    const row = rows[selectedIdx];
    if (row?.classList.contains("favorite")) {
      e.preventDefault();
      toggleFavoriteArchive(row);
    } else if (row && !row.classList.contains("row-cmd") && !row.classList.contains("system")) {
      e.preventDefault();
      toggleArchive(row);
    }
  } else if (e.key === "r" || e.key === "R") {
    e.preventDefault();
    enterReorderMode();
  } else if (e.key === "Delete" || e.key === "Backspace") {
    e.preventDefault();
    const rows = navRows();
    const row = rows[selectedIdx];
    if (row?.classList.contains("favorite")) {
      handleFavoriteDelete(row);
    } else if (row && !row.classList.contains("row-cmd") && !row.classList.contains("system")) {
      const portNum = parseInt(row.dataset.port, 10);
      const hit = hits.get(portNum);
      if (hit?.label) deleteLabel(hit);
    }
  }
});

// Sync customOrder and favorites across multiple newtab tabs without polling.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  let needsRender = false;
  if (changes.customOrder) {
    customOrder = changes.customOrder.newValue || [];
    needsRender = true;
  }
  if (changes.favorites) {
    favoritesArr = changes.favorites.newValue || [];
    needsRender = true;
  }
  if (needsRender) maybeRender();
});

function offlineHitFromRow(row) {
  // For offline rows: reconstruct a hit-like object from seenMap + labelsMap
  const key = row.dataset.key;
  if (!key?.startsWith("o:")) return null;
  const fpHash = key.slice(2);
  const entry = seenMap[fpHash];
  if (!entry) return null;
  const label = labelsMap[fpHash];
  return {
    port: entry.lastPort,
    fpHash,
    framework: entry.framework,
    title: entry.title,
    label: label ? { name: label.name } : null
  };
}

// ===== Label inline =====
function startLabel(row, hit) {
  const nameEl = row.querySelector(".c-name");
  if (!nameEl) return;
  const originalText = nameEl.textContent;
  const input = document.createElement("input");
  input.type = "text";
  input.className = "rename-input";
  input.value = hit.label?.name || hit.title || "";
  nameEl.textContent = "";
  nameEl.appendChild(input);
  input.focus();
  input.select();
  labelEditInProgress = true;
  let done = false;
  const finalize = (action) => { if (done) return; done = true; labelEditInProgress = false; action(); afterInlineEdit(); };
  const commit = () => finalize(() => {
    const name = input.value.trim();
    if (!name || name === (hit.title || "").trim()) {
      if (hit.label) deleteLabel(hit);
      else render();
    } else {
      saveLabel(hit, name);
    }
  });
  const cancel = () => finalize(() => {
    nameEl.textContent = originalText;
  });
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") commit();
    else if (e.key === "Escape") cancel();
  });
  input.addEventListener("blur", commit);
}

function saveLabel(hit, name) {
  const aliases = hit.altFpHash ? [hit.altFpHash] : [];
  port.postMessage({
    type: "set-label",
    fpHash: hit.fpHash,
    name,
    framework: hit.framework,
    port: hit.port,
    aliases
  });
}
function deleteLabel(hit) {
  port.postMessage({
    type: "delete-label",
    fpHash: hit.fpHash,
    altFpHash: hit.altFpHash || null
  });
}

// ===== Favorites: inline editors =====
let favEditInProgress = false;

function makeInlineInput(width = "32ch") {
  const input = document.createElement("input");
  input.type = "text";
  input.className = "rename-input";
  input.style.width = width;
  return input;
}

// Click on "Add Favorite" → swap c-name with input, save on Enter.
function startAddFavoriteInline() {
  if (favEditInProgress) return;
  favEditInProgress = true;
  const nameEl = addFavoriteEl.querySelector(".c-name");
  if (!nameEl) { favEditInProgress = false; return; }
  const original = nameEl.textContent;
  const input = makeInlineInput();
  input.placeholder = "https://example.com";
  nameEl.textContent = "";
  nameEl.appendChild(input);
  input.focus();
  let done = false;
  const finalize = (action) => { if (done) return; done = true; favEditInProgress = false; action(); afterInlineEdit(); };
  const commit = () => finalize(async () => {
    const raw = input.value.trim();
    if (!raw) { nameEl.textContent = original; return; }
    const fav = await addFavorite(raw, null);
    favoritesArr = await getFavorites();
    nameEl.textContent = original;
    render();
    // Select the new row
    const newRow = dynFavoritesEl.querySelector(`[data-key="f:${fav.id}"]`);
    if (newRow) setSelected(navRows().indexOf(newRow));
  });
  const cancel = () => finalize(() => { nameEl.textContent = original; });
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") { e.preventDefault(); commit(); }
    else if (e.key === "Escape") { e.preventDefault(); cancel(); }
  });
  input.addEventListener("blur", commit);
}

// N on a favorite row → insert a draft row right after, prompting for URL.
// Only persists on Enter; Esc removes the draft without saving.
function createFavoriteDraftAfter(afterId) {
  if (favEditInProgress) return;
  favEditInProgress = true;
  const draft = document.createElement("a");
  draft.className = "row favorite is-draft";
  draft.dataset.fw = "unknown";
  draft.href = "#";
  draft.innerHTML =
    `<span class="cursor">▸ </span>` +
    `<span class="c-status">★ </span>` +
    `<span class="c-name"></span>  ` +
    `<span class="c-fw">${esc(pad("", FW_W))}</span>  ` +
    `<span class="c-port"></span>`;
  const nameEl = draft.querySelector(".c-name");
  const input = makeInlineInput();
  input.placeholder = "https://example.com";
  nameEl.appendChild(input);
  // Insert after the row with afterId
  const anchor = afterId ? dynFavoritesEl.querySelector(`[data-key="f:${afterId}"]`) : null;
  if (anchor && anchor.nextSibling) dynFavoritesEl.insertBefore(draft, anchor.nextSibling);
  else dynFavoritesEl.appendChild(draft);
  // Re-attach hovers to the new row
  attachRowHovers();
  setSelected(navRows().indexOf(draft));
  input.focus();
  let done = false;
  const finalize = (action) => { if (done) return; done = true; favEditInProgress = false; action(); afterInlineEdit(); };
  const commit = () => finalize(async () => {
    const raw = input.value.trim();
    draft.remove();
    if (!raw) { render(); return; }
    const fav = await addFavorite(raw, afterId);
    favoritesArr = await getFavorites();
    render();
    const newRow = dynFavoritesEl.querySelector(`[data-key="f:${fav.id}"]`);
    if (newRow) setSelected(navRows().indexOf(newRow));
  });
  const cancel = () => finalize(() => {
    draft.remove();
    render();
  });
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") { e.preventDefault(); commit(); }
    else if (e.key === "Escape") { e.preventDefault(); cancel(); }
  });
  input.addEventListener("blur", commit);
}

function startFavoriteLabel(row, fav) {
  if (favEditInProgress) return;
  favEditInProgress = true;
  const nameEl = row.querySelector(".c-name");
  if (!nameEl) { favEditInProgress = false; return; }
  const original = nameEl.textContent;
  const input = makeInlineInput();
  input.value = fav.label || "";
  input.placeholder = fav.url;
  nameEl.textContent = "";
  nameEl.appendChild(input);
  input.focus();
  input.select();
  let done = false;
  const finalize = (action) => { if (done) return; done = true; favEditInProgress = false; action(); afterInlineEdit(); };
  const commit = () => finalize(async () => {
    const value = input.value.trim();
    if (value) await renameFavorite(fav.id, value);
    else await clearFavoriteLabel(fav.id);
    favoritesArr = await getFavorites();
    render();
  });
  const cancel = () => finalize(() => { nameEl.textContent = original; });
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") { e.preventDefault(); commit(); }
    else if (e.key === "Escape") { e.preventDefault(); cancel(); }
  });
  input.addEventListener("blur", commit);
}

async function toggleFavoriteArchive(row) {
  const key = row.dataset.key;
  if (!key?.startsWith("f:")) return;
  const id = key.slice(2);
  const fav = favoritesArr.find((f) => f.id === id);
  if (!fav) return;
  await setFavoriteArchived(id, !fav.archived);
  favoritesArr = await getFavorites();
  // When archiving the last main fav with archive section closed, open it so
  // the user sees the row didn't vanish.
  if (!fav.archived && !favArchiveOpen) favArchiveOpen = true;
  render();
}

// Two-step Del on favorites:
//   1) has label → clear label (row falls back to URL)
//   2) no label → delete favorite entirely
async function handleFavoriteDelete(row) {
  const key = row.dataset.key;
  if (!key?.startsWith("f:")) return;
  const id = key.slice(2);
  const fav = favoritesArr.find((f) => f.id === id);
  if (!fav) return;
  if (fav.label) {
    await clearFavoriteLabel(id);
  } else {
    await deleteFavorite(id);
  }
  favoritesArr = await getFavorites();
  render();
}

// Toggle archive for the row's project (active or offline). Collects the
// primary fpHash + every known alias (altFpHash + seen aliases) so the archive
// state covers all sibling identities and survives pre/post-hydration title
// swaps.
function toggleArchive(row) {
  const key = row.dataset.key;
  let fpHash = null;
  let aliases = [];
  if (key?.startsWith("p:")) {
    const portNum = parseInt(row.dataset.port, 10);
    const hit = hits.get(portNum);
    if (!hit?.fpHash) return;
    fpHash = hit.fpHash;
    if (hit.altFpHash) aliases.push(hit.altFpHash);
    aliases.push(...(seenMap[fpHash]?.aliases || []));
  } else if (key?.startsWith("o:")) {
    fpHash = key.slice(2);
    aliases.push(...(seenMap[fpHash]?.aliases || []));
  } else {
    return;
  }
  aliases = Array.from(new Set(aliases.filter((a) => a && a !== fpHash)));
  const isArchived = !!archivedMap[fpHash] || aliases.some((a) => !!archivedMap[a]);
  port.postMessage({
    type: isArchived ? "unset-archived" : "set-archived",
    fpHash,
    aliases
  });
}

// ===== Scanning indicator =====
let scanStartedAt = null;
let scanInterval = null;
const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

function startScanIndicator() {
  if (scanInterval) clearInterval(scanInterval);
  scanRow.classList.remove("is-done", "is-error");
  scanRow.hidden = false;
  scanNameEl.innerHTML = 'Scanning... (port <span id="scan-port">3000</span>)';
  const portEl = document.getElementById("scan-port");
  scanStartedAt = performance.now();
  const TICK_MS = 25;
  const SPIN_EVERY = 4;
  let i = 0;
  let lastSpin = -1;
  let curPort = 3000;
  scanInterval = setInterval(() => {
    const spinIdx = Math.floor(i / SPIN_EVERY) % SPIN.length;
    if (spinIdx !== lastSpin) {
      scanSpinEl.textContent = SPIN[spinIdx] + " ";
      lastSpin = spinIdx;
    }
    i++;
    curPort += Math.floor(Math.random() * 50) + 100;
    if (curPort > 9999) curPort = 3000 + (curPort - 9999);
    portEl.textContent = curPort;
  }, TICK_MS);
}

function endScanIndicator() {
  if (scanInterval) {
    clearInterval(scanInterval);
    scanInterval = null;
  }
  const elapsed = scanStartedAt ? Math.round(performance.now() - scanStartedAt) : 0;
  scanRow.classList.add("is-done");
  scanSpinEl.textContent = "✓ ";
  scanNameEl.textContent = `Scanned for ${elapsed}ms • re-scanning in background`;
}

function errorScanIndicator(message) {
  if (scanInterval) {
    clearInterval(scanInterval);
    scanInterval = null;
  }
  scanRow.classList.add("is-error");
  scanSpinEl.textContent = "✗ ";
  scanNameEl.textContent = `Error: ${message}`;
}

// ===== Update status text + progress bar =====
function updateStatus(doneTier) {
  if (doneTier) {
    statusTextEl.textContent = `localhost --scan · tier ${doneTier} done · ${hits.size} found`;
    barFillEl.style.width = doneTier === 1 ? "33%" : doneTier === 2 ? "66%" : "100%";
  } else {
    statusTextEl.textContent = `localhost --scan · tier ${currentTier} · ${hits.size} found`;
    barFillEl.style.width = currentTier === 1 ? "10%" : currentTier === 2 ? "40%" : "70%";
  }
}

// ===== Background messages =====
const handlers = {
  "scan-init": (msg) => {
    startScanIndicator();
  },
  "tier-start": (msg) => {
    currentTier = msg.tier;
    updateStatus();
  },
  "hit": (msg) => {
    const existing = hits.get(msg.hit.port);
    if (!existing || existing.fpHash !== msg.hit.fpHash || labelChanged(existing, msg.hit)) {
      hits.set(msg.hit.port, msg.hit);
      maybeRender();
      if (msg.tier === "watch") {
        statusTextEl.textContent = `localhost --scan · live · ${hits.size} found`;
      }
    }
  },
  "tier-done": (msg) => updateStatus(msg.tier),
  "scan-done": () => {
    statusTextEl.textContent = `localhost --scan · complete · ${hits.size} found`;
    barFillEl.style.width = "100%";
    endScanIndicator();
  },
  "watch-start": () => {
    statusTextEl.textContent = `localhost --scan · live · ${hits.size} found`;
    barFillEl.style.width = "100%";
    // Make sure indicator ended even if scan-done was missed
    if (scanInterval) endScanIndicator();
  },
  "ports-disappeared": (msg) => {
    let changed = false;
    for (const p of msg.ports) if (hits.delete(p)) changed = true;
    if (changed) maybeRender();
  },
  "label-updated": (msg) => {
    for (const h of hits.values()) {
      if (h.fpHash === msg.fpHash || h.altFpHash === msg.fpHash) h.label = msg.label;
    }
    // Refresh labels + seen so offline rows reflect changes too
    Promise.all([getAllLabels(), getAllSeen()]).then(([l, s]) => {
      labelsMap = l;
      seenMap = s;
      maybeRender();
    });
  },
  "archived-updated": (msg) => {
    if (msg.archived) archivedMap[msg.fpHash] = { archivedAt: Date.now() };
    else delete archivedMap[msg.fpHash];
    // Re-read to pick up sibling aliases written by the background handler.
    getAllArchived().then((a) => {
      archivedMap = a;
      maybeRender();
    });
  },
  "rendered-title": (msg) => {
    const hit = hits.get(msg.port);
    if (!hit) return;
    const prevFpHash = hit.fpHash;
    hit.title = msg.title;
    hit.tabTitle = msg.title;
    hit.titleSource = "tab";
    hit.fpHash = msg.fpHash;
    hit.altFpHash = prevFpHash && prevFpHash !== msg.fpHash ? prevFpHash : null;
    if (msg.label) hit.label = msg.label;
    if (msg.favicon) hit.favicon = msg.favicon;
    maybeRender();
  },
  "favicon": (msg) => {
    const hit = hits.get(msg.port);
    if (!hit) return;
    hit.favicon = msg.faviconDataUrl;
    // No icon column anymore: keep cache only.
  },
  "scan-error": (msg) => {
    errorScanIndicator(msg.message);
  }
};

function labelChanged(a, b) {
  return (a.label?.name || null) !== (b.label?.name || null);
}

async function connect() {
  const settings = await getSettings();
  port = chrome.runtime.connect({ name: "scan" });
  port.onMessage.addListener((msg) => {
    if (msg.type === "bg-log") {
      recordLog(msg.level || "log", "bg", msg.msg || "");
      return;
    }
    recordLog("event", "port", msg.type, summarizePortMsg(msg));
    const handler = handlers[msg.type];
    if (handler) handler(msg);
  });
  port.postMessage({
    type: "scan-start",
    tier2Enabled: true,
    tier3Enabled: !!settings.tier3Enabled
  });
}

// ===== Settings: inline toggles =====
function applyToggleRowState(rowEl, enabled) {
  rowEl.classList.toggle("is-on", enabled);
  const stateEl = rowEl.querySelector(".c-state");
  if (stateEl) stateEl.textContent = enabled ? "  ·  on" : "  ·  off";
}

async function initFullscanRow() {
  const settings = await getSettings();
  applyToggleRowState(fullscanRowEl, !!settings.tier3Enabled);
  fullscanRowEl.addEventListener("click", async (e) => {
    e.preventDefault();
    const current = await getSettings();
    const next = !current.tier3Enabled;
    await setSettings({ tier3Enabled: next });
    applyToggleRowState(fullscanRowEl, next);
    try { port?.disconnect(); } catch {}
    hits.clear();
    render();
    connect();
  });
}

// Decoration / table-header toggles: persist setting + flip a body class.
// `decorationsEnabled` and `tableHeaderEnabled` default to true (everything
// visible); the body class is only applied when the user has turned it off.
function applyDecorationsState(enabled) {
  document.body.classList.toggle("no-decorations", !enabled);
  applyToggleRowState(decorationsRowEl, enabled);
}

function applyTableHeaderState(enabled) {
  document.body.classList.toggle("no-table-header", !enabled);
  applyToggleRowState(tableHeaderRowEl, enabled);
}

async function initDecorationsRow() {
  const settings = await getSettings();
  applyDecorationsState(settings.decorationsEnabled !== false);
  decorationsRowEl.addEventListener("click", async (e) => {
    e.preventDefault();
    const current = await getSettings();
    const next = !(current.decorationsEnabled !== false);
    await setSettings({ decorationsEnabled: next });
    applyDecorationsState(next);
  });
}

async function initTableHeaderRow() {
  const settings = await getSettings();
  applyTableHeaderState(settings.tableHeaderEnabled !== false);
  tableHeaderRowEl.addEventListener("click", async (e) => {
    e.preventDefault();
    const current = await getSettings();
    const next = !(current.tableHeaderEnabled !== false);
    await setSettings({ tableHeaderEnabled: next });
    applyTableHeaderState(next);
  });
}

// ===== Boot =====
async function boot() {
  [seenMap, labelsMap, archivedMap, customOrder, favoritesArr] = await Promise.all([
    getAllSeen(), getAllLabels(), getAllArchived(), getCustomOrder(), getFavorites()
  ]);
  helpRowEl = document.querySelector(".row-help");
  helpDefaultHTML = helpRowEl?.innerHTML || "";
  // Hydrate the debug log from storage and restore the panel's expand state.
  const [persistedLog, settings] = await Promise.all([getDebugLog(), getSettings()]);
  debugBuf.push(...persistedLog);
  debugPersistedLen = debugBuf.length;
  updateDebugLabel();
  wireDebugPanel();
  setDebugOpen(!!settings.debugLogOpen);
  await Promise.all([initDecorationsRow(), initTableHeaderRow(), initFullscanRow()]);
  render();
  connect();
  // Refresh offline relative times every minute
  setInterval(async () => {
    [seenMap, labelsMap, archivedMap, customOrder, favoritesArr] = await Promise.all([
      getAllSeen(), getAllLabels(), getAllArchived(), getCustomOrder(), getFavorites()
    ]);
    maybeRender();
  }, 60_000);
}
boot();

// ===== Dev hot-reload: detect SW restart and reload =====
let lastBootId = null;
setInterval(async () => {
  try {
    const res = await chrome.runtime.sendMessage({ type: "version" });
    const bootId = res?.bootId;
    if (lastBootId && bootId && bootId !== lastBootId) location.reload();
    if (bootId) lastBootId = bootId;
  } catch {}
}, 1500);
