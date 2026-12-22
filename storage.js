const DEFAULTS = {
  labels: {},
  seen: {},
  settings: {
    tier2Enabled: true,
    tier3Enabled: false,
    decorationsEnabled: true,
    tableHeaderEnabled: true,
    debugLogOpen: false,
    concurrency: { t1: 80, t2: 200, t3: 300 },
    fetchTimeoutMs: 1500
  }
};

// Max number of debug-log entries kept in chrome.storage.local["debugLog"].
// Oldest entries are dropped (ring buffer) so the log can't grow unbounded.
const MAX_LOG = 800;

async function getAll() {
  const stored = await chrome.storage.local.get(["labels", "seen", "settings"]);
  return {
    labels: stored.labels || {},
    seen: stored.seen || {},
    settings: { ...DEFAULTS.settings, ...(stored.settings || {}) }
  };
}

export async function getLabel(fpHash) {
  const { labels } = await getAll();
  return labels[fpHash] || null;
}

export async function getAllLabels() {
  const { labels } = await getAll();
  return labels;
}

export async function setLabel(fpHash, name, framework, port, aliases = []) {
  const { labels } = await getAll();
  const now = Date.now();
  // Save under the primary fpHash and every alias, so the same label is
  // resolvable regardless of which title source was used at lookup time.
  const keys = [fpHash, ...aliases.filter(a => a && a !== fpHash)];
  let primary = null;
  for (const key of keys) {
    const existing = labels[key];
    const seenPorts = new Set(existing?.seenPorts || []);
    if (port != null) seenPorts.add(port);
    const entry = {
      name,
      framework: framework || existing?.framework || null,
      firstSeen: existing?.firstSeen || now,
      lastSeen: now,
      seenPorts: Array.from(seenPorts).slice(-10),
      aliases: keys.filter(k => k !== key)
    };
    labels[key] = entry;
    if (key === fpHash) primary = entry;
  }
  await chrome.storage.local.set({ labels });
  return primary;
}

export async function touchLabel(fpHash, framework, port) {
  const { labels } = await getAll();
  const existing = labels[fpHash];
  if (!existing) return null;
  const now = Date.now();
  const seenPorts = new Set(existing.seenPorts || []);
  if (port != null) seenPorts.add(port);
  labels[fpHash] = {
    ...existing,
    framework: framework || existing.framework || null,
    lastSeen: now,
    seenPorts: Array.from(seenPorts).slice(-10)
  };
  await chrome.storage.local.set({ labels });
  return labels[fpHash];
}

export async function deleteLabel(fpHash) {
  const { labels } = await getAll();
  const target = labels[fpHash];
  // Remove every alias of this label too so the override is fully cleared.
  const keysToDelete = new Set([fpHash, ...(target?.aliases || [])]);
  for (const k of keysToDelete) delete labels[k];
  await chrome.storage.local.set({ labels });
}

// "seen" store: every project we've ever fingerprinted, keyed by fpHash.
// Persists title, favicon, framework and the last port the project ran on.
// Distinct from "labels": labels hold user-set overrides; seen tracks
// auto-discovered identity so we can later render past projects as offline.
// Only "t:" hashes (real titles) are persisted; anon:PORT entries would be
// noise (no stable identity).
export async function getSeen(fpHash) {
  const { seen } = await getAll();
  return seen[fpHash] || null;
}

export async function getAllSeen() {
  const { seen } = await getAll();
  return seen;
}

export async function recordSeen(fpHash, partial) {
  if (!fpHash || !fpHash.startsWith("t:")) return null;
  const { seen } = await getAll();
  const now = Date.now();
  const existing = seen[fpHash] || null;
  const seenPorts = new Set(existing?.seenPorts || []);
  if (partial.lastPort != null) seenPorts.add(partial.lastPort);
  const entry = {
    title: partial.title ?? existing?.title ?? null,
    favicon: partial.favicon !== undefined ? partial.favicon : (existing?.favicon ?? null),
    framework: partial.framework ?? existing?.framework ?? null,
    lastPort: partial.lastPort ?? existing?.lastPort ?? null,
    seenPorts: Array.from(seenPorts).slice(-10),
    aliases: existing?.aliases || [],
    firstSeen: existing?.firstSeen || now,
    lastSeen: now
  };
  seen[fpHash] = entry;
  await chrome.storage.local.set({ seen });
  return entry;
}

