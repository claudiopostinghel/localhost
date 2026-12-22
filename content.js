// Content script auto-injected into any page on http://localhost/* or
// http://127.0.0.1/*. Reports the current document.title to the extension
// runtime. The offscreen page uses this to capture the rendered (post-JS)
// title of dev servers that set their title dynamically (SPAs).
//
// `window.name` is set by offscreen.js when it creates the probe iframe; the
// "_li_probe_<port>" prefix marks the message as originating from a probe so
// that titles read from the user's own browsing tabs can be ignored.
(function () {
  const probeFlag = typeof window.name === "string" && window.name.startsWith("_li_probe_");

  function readFaviconUrl() {
    // Pick the highest-priority icon link Chrome would use for the tab.
    // rel~="icon" matches both rel="icon" and rel="shortcut icon".
    const links = document.querySelectorAll('link[rel~="icon"][href], link[rel="shortcut icon"][href], link[rel="apple-touch-icon"][href]');
    for (const link of links) {
      const href = link.getAttribute("href");
      if (!href) continue;
      try { return new URL(href, location.href).href; } catch {}
    }
    try { return new URL("/favicon.ico", location.href).href; } catch { return null; }
  }

  function send() {
    try {
      chrome.runtime.sendMessage({
        type: "page-title",
        url: location.href,
        title: document.title || "",
        probe: probeFlag
      }).catch(() => {});
    } catch {}
  }

  function sendFavicon() {
    const faviconUrl = readFaviconUrl();
    if (!faviconUrl) return;
    try {
      chrome.runtime.sendMessage({
        type: "page-favicon",
        url: location.href,
        faviconUrl,
        probe: probeFlag
      }).catch(() => {});
    } catch {}
  }

  send();
  sendFavicon();
  setTimeout(send, 400);
  setTimeout(() => { send(); sendFavicon(); }, 1200);
  setTimeout(() => { send(); sendFavicon(); }, 2500);

  // Catch async title changes from SPAs that update <title> after hydration.
  let titleEl = document.querySelector("title");
  const observe = () => {
    if (!titleEl) return;
    const obs = new MutationObserver(send);
    obs.observe(titleEl, { childList: true, characterData: true, subtree: true });
  };
  if (titleEl) {
    observe();
  } else if (document.head) {
    const headObs = new MutationObserver(() => {
      const t = document.querySelector("title");
      if (t && !titleEl) {
        titleEl = t;
        observe();
        send();
      }
    });
    headObs.observe(document.head, { childList: true });
  }
})();
