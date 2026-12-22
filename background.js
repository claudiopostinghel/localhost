import { ports } from "./ports.js";
import { fingerprintResponse, headerSnapshot, classifyHit, hashTitle } from "./fingerprint.js";
import { getSettings, getLabel, setLabel, touchLabel, deleteLabel, getAllLabels, getSeen, recordSeen, addAlias, getRecentPorts, setArchived, unsetArchived } from "./storage.js";

// Bumped on every service-worker boot. Used by the newtab page to detect
// extension reloads and auto-refresh during development.
const BOOT_ID = Date.now();

// How often the watch loop retries the offscreen iframe probe for project
// ports that still lack a rendered title or favicon (slow-hydrating SPAs).
const RETRY_INTERVAL_MS = 20000;

// Active scan sessions keyed by the connecting port, so they can be aborted
// when the newtab disconnects.
const sessions = new Map();

// port → current fpHash. Lets us route async favicon arrivals from the
// offscreen document back to the right identity for storage. Updated in
// buildHit() and on rendered-title; lives in memory only.
const portToFpHash = new Map();

// Cached once at boot; used by classifyHit() to gate OS-specific signatures
// like the macOS Control Center.
const platformInfoPromise = chrome.runtime.getPlatformInfo().catch(() => ({ os: null }));

function makeTimeoutSignal(ms, parentSignal) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  if (parentSignal) {
    if (parentSignal.aborted) ctrl.abort();
    else parentSignal.addEventListener("abort", () => ctrl.abort(), { once: true });
  }
  return { signal: ctrl.signal, cancel: () => clearTimeout(t) };
}

async function probe(port, parentSignal, timeoutMs) {
  // Use `localhost` (not `127.0.0.1`): Chrome's resolver returns both 127.0.0.1
  // and ::1 and happy-eyeballs picks the one that's listening, so we catch
  // IPv6-only dev servers like Vite's default bind to `[::1]`.
  const url = `http://localhost:${port}/`;
  const { signal, cancel } = makeTimeoutSignal(timeoutMs, parentSignal);
  try {
    const res = await fetch(url, {
      signal,
      // Follow redirects: many real dev servers (auth-gated apps, SPAs that
      // redirect "/" to "/app" or "/login") would otherwise return an
      // opaque-redirect response with status 0 and an empty body, which the
      // classifier can't distinguish from a system endpoint.
      redirect: "follow",
      cache: "no-store",
      credentials: "omit"
    });
    const headers = headerSnapshot(res);
    let body = "";
    try { body = await res.text(); } catch {}
    return { port, status: res.status, headers, body };
  } catch {
    return null;
  } finally {
    cancel();
  }
}

async function scanWithConcurrency(portList, limit, onHit, parentSignal, timeoutMs) {
  let i = 0;
  const workers = Array.from({ length: limit }, async () => {
    while (i < portList.length) {
      if (parentSignal.aborted) return;
      const port = portList[i++];
      const raw = await probe(port, parentSignal, timeoutMs);
      if (parentSignal.aborted) return;
      if (raw) {
        try { await onHit(raw); }
        catch (err) { bgLog("warn", "onHit error", err); }
      }
    }
  });
  await Promise.all(workers);
}

// --- Offscreen-doc lifecycle -------------------------------------------------
// The offscreen document hosts hidden iframes that render localhost dev servers
// so JS-driven titles (set after hydration) can be captured.

const OFFSCREEN_URL = "offscreen.html";
let offscreenPromise = null;

async function ensureOffscreen() {
  if (offscreenPromise) return offscreenPromise;
  offscreenPromise = (async () => {
    const existing = await chrome.runtime.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT"],
      documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)]
    }).catch(() => []);
    if (existing.length > 0) return;
    try {
      await chrome.offscreen.createDocument({
        url: OFFSCREEN_URL,
        reasons: ["DOM_SCRAPING"],
        justification: "Render localhost dev servers to extract their JS-rendered <title>"
      });
    } catch (e) {
      // If another concurrent call already created it, that's fine.
      if (!String(e).includes("Only a single offscreen")) throw e;
    }
  })();
  return offscreenPromise;
}