// Record a bidirectional alias relationship between two fpHashes that
// represent the same server (e.g. pre-login vs post-login titles).
// Both entries must already exist in `seen` (created by recordSeen).
export async function addAlias(a, b) {
  if (!a || !b || a === b) return;
  const { seen } = await getAll();
  const ea = seen[a];
  const eb = seen[b];
  if (!ea && !eb) return;
  const merge = (entry, other) => {
    if (!entry) return entry;
    const set = new Set(entry.aliases || []);
    if (set.has(other)) return entry;
    set.add(other);
    return { ...entry, aliases: Array.from(set) };
  };
  let changed = false;
  if (ea) {
    const next = merge(ea, b);
    if (next !== ea) { seen[a] = next; changed = true; }
  }
  if (eb) {
    const next = merge(eb, a);
    if (next !== eb) { seen[b] = next; changed = true; }
  }
  if (changed) await chrome.storage.local.set({ seen });
}

// "archived" store: fpHashes the user has chosen to hide from the main list.
// Saved under every known alias so the archive sticks across pre/post-hydration
// title swaps. Value is { archivedAt } per key: opaque metadata, only the
// presence matters for filtering.
export async function getAllArchived() {
  const stored = await chrome.storage.local.get("archived");
  return stored.archived || {};
}

export async function setArchived(fpHash, aliases = []) {
  const archived = await getAllArchived();
  const now = Date.now();
  const keys = [fpHash, ...aliases.filter((a) => a && a !== fpHash)];
  for (const k of keys) {
    archived[k] = { archivedAt: archived[k]?.archivedAt || now };
  }
  await chrome.storage.local.set({ archived });
}

export async function unsetArchived(fpHash, aliases = []) {
  const archived = await getAllArchived();
  const keys = new Set([fpHash, ...aliases.filter(Boolean)]);
  for (const k of keys) delete archived[k];
  await chrome.storage.local.set({ archived });
}

// "customOrder" store: user-defined ordering of main projects, as an array of
// fpHash strings. Position in the array = display position. Projects not in
// the array fall back to firstSeen desc and are appended after the ordered ones.
// Only "t:" hashes are persisted (anon:PORT has no stable identity).
export async function getCustomOrder() {
  const stored = await chrome.storage.local.get("customOrder");
  return Array.isArray(stored.customOrder) ? stored.customOrder : [];
}

export async function setCustomOrder(order) {
  const seen = new Set();
  const clean = [];
  for (const k of order) {
    if (typeof k !== "string" || !k || seen.has(k)) continue;
    seen.add(k);
    clean.push(k);
  }
  await chrome.storage.local.set({ customOrder: clean });
  return clean;
}

export async function clearCustomOrder() {
  await chrome.storage.local.remove("customOrder");
}

export async function getSettings() {
  const { settings } = await getAll();
  return settings;
}

// Ports we've observed in the last `days` days, derived from the seen + labels
// caches. Used by the watch loop to keep polling user-relevant ports outside
// tier 1 (so a project that lived on :4500 yesterday still gets picked up
// within ~1 s when it comes back online today).
export async function getRecentPorts(days = 7) {
  const { seen, labels } = await getAll();
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  const out = new Set();
  for (const e of Object.values(seen)) {
    if ((e.lastSeen || 0) < cutoff) continue;
    for (const p of e.seenPorts || []) out.add(p);
    if (e.lastPort != null) out.add(e.lastPort);
  }
  for (const e of Object.values(labels)) {
    if ((e.lastSeen || 0) < cutoff) continue;
    for (const p of e.seenPorts || []) out.add(p);
  }
  return Array.from(out).filter(p => p >= 1 && p <= 65535);
}

export async function setSettings(partial) {
  const { settings } = await getAll();
  const next = { ...settings, ...partial };
  await chrome.storage.local.set({ settings: next });
  return next;
}

// ===== Debug log =====
// Flat array of entries { t, level, src, msg } persisted under
// chrome.storage.local["debugLog"]. Kept separate from getAll() so it never
// bloats the hot path. The newtab page holds the in-memory source of truth and
// flushes here debounced; on boot it re-hydrates from this.
export async function getDebugLog() {
  const stored = await chrome.storage.local.get("debugLog");
  return Array.isArray(stored.debugLog) ? stored.debugLog : [];
}

