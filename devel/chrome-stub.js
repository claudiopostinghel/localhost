// chrome.* stub to work on the new-tab page without reloading the extension.
// Load this file BEFORE newtab.js (as a classic script, not a module), so the
// global `chrome` already exists when newtab.js starts.
//
// What it does:
// 1. chrome.storage.local backed by an in-memory object, persisted to
//    localStorage["devel-storage"] (labels, archive and order survive a
//    reload of the dev page).
// 2. chrome.storage.onChanged emits a diff on every set/remove.
// 3. chrome.runtime.connect({name:"scan"}) returns a fake port that, on
//    scan-start, plays the tier-start/hit/tier-done/scan-done/watch-start
//    sequence the way background.js does.
// 4. chrome.runtime.sendMessage({type:"version"}) returns a constant {bootId},
//    so the dev hot-reload loop inside newtab.js never fires a reload.

(function () {
  const BOOT_ID = Date.now();
  const STORAGE_KEY = "devel-storage";
  const HOUR = 60 * 60 * 1000;
  const MIN = 60 * 1000;

  const now = Date.now();

  // ====== Fixture: active and system hits ======
  const ACTIVE_HITS = [
    {
      port: 3000, fpHash: "t:abc1", altFpHash: null,
      framework: "next.js", title: "Acme Store", titleSource: "html",
      htmlTitle: "Acme Store", tabTitle: null,
      serverHeader: null, poweredBy: "Next.js", status: 200,
      category: "project", systemLabel: null,
      favicon: null, label: { name: "Acme Store" }
    },
    {
      port: 5174, fpHash: "t:abc3", altFpHash: null,
      framework: "sveltekit", title: "Analytics Dashboard", titleSource: "html",
      htmlTitle: "Analytics Dashboard", tabTitle: null,
      serverHeader: null, poweredBy: null, status: 200,
      category: "project", systemLabel: null,
      favicon: null, label: null
    },
    {
      port: 6006, fpHash: "t:abc5", altFpHash: null,
      framework: "storybook", title: "Design System", titleSource: "html",
      htmlTitle: "Design System", tabTitle: null,
      serverHeader: null, poweredBy: null, status: 200,
      category: "project", systemLabel: null,
      favicon: null, label: null
    },
    {
      port: 5173, fpHash: "t:abc2", altFpHash: null,
      framework: "vite", title: "Landing Page", titleSource: "html",
      htmlTitle: "Landing Page", tabTitle: null,
      serverHeader: null, poweredBy: null, status: 200,
      category: "project", systemLabel: null,
      favicon: null, label: null
    },
    {
      port: 4321, fpHash: "t:abc4", altFpHash: null,
      framework: "astro", title: "Personal Blog", titleSource: "html",
      htmlTitle: "Personal Blog", tabTitle: null,
      serverHeader: null, poweredBy: null, status: 200,
      category: "project", systemLabel: null,
      favicon: null, label: null
    },
    {
      port: 5001, fpHash: "t:abc6", altFpHash: null,
      framework: "flask", title: "Weather API", titleSource: "html",
      htmlTitle: "Weather API", tabTitle: null,
      serverHeader: null, poweredBy: null, status: 200,
      category: "project", systemLabel: null,
      favicon: null, label: null
    }
  ];

  const SYSTEM_HITS = [
    {
      port: 5000, fpHash: "sys:airplay", altFpHash: null,
      framework: "airplay", title: null, titleSource: null,
      htmlTitle: null, tabTitle: null,
      serverHeader: "AirTunes", poweredBy: null, status: 403,
      category: "system", systemLabel: "macOS Control Center",
      favicon: null, label: null
    },
    {
      port: 7000, fpHash: "sys:airtunes", altFpHash: null,
      framework: "airtunes", title: null, titleSource: null,
      htmlTitle: null, tabTitle: null,
      serverHeader: "AirTunes", poweredBy: null, status: 200,
      category: "system", systemLabel: "Apple system service",
      favicon: null, label: null
    }
  ];

  // ====== Fixture: initial storage (labels/seen/archived/customOrder/settings) ======
  const DEFAULT_STORAGE = {
    labels: {
      "t:abc1": {
        name: "Acme Store",
        framework: "next.js",
        firstSeen: now - 6 * 24 * HOUR,
        lastSeen: now,
        seenPorts: [3000],
        aliases: []
      }
    },
    seen: {
      "t:abc1": { title: "Acme Store",          favicon: null, framework: "next.js",   lastPort: 3000, seenPorts: [3000], aliases: [], firstSeen: now - 6 * 24 * HOUR, lastSeen: now },
      "t:abc3": { title: "Analytics Dashboard", favicon: null, framework: "sveltekit", lastPort: 5174, seenPorts: [5174], aliases: [], firstSeen: now - 5 * 24 * HOUR, lastSeen: now },
      "t:abc5": { title: "Design System",       favicon: null, framework: "storybook", lastPort: 6006, seenPorts: [6006], aliases: [], firstSeen: now - 4 * 24 * HOUR, lastSeen: now },
      "t:abc2": { title: "Landing Page",        favicon: null, framework: "vite",      lastPort: 5173, seenPorts: [5173], aliases: [], firstSeen: now - 3 * 24 * HOUR, lastSeen: now },
      "t:abc4": { title: "Personal Blog",       favicon: null, framework: "astro",     lastPort: 4321, seenPorts: [4321], aliases: [], firstSeen: now - 2 * 24 * HOUR, lastSeen: now },
      "t:abc6": { title: "Weather API",         favicon: null, framework: "flask",     lastPort: 5001, seenPorts: [5001], aliases: [], firstSeen: now - 24 * HOUR,     lastSeen: now },
      "t:off1": { title: "Marketing Site",      favicon: null, framework: "next.js",   lastPort: 3001, seenPorts: [3001], aliases: [], firstSeen: now - 5 * 24 * HOUR, lastSeen: now - 12 * MIN },
      "t:off2": { title: "Old Portfolio",       favicon: null, framework: "vite",      lastPort: 5175, seenPorts: [5175], aliases: [], firstSeen: now - 7 * 24 * HOUR, lastSeen: now - 2 * HOUR }
    },
    archived: {},
    customOrder: [],
    favorites: [
      { id: "f:demo1", url: "https://github.com", label: "GitHub" },
      { id: "f:demo2", url: "https://www.figma.com", label: "Figma" },
      { id: "f:demo3", url: "https://example.com", label: "Example archived", archived: true }
    ],
    settings: {
      tier2Enabled: true,
      tier3Enabled: false,
      concurrency: { t1: 80, t2: 200, t3: 300 },
      fetchTimeoutMs: 1500
    }
  };

  // ====== Storage layer ======
  let storage = loadStorage();
  const onChangedListeners = new Set();

  function loadStorage() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) return { ...JSON.parse(JSON.stringify(DEFAULT_STORAGE)), ...JSON.parse(raw) };
    } catch {}
    return JSON.parse(JSON.stringify(DEFAULT_STORAGE));
  }

  function persist() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(storage)); } catch {}
  }

  function emitChanges(changes) {
    if (Object.keys(changes).length === 0) return;
    // queueMicrotask: chrome.storage.onChanged fires after .set() resolves,
    // matching real Chrome semantics so callers awaiting set() see consistent
    // ordering.
    queueMicrotask(() => {
      for (const listener of onChangedListeners) {
        try { listener(changes, "local"); } catch (e) { console.error(e); }
      }
    });
  }

  const storageLocal = {
    async get(keys) {
      const out = {};
      let list;
      if (keys == null) {
        list = Object.keys(storage);
      } else if (typeof keys === "string") {
        list = [keys];
      } else if (Array.isArray(keys)) {
        list = keys;
      } else {
        list = Object.keys(keys);
        for (const k of list) out[k] = keys[k];
      }
      for (const k of list) if (k in storage) out[k] = storage[k];
      return out;
    },
    async set(obj) {
      const changes = {};
      for (const [k, v] of Object.entries(obj)) {
        const oldValue = storage[k];
        if (JSON.stringify(oldValue) === JSON.stringify(v)) continue;
        changes[k] = { oldValue, newValue: v };
        storage[k] = v;
      }
      persist();
      emitChanges(changes);
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      const changes = {};
      for (const k of list) {
        if (k in storage) {
          changes[k] = { oldValue: storage[k], newValue: undefined };
          delete storage[k];
        }
      }
      persist();
      emitChanges(changes);
    },
    async clear() {
      const changes = {};
      for (const k of Object.keys(storage)) {
        changes[k] = { oldValue: storage[k], newValue: undefined };
      }
      storage = {};
      persist();
      emitChanges(changes);
    }
  };

  // ====== Simulated scan port ======
  let scanSeq = 0;
  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  function makePort() {
    let disconnected = false;
    const incomingListeners = new Set();
    const disconnectListeners = new Set();

    const port = {
      name: "scan",
      postMessage(msg) {
        if (disconnected) return;
        handleClientMessage(msg, port);
      },
      onMessage: {
        addListener: (fn) => incomingListeners.add(fn),
        removeListener: (fn) => incomingListeners.delete(fn)
      },
      onDisconnect: {
        addListener: (fn) => disconnectListeners.add(fn),
        removeListener: (fn) => disconnectListeners.delete(fn)
      },
      disconnect() {
        if (disconnected) return;
        disconnected = true;
        for (const fn of disconnectListeners) try { fn(port); } catch {}
      },
      _emit(msg) {
        if (disconnected) return;
        for (const fn of incomingListeners) {
          try { fn(msg); } catch (e) { console.error(e); }
        }
      },
      get _disconnected() { return disconnected; }
    };

    return port;
  }

  async function handleClientMessage(msg, port) {
    if (!msg) return;

    if (msg.type === "scan-start") {
      const tier2Enabled = msg.tier2Enabled !== false;
      const tier3Enabled = !!msg.tier3Enabled;
      runSimulatedScan(port, tier2Enabled, tier3Enabled);
      return;
    }

    if (msg.type === "set-label") {
      const labels = { ...(storage.labels || {}) };
      const keys = Array.from(new Set([msg.fpHash, ...(msg.aliases || [])].filter(Boolean)));
      const ts = Date.now();
      for (const k of keys) {
        const existing = labels[k];
        const seenPortsSet = new Set(existing?.seenPorts || []);
        if (msg.port != null) seenPortsSet.add(msg.port);
        labels[k] = {
          name: msg.name,
          framework: msg.framework || existing?.framework || null,
          firstSeen: existing?.firstSeen || ts,
          lastSeen: ts,
          seenPorts: Array.from(seenPortsSet).slice(-10),
          aliases: keys.filter((x) => x !== k)
        };
      }
      storage.labels = labels;
      persist();
      for (const k of keys) {
        port._emit({ type: "label-updated", fpHash: k, label: { name: msg.name } });
      }
      return;
    }

    if (msg.type === "delete-label") {
      const labels = { ...(storage.labels || {}) };
      const primary = labels[msg.fpHash];
      const toDelete = new Set([msg.fpHash, ...(primary?.aliases || [])]);
      for (const k of toDelete) delete labels[k];
      storage.labels = labels;
      persist();
      port._emit({ type: "label-updated", fpHash: msg.fpHash, label: null });
      if (msg.altFpHash) {
        port._emit({ type: "label-updated", fpHash: msg.altFpHash, label: null });
      }
      return;
    }

    if (msg.type === "set-archived") {
      const archived = { ...(storage.archived || {}) };
      const keys = Array.from(new Set([msg.fpHash, ...(msg.aliases || [])].filter(Boolean)));
      const ts = Date.now();
      for (const k of keys) archived[k] = { archivedAt: archived[k]?.archivedAt || ts };
      storage.archived = archived;
      persist();
      for (const k of keys) port._emit({ type: "archived-updated", fpHash: k, archived: true });
      return;
    }

    if (msg.type === "unset-archived") {
      const archived = { ...(storage.archived || {}) };
      const keys = Array.from(new Set([msg.fpHash, ...(msg.aliases || [])].filter(Boolean)));
      for (const k of keys) delete archived[k];
      storage.archived = archived;
      persist();
      for (const k of keys) port._emit({ type: "archived-updated", fpHash: k, archived: false });
      return;
    }
  }

  async function runSimulatedScan(port, tier2Enabled, tier3Enabled) {
    const mySeq = ++scanSeq;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const alive = () => mySeq === scanSeq && !port._disconnected;

    port._emit({ type: "scan-init", bootId: BOOT_ID });

    // Tier 1
    port._emit({ type: "tier-start", tier: 1, total: 80 });
    await sleep(120);
    if (!alive()) return;
    port._emit({ type: "hit", tier: 1, hit: clone(ACTIVE_HITS[0]) });
    await sleep(180);
    if (!alive()) return;
    port._emit({ type: "tier-done", tier: 1 });

    if (tier2Enabled) {
      port._emit({ type: "tier-start", tier: 2, total: 300 });
      await sleep(140); if (!alive()) return;
      for (const h of ACTIVE_HITS.slice(1)) {
        port._emit({ type: "hit", tier: 2, hit: clone(h) });
        await sleep(110); if (!alive()) return;
      }
      port._emit({ type: "hit", tier: 2, hit: clone(SYSTEM_HITS[0]) });
      await sleep(120); if (!alive()) return;
      port._emit({ type: "hit", tier: 2, hit: clone(SYSTEM_HITS[1]) });
      await sleep(120); if (!alive()) return;
      port._emit({ type: "tier-done", tier: 2 });
    }

    if (tier3Enabled) {
      port._emit({ type: "tier-start", tier: 3, total: 5000 });
      await sleep(400); if (!alive()) return;
      port._emit({ type: "tier-done", tier: 3 });
    }

    port._emit({ type: "scan-done" });
    await sleep(120);
    if (!alive()) return;
    port._emit({ type: "watch-start" });
  }

  // ====== chrome global ======
  globalThis.chrome = {
    runtime: {
      id: "devel",
      lastError: null,
      connect() { return makePort(); },
      async sendMessage(msg) {
        if (msg?.type === "version") return { bootId: BOOT_ID };
        return null;
      },
      onMessage: {
        addListener() {},
        removeListener() {}
      }
    },
    storage: {
      local: storageLocal,
      onChanged: {
        addListener: (fn) => onChangedListeners.add(fn),
        removeListener: (fn) => onChangedListeners.delete(fn)
      }
    }
  };
})();