async function probeTitle(port) {
  await ensureOffscreen();
  try {
    await chrome.runtime.sendMessage({ type: "offscreen:probe-title", port });
  } catch (e) {
    bgLog("warn", "probeTitle send failed", e);
  }
}

async function stopAllProbes() {
  try { await chrome.runtime.sendMessage({ type: "offscreen:stop-all" }); }
  catch {}
}

async function closeOffscreen() {
  try {
    const ctxs = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
    if (ctxs.length > 0) await chrome.offscreen.closeDocument();
  } catch {}
  offscreenPromise = null;
}

async function buildHit(raw, fpOverride) {
  const fp = fpOverride || await fingerprintResponse(raw);
  const { os } = await platformInfoPromise;
  const { category, systemLabel } = classifyHit(raw, fp, os);

  // Look up the label under the primary fp and any alias.
  let label = await getLabel(fp.fpHash);
  let matchedHash = fp.fpHash;
  if (!label && fp.altFpHash) {
    label = await getLabel(fp.altFpHash);
    if (label) matchedHash = fp.altFpHash;
  }
  if (label) await touchLabel(matchedHash, fp.framework, raw.port);

  // Persist the project identity (title + framework + lastPort) and load any
  // previously-cached favicon so the icon renders before the offscreen probe
  // refetches it.
  let favicon = null;
  if (category === "project") {
    portToFpHash.set(raw.port, fp.fpHash);
    if (fp.fpHash.startsWith("t:")) {
      const stored = await recordSeen(fp.fpHash, {
        title: fp.title,
        framework: fp.framework,
        lastPort: raw.port
      });
      favicon = stored?.favicon ?? null;
      // Also check the altFpHash slot in case the favicon was saved under a
      // sibling identity (HTML vs tab title) on a previous scan.
      if (!favicon && fp.altFpHash) {
        const alt = await getSeen(fp.altFpHash);
        favicon = alt?.favicon ?? null;
      }
      // Persist the alias relationship so the UI can dedup offline rows at
      // boot, before any hit confirms the link.
      if (fp.altFpHash && fp.altFpHash !== fp.fpHash) {
        await addAlias(fp.fpHash, fp.altFpHash);
      }
    }
  }

  return {
    port: raw.port,
    fpHash: fp.fpHash,
    altFpHash: fp.altFpHash,
    framework: fp.framework,
    title: fp.title,
    titleSource: fp.titleSource,
    htmlTitle: fp.htmlTitle,
    tabTitle: fp.tabTitle,
    serverHeader: fp.serverHeader,
    poweredBy: fp.poweredBy,
    status: fp.status,
    category,
    systemLabel,
    favicon,
    label: label ? { name: label.name } : null
  };
}

// Update per-session readiness flags after a hit is emitted. Shared by the
// initial multi-tier scan and the live watch loop.
function trackHitReadiness(session, hit) {
  if (hit.category === "project") session.projectPorts.add(hit.port);
  else session.projectPorts.delete(hit.port);
  if (hit.favicon) session.faviconReady.add(hit.port);
}

// Swallow "Attempting to use a disconnected port object" errors: scan/watch
// callbacks are still in flight when the client tab closes, so postMessage
// can race the onDisconnect abort.
function safePost(port, msg) {
  try { port.postMessage(msg); } catch {}
}

// Mirror a service-worker diagnostic line to the real console AND forward it to
// every connected newtab as a "bg-log" message, so the debug log panel shows
// background-internal events too (they're otherwise invisible to the page).
function bgLog(level, ...args) {
  (console[level] || console.log)(...args);
  const msg = args.map((a) => {
    if (typeof a === "string") return a;
    if (a instanceof Error) return a.stack || `${a.name}: ${a.message}`;
    try { return JSON.stringify(a); } catch { return String(a); }
  }).join(" ");
  for (const s of sessions.values()) safePost(s.port, { type: "bg-log", level, t: Date.now(), msg });
}

