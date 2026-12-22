const MAX_BODY_BYTES = 32 * 1024;

const FRAMEWORK_PATTERNS = [
  { name: "vite",       test: b => b.includes("/@vite/client") || b.includes("@vite/client") },
  { name: "next",       test: b => b.includes("__NEXT_DATA__") || b.includes("/_next/static/") },
  { name: "astro",      test: b => b.includes("astro-island") || b.includes("/_astro/") },
  { name: "nuxt",       test: b => b.includes("__NUXT__") || b.includes("/_nuxt/") },
  { name: "sveltekit",  test: b => b.includes("__sveltekit") || b.includes("/_app/immutable/") },
  { name: "remix",      test: b => b.includes("__remixContext") || b.includes("/build/_shared/") },
  { name: "angular",    test: b => /ng-version=/.test(b) },
  { name: "react",      test: b => b.includes("data-reactroot") || b.includes("react-refresh") },
  { name: "webpack",    test: b => b.includes("webpackJsonp") || b.includes("/webpack-dev-server/") },
  { name: "storybook",  test: b => b.includes("storybook-preview") || b.includes("sb-show-main") }
];

const SERVER_HEADER_PATTERNS = [
  { name: "flask",      re: /Werkzeug/i },
  { name: "fastapi",    re: /uvicorn|hypercorn/i },
  { name: "gunicorn",   re: /gunicorn/i },
  { name: "python-http",re: /BaseHTTP|SimpleHTTP/i },
  { name: "express",    re: /express/i },
  { name: "nginx",      re: /nginx/i },
  { name: "apache",     re: /apache/i },
  { name: "caddy",      re: /caddy/i },
  { name: "jetty",      re: /jetty/i },
  { name: "tomcat",     re: /tomcat|coyote/i }
];

function detectFramework(body, headers) {
  for (const { name, test } of FRAMEWORK_PATTERNS) {
    try { if (test(body)) return name; } catch {}
  }
  const serverH = (headers.server || "") + " " + (headers["x-powered-by"] || "");
  for (const { name, re } of SERVER_HEADER_PATTERNS) {
    if (re.test(serverH)) return name;
  }
  return null;
}

function extractTitle(body) {
  const m = body.match(/<title[^>]*>([^<]{0,200})<\/title>/i);
  if (!m) return null;
  const decoded = m[1]
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
  return decoded.trim().replace(/\s+/g, " ");
}

async function sha1Hex(str) {
  const buf = new TextEncoder().encode(str);
  const digest = await crypto.subtle.digest("SHA-1", buf);
  return Array.from(new Uint8Array(digest))
    .map(b => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function hashTitle(title) {
  const normalized = title.toLowerCase().trim().replace(/\s+/g, " ");
  return "t:" + await sha1Hex(normalized);
}

// Identity is the page title. Precedence: tab title (rendered by Chrome) >
// HTML <title>. Servers without any title get a per-port anonymous id so
// they don't all collide on a single empty fingerprint.
export async function fingerprintResponse({ port, status, headers, body, overrideTitle }) {
  const trimmed = body && body.length > MAX_BODY_BYTES ? body.slice(0, MAX_BODY_BYTES) : (body || "");
  const framework = detectFramework(trimmed, headers);
  const htmlTitle = extractTitle(trimmed);
  const tabTitle = overrideTitle ? overrideTitle.trim().replace(/\s+/g, " ") : null;

  let title, titleSource, fpHash;
  if (tabTitle) {
    title = tabTitle;
    titleSource = "tab";
    fpHash = await hashTitle(tabTitle);
  } else if (htmlTitle) {
    title = htmlTitle;
    titleSource = "html";
    fpHash = await hashTitle(htmlTitle);
  } else {
    title = null;
    titleSource = null;
    fpHash = "anon:" + port;
  }

  // Alternate fingerprint we'd compute if the other source were used.
  // Stored as alias so a label set with the tab open keeps applying when
  // the tab is closed (and vice versa).
  let altFpHash = null;
  if (tabTitle && htmlTitle && tabTitle.toLowerCase() !== htmlTitle.toLowerCase()) {
    altFpHash = await hashTitle(htmlTitle);
  }

  return {
    fpHash,
    altFpHash,
    title,
    titleSource,
    htmlTitle,
    tabTitle,
    framework,
    serverHeader: headers.server || null,
    poweredBy: headers["x-powered-by"] || null,
    status
  };
}

export function headerSnapshot(res) {
  const out = {};
  res.headers.forEach((v, k) => { out[k.toLowerCase()] = v; });
  return out;
}

const HTML_RE = /<html|<!doctype|<body|<head/i;

export const SIGNATURES = [
  {
    id: "airtunes",
    label: "AirPlay / macOS Control Server",
    match: ({ headers }) => /AirTunes|AirPlay/i.test(headers.server || "")
  },
  {
    id: "macos-control-center",
    os: "mac",
    label: "Usually macOS Control Server",
    match: ({ port, status, body }) =>
      (port === 5000 || port === 7000) && status >= 400 && (body || "").length < 200
  },
  {
    id: "discord-rpc",
    label: "Discord RPC",
    match: ({ port, status, body }) =>
      port >= 6463 && port <= 6472 && status === 400 && (body || "").length < 200
  },
  {
    id: "chrome-cdp",
    label: "Chrome DevTools (CDP)",
    match: ({ body }) =>
      /Inspectable pages|webSocketDebuggerUrl|chrome-devtools-frontend/i.test(body || "")
  },
  {
    id: "express-stale",
    label: "Stale Express dev server",
    match: ({ body }) => /^Cannot GET \//i.test((body || "").trim())
  }
];

export function classifyHit(raw, fp, os) {
  for (const sig of SIGNATURES) {
    if (sig.os && sig.os !== os) continue;
    try {
      if (sig.match(raw)) {
        return { category: "system", systemLabel: sig.label };
      }
    } catch {}
  }

  const body = raw.body || "";
  const looksLikeHtml = HTML_RE.test(body);

  // 4xx/5xx is usually a control server / RPC endpoint, not a project.
  if (raw.status >= 400) return { category: "system", systemLabel: null };
  // Tiny non-HTML body with no framework hint → likely a system endpoint
  // (mDNS responder, healthcheck, etc.). A short JSON API from a real project
  // would normally still have a server header that pins down the framework.
  if (!looksLikeHtml && body.length < 200 && !fp.framework) {
    return { category: "system", systemLabel: null };
  }

  // Anything else (HTML, sizeable bodies, or anything with a known
  // framework) is treated as a project. SPAs frequently start with an
  // empty <title> and no recognizable framework footprint in the initial
  // HTML; gating on those would hide real dev servers. The offscreen probe
  // will pick up the post-JS title for SPAs after this.
  return { category: "project", systemLabel: null };
}
