// Offscreen document: renders localhost:PORT/ in a hidden iframe so the page's
// JavaScript can run and set document.title. A content_script inside the
// iframe reports the rendered title back to us via chrome.runtime.sendMessage.
//
// Behaviour:
// - Background sends {type: "offscreen:probe-title", port} to start a probe.
// - We create a display:none iframe with src="http://127.0.0.1:PORT/" and
//   window.name="_li_probe_<port>" so the content script knows it's a probe.
// - Each title we receive is forwarded to background as "rendered-title".
// - After ~5 seconds the iframe is removed (enough time for SPA hydration).

const framesEl = document.getElementById("frames");
const PROBE_DURATION_MS = 5000;
// Hard cap on favicon size to keep chrome.storage.local lean.
const MAX_FAVICON_BYTES = 64 * 1024;

// port -> { iframe, latestTitle, latestFaviconUrl, timer }
const probes = new Map();

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return;

  if (msg.type === "offscreen:probe-title") {
    startProbe(Number(msg.port));
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === "offscreen:stop-all") {
    stopAll();
    sendResponse({ ok: true });
    return false;
  }

  // Title reports from content scripts running anywhere on localhost.
  // We only act on those flagged as probes (our own iframes).
  if (msg.type === "page-title" && msg.probe) {
    handleProbeTitle(msg.url, msg.title);
    return false;
  }

  if (msg.type === "page-favicon" && msg.probe) {
    handleProbeFavicon(msg.url, msg.faviconUrl);
    return false;
  }
});

function startProbe(port) {
  if (!Number.isFinite(port)) return;
  // If a probe for this port is already running, restart cleanly.
  stopProbe(port);

  const iframe = document.createElement("iframe");
  iframe.style.display = "none";
  iframe.style.width = "1px";
  iframe.style.height = "1px";
  iframe.name = "_li_probe_" + port;
  iframe.src = `http://localhost:${port}/`;
  framesEl.appendChild(iframe);

  const state = {
    iframe,
    latestTitle: null,
    latestFaviconUrl: null,
    timer: setTimeout(() => stopProbe(port), PROBE_DURATION_MS)
  };
  probes.set(port, state);
}

function stopProbe(port) {
  const state = probes.get(port);
  if (!state) return;
  clearTimeout(state.timer);
  try { state.iframe.remove(); } catch {}
  probes.delete(port);
}

function stopAll() {
  for (const port of Array.from(probes.keys())) stopProbe(port);
}

function parsePort(url) {
  if (!url) return null;
  const m = url.match(/^https?:\/\/(?:localhost|127\.0\.0\.1)(?::(\d+))?/i);
  if (!m) return null;
  if (m[1]) return Number(m[1]);
  return url.toLowerCase().startsWith("https") ? 443 : 80;
}

function handleProbeTitle(url, title) {
  const port = parsePort(url);
  if (port == null) return;
  const state = probes.get(port);
  if (!state) return; // not our probe
  const clean = (title || "").trim().replace(/\s+/g, " ");
  if (!clean) return;
  if (state.latestTitle === clean) return;
  state.latestTitle = clean;
  // Forward each new title to background so the UI can update progressively.
  try {
    chrome.runtime.sendMessage({
      type: "rendered-title",
      port,
      title: clean
    }).catch(() => {});
  } catch {}
}

async function handleProbeFavicon(url, faviconUrl) {
  const port = parsePort(url);
  if (port == null) return;
  const state = probes.get(port);
  if (!state) return;
  if (!faviconUrl || state.latestFaviconUrl === faviconUrl) return;
  state.latestFaviconUrl = faviconUrl;
  // A local page may point its icon at a CDN: the extension only fetches
  // icons served by the machine itself.
  if (!isLoopbackUrl(faviconUrl)) return;
  try {
    const res = await fetch(faviconUrl, { cache: "no-store", credentials: "omit" });
    if (!res.ok) return;
    const ct = (res.headers.get("content-type") || "").toLowerCase();
    if (ct && !ct.startsWith("image/")) return;
    const blob = await res.blob();
    if (blob.size === 0 || blob.size > MAX_FAVICON_BYTES) return;
    const dataUrl = await blobToDataUrl(blob);
    if (!dataUrl) return;
    // Probe may have ended while we were fetching: drop late results.
    if (!probes.has(port)) return;
    chrome.runtime.sendMessage({
      type: "rendered-favicon",
      port,
      faviconDataUrl: dataUrl
    }).catch(() => {});
  } catch {}
}

function isLoopbackUrl(url) {
  try {
    const host = new URL(url).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  } catch {
    return false;
  }
}

function blobToDataUrl(blob) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(blob);
  });
}