async function runScan(sessionPort, session) {
  const settings = await getSettings();
  const { signal } = session.abort;

  const tierPortLists = {
    1: ports.tier1(),
    2: session.tier2Enabled ? ports.tier2() : null,
    3: session.tier3Enabled ? ports.tier3() : null
  };
  const tierConcurrency = { 1: settings.concurrency.t1, 2: settings.concurrency.t2, 3: settings.concurrency.t3 };

  for (const tier of [1, 2, 3]) {
    const portList = tierPortLists[tier];
    if (!portList) break;

    safePost(sessionPort, { type: "tier-start", tier, total: portList.length });
    await scanWithConcurrency(
      portList,
      tierConcurrency[tier],
      async (raw) => {
        const hit = await buildHit(raw);
        session.emittedHashes.set(raw.port, hit.fpHash);
        trackHitReadiness(session, hit);
        safePost(sessionPort, { type: "hit", tier, hit });
        // Only project-category ports get rendered via offscreen: skip system
        // ports (Control Center, AirTunes, Discord RPC…) to avoid useless loads.
        if (hit.category === "project") probeTitle(hit.port);
      },
      signal,
      settings.fetchTimeoutMs
    );
    if (signal.aborted) return;
    safePost(sessionPort, { type: "tier-done", tier });
  }
  safePost(sessionPort, { type: "scan-done" });

  // Switch into a continuous 1-second watch on tier 1 + ports we've recently
  // seen, so new dev servers appear (and dead ones disappear) live.
  await watchLoop(sessionPort, session);
}

async function watchLoop(sessionPort, session) {
  const settings = await getSettings();
  const { signal } = session.abort;
  // 700ms timeout keeps a full pass under the 1s budget for the vast majority
  // of port lists. Slow outliers just push the next pass start.
  const timeoutMs = Math.min(700, settings.fetchTimeoutMs);

  safePost(sessionPort, { type: "watch-start" });

  while (!signal.aborted) {
    const startedAt = Date.now();
    const recent = await getRecentPorts(7);
    const portList = [...new Set([...ports.tier1(), ...recent])];
    const portSet = new Set(portList);
    const seenNow = new Set();

    await scanWithConcurrency(
      portList,
      settings.concurrency.t1,
      async (raw) => {
        seenNow.add(raw.port);
        const fp = await fingerprintResponse(raw);
        // Dedupe: skip ports whose identity hasn't changed since last emit.
        // Protects storage from per-second writes and prevents the watch from
        // clobbering offscreen-rendered titles with the HTML-only title.
        if (session.emittedHashes.get(raw.port) === fp.fpHash) return;
        const hit = await buildHit(raw, fp);
        session.emittedHashes.set(raw.port, hit.fpHash);
        trackHitReadiness(session, hit);
        safePost(sessionPort, { type: "hit", tier: "watch", hit });
        if (hit.category === "project") probeTitle(hit.port);
      },
      signal,
      timeoutMs
    );
    if (signal.aborted) return;

    // Disappearance: only inside the polled set. Ports found by the initial
    // tier 2/3 scan but absent from {tier1 ∪ recent} are intentionally left
    // alone so they don't vanish just because we no longer poll them.
    const gone = [];
    for (const p of portSet) {
      if (session.emittedHashes.has(p) && !seenNow.has(p)) {
        gone.push(p);
        session.emittedHashes.delete(p);
        session.projectPorts.delete(p);
        session.renderedReady.delete(p);
        session.faviconReady.delete(p);
      }
    }
    if (gone.length) safePost(sessionPort, { type: "ports-disappeared", ports: gone });

    // Slow retry: every ~20s, re-probe project ports still missing either a
    // rendered title or a favicon. Catches slow-hydrating SPAs whose first
    // 5-second probe didn't finish in time.
    if (Date.now() - session.lastRetryAt >= RETRY_INTERVAL_MS) {
      session.lastRetryAt = Date.now();
      for (const p of session.projectPorts) {
        if (!session.renderedReady.has(p) || !session.faviconReady.has(p)) {
          probeTitle(p);
        }
      }
    }

    const remaining = 1000 - (Date.now() - startedAt);
    if (remaining > 0) await new Promise(r => setTimeout(r, remaining));
  }
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "scan") return;

  const session = {
    abort: new AbortController(),
    tier2Enabled: true,
    tier3Enabled: false,
    port,
    // port → last fpHash we forwarded to the UI, used by the watch loop to
    // skip unchanged ports and to compute disappearance.
    emittedHashes: new Map(),
    // Ports currently classified as project (eligible for offscreen probing).
    projectPorts: new Set(),
    // Ports for which we've successfully received a rendered (post-hydration)
    // title via the offscreen iframe.
    renderedReady: new Set(),
    // Ports for which we have a favicon (rendered or loaded from cache).
    faviconReady: new Set(),
    // Timestamp of the last slow-retry pass that re-probes ports still missing
    // rendered title or favicon.
    lastRetryAt: 0
  };
  sessions.set(port, session);

  port.onMessage.addListener(async (msg) => {
    if (msg.type === "scan-start") {
      session.tier2Enabled = msg.tier2Enabled !== false;
      session.tier3Enabled = !!msg.tier3Enabled;
      port.postMessage({ type: "scan-init", bootId: BOOT_ID });
      try {
        await runScan(port, session);
      } catch (e) {
        bgLog("error", "scan error", e);
        try { port.postMessage({ type: "scan-error", message: String(e) }); } catch {}
      }
    } else if (msg.type === "set-label") {
      const aliases = Array.isArray(msg.aliases) ? msg.aliases : [];
      const saved = await setLabel(msg.fpHash, msg.name, msg.framework, msg.port, aliases);
      // Notify under every key the label was saved under, so any matching hit
      // in the UI gets its label refreshed.
      for (const k of [msg.fpHash, ...aliases]) {
        port.postMessage({ type: "label-updated", fpHash: k, label: { name: saved.name } });
      }
    } else if (msg.type === "delete-label") {
      await deleteLabel(msg.fpHash);
      port.postMessage({ type: "label-updated", fpHash: msg.fpHash, label: null });
      if (msg.altFpHash) {
        port.postMessage({ type: "label-updated", fpHash: msg.altFpHash, label: null });
      }
    } else if (msg.type === "get-labels") {
      const labels = await getAllLabels();
      port.postMessage({ type: "labels", labels });
    } else if (msg.type === "set-archived") {
      const aliases = Array.isArray(msg.aliases) ? msg.aliases : [];
      await setArchived(msg.fpHash, aliases);
      for (const k of [msg.fpHash, ...aliases]) {
        port.postMessage({ type: "archived-updated", fpHash: k, archived: true });
      }
    } else if (msg.type === "unset-archived") {
      const aliases = Array.isArray(msg.aliases) ? msg.aliases : [];
      await unsetArchived(msg.fpHash, aliases);
      for (const k of [msg.fpHash, ...aliases]) {
        port.postMessage({ type: "archived-updated", fpHash: k, archived: false });
      }
    }
  });

  port.onDisconnect.addListener(() => {
    session.abort.abort();
    sessions.delete(port);
    // No more newtab pages → tear down the offscreen doc so the service
    // worker can go idle.
    if (sessions.size === 0) {
      stopAllProbes().finally(closeOffscreen);
    }
  });
});