export async function appendDebugLog(entries) {
  if (!entries || !entries.length) return;
  const current = await getDebugLog();
  const next = current.concat(entries);
  const trimmed = next.length > MAX_LOG ? next.slice(next.length - MAX_LOG) : next;
  await chrome.storage.local.set({ debugLog: trimmed });
}

export async function clearDebugLog() {
  await chrome.storage.local.set({ debugLog: [] });
}

// "favorites" store: user-curated array of arbitrary URLs displayed above the
// localhost projects list. Order = array position. Each entry:
//   { id: "f:<uuid>", url, label?, archived? }
// Persisted as a single array under chrome.storage.local["favorites"] so the
// onChanged listener in newtab.js can sync across tabs (same pattern as
// customOrder).
export async function getFavorites() {
  const stored = await chrome.storage.local.get("favorites");
  return Array.isArray(stored.favorites) ? stored.favorites : [];
}

export async function setFavorites(arr) {
  const seenIds = new Set();
  const clean = [];
  for (const f of arr) {
    if (!f || typeof f.id !== "string" || seenIds.has(f.id)) continue;
    seenIds.add(f.id);
    const entry = { id: f.id, url: String(f.url || "") };
    if (f.label) entry.label = String(f.label);
    if (f.archived) entry.archived = true;
    clean.push(entry);
  }
  await chrome.storage.local.set({ favorites: clean });
  return clean;
}

// If `input` doesn't include a scheme (no "://"), prepend "https://".
// Trim whitespace. Returns "" for empty input.
export function normalizeFavoriteUrl(input) {
  const s = String(input || "").trim();
  if (!s) return "";
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return s;
  return "https://" + s;
}

function genFavoriteId() {
  const rand = (globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`);
  return "f:" + rand;
}

export async function addFavorite(url, afterId) {
  const list = await getFavorites();
  const entry = { id: genFavoriteId(), url: normalizeFavoriteUrl(url) };
  let insertAt = 0;
  if (afterId) {
    const idx = list.findIndex((f) => f.id === afterId);
    insertAt = idx >= 0 ? idx + 1 : list.length;
  }
  list.splice(insertAt, 0, entry);
  await chrome.storage.local.set({ favorites: list });
  return entry;
}

export async function updateFavoriteUrl(id, url) {
  const list = await getFavorites();
  const f = list.find((x) => x.id === id);
  if (!f) return null;
  f.url = normalizeFavoriteUrl(url);
  await chrome.storage.local.set({ favorites: list });
  return f;
}

export async function renameFavorite(id, label) {
  const list = await getFavorites();
  const f = list.find((x) => x.id === id);
  if (!f) return null;
  const trimmed = String(label || "").trim();
  if (trimmed) f.label = trimmed;
  else delete f.label;
  await chrome.storage.local.set({ favorites: list });
  return f;
}

export async function clearFavoriteLabel(id) {
  const list = await getFavorites();
  const f = list.find((x) => x.id === id);
  if (!f) return null;
  delete f.label;
  await chrome.storage.local.set({ favorites: list });
  return f;
}

export async function deleteFavorite(id) {
  const list = await getFavorites();
  const next = list.filter((f) => f.id !== id);
  await chrome.storage.local.set({ favorites: next });
}

export async function setFavoriteArchived(id, archived) {
  const list = await getFavorites();
  const f = list.find((x) => x.id === id);
  if (!f) return null;
  if (archived) f.archived = true;
  else delete f.archived;
  await chrome.storage.local.set({ favorites: list });
  return f;
}

// Reorders favorites within a single bucket (archived true or false).
// `orderedIds` defines the new sequence for that bucket; entries in the other
// bucket keep their relative order. The output array places the reordered
// bucket members back in their original positions.
export async function reorderFavorites(orderedIds, { archived = false } = {}) {
  const list = await getFavorites();
  const idToEntry = new Map(list.map((f) => [f.id, f]));
  const reordered = orderedIds
    .map((id) => idToEntry.get(id))
    .filter((f) => f && !!f.archived === !!archived);
  let cursor = 0;
  const next = list.map((f) => {
    if (!!f.archived === !!archived) {
      const swap = reordered[cursor++];
      return swap || f;
    }
    return f;
  });
  await chrome.storage.local.set({ favorites: next });
  return next;
}