// Receive rendered-title / rendered-favicon events from the offscreen document
// and fan them out to every active newtab session.
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg) return;

  if (msg.type === "version") {
    sendResponse({ bootId: BOOT_ID });
    return false;
  }

  if (msg.type === "rendered-title") {
    (async () => {
      const fpHash = await hashTitle(msg.title);
      const label = await getLabel(fpHash);
      portToFpHash.set(msg.port, fpHash);
      const stored = await recordSeen(fpHash, { title: msg.title, lastPort: msg.port });
      for (const session of sessions.values()) {
        session.renderedReady.add(msg.port);
        if (stored?.favicon) session.faviconReady.add(msg.port);
        try {
          session.port.postMessage({
            type: "rendered-title",
            port: msg.port,
            title: msg.title,
            fpHash,
            label: label ? { name: label.name } : null,
            favicon: stored?.favicon ?? null
          });
        } catch {}
      }
    })();
    return false;
  }

  if (msg.type === "rendered-favicon") {
    (async () => {
      const fpHash = portToFpHash.get(msg.port);
      if (fpHash) {
        await recordSeen(fpHash, { favicon: msg.faviconDataUrl, lastPort: msg.port });
      }
      for (const session of sessions.values()) {
        session.faviconReady.add(msg.port);
        try {
          session.port.postMessage({
            type: "favicon",
            port: msg.port,
            faviconDataUrl: msg.faviconDataUrl
          });
        } catch {}
      }
    })();
    return false;
  }
});
