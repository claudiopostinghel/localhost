# Localhost Inspector

A Chrome extension that turns your new-tab page into a live, terminal-style list of every dev server running on `localhost`.

![Localhost Inspector: a terminal-style new tab listing the dev servers running on localhost, with framework and port](docs/screenshot.png)

Made for days spent on several projects at once. Open a new tab and the extension scans the common development ports, identifies the framework behind each server (Vite, Next.js, Astro, SvelteKit, Flask, Storybook, …), reads the real page title, and shows everything as a list you can drive from the keyboard.

**[Add it from the Chrome Web Store](https://chromewebstore.google.com/detail/localhost-inspector/ekmgkpmlohjmccnbjkabnlnihmoapogp)**, or **[try the live demo](https://claudiopostinghel.com/resources/localhost/demo/)** first in your browser: the real new-tab page with simulated servers that start and stop. More on the [project page](https://claudiopostinghel.com/resources/localhost/).

## Features

- **Initial multi-tier scan** on every new tab: tier 1 (~80 curated dev ports, done in well under a second), tier 2 (`3000–9999`, automatic) and tier 3 (`1024–65535`, opt-in from `settings` → `full scan`).
- **Live watch**: after the initial scan, the extension re-scans tier 1 and every port used in the last 7 days **every second**. New servers appear within ~1 s of coming online, and servers that stop responding disappear just as fast. The status line switches to `live · N found`.
- **Offline memory**: projects seen in the last 7 days stay in the list, dimmed, after their server stops, so you can see at a glance what is running and what is not.
- **IPv4 and IPv6 loopback**: probes go through `localhost`, so the extension picks up both classic `127.0.0.1` servers (Flask, `python -m http.server`, …) and IPv6-only ones (Vite's default `[::1]` bind, modern Node runtimes).
- **SPA-aware titles**: a hidden offscreen iframe renders each candidate page, so JS-set titles (React, Vue, Svelte, …) are captured, not just the initial HTML `<title>`.
- **Slow retry for SPA data**: ports that haven't yet produced a post-hydration title are re-probed every ~20 s until the data lands, so slow-hydrating SPAs don't stay `Untitled` and fast dev servers aren't hammered.
- **Framework detection** from response bodies (`/@vite/client`, `__NEXT_DATA__`, `astro-island`, …) and server headers (Werkzeug, Uvicorn, Gunicorn, Express, nginx, …).
- **System-port classification**: macOS Control Center, AirTunes, Discord RPC, Chrome DevTools and other non-project endpoints are tucked into a collapsed `system / empty ports` section, so they don't clutter the main list.
- **Keyboard first**: `↑↓` (or `j`/`k`) to move, `enter` to open, `⌘+enter` for a new tab. The legend at the bottom adapts to the selected row and shows only the keys that apply.
- **Custom labels**: relabel any server with the `l` key. Labels are keyed on the page title, so they keep matching across port numbers and across HTML-vs-rendered title swaps.
- **Archive**: hide noisy or long-lived servers from the main list with the `a` key. Archived servers go into a collapsed `archive (N)` section and stay archived across port changes. Press `a` again on an archived row to restore it.
- **Reorder**: press `r` to enter reorder mode, `↑↓` (or `j`/`k`) to move the highlighted project, `enter` to save, `esc` to cancel. Newly discovered projects are appended below the custom order. Running servers always sit above offline ones: the custom order applies inside each group.
- **Favorites**: pin any URL above the localhost list. When there are none, an `+ Add Favorite` row asks for a URL (the scheme is added if missing). Press `n` on a favorite to add another right below it. Per-row keys: `enter` to open, `⌘+enter` for a new tab, `l` to rename, `a` to archive, `r` to reorder, `del` in two steps (first clears the label, then deletes the favorite).
- **Settings**: the `settings` row has inline switches for `decorations` (the `$ localhost --scan …` status line and progress bar), `table header` (the `name framework port` header) and `full scan`. They persist across sessions.
- **Debug log**: an expandable `debug log (N)` panel below the window records what the new tab can observe: `console.*` output, unhandled errors, every message exchanged with the service worker and the worker's own diagnostic lines. Entries are timestamped and kept in a ring buffer (~800 entries) in `chrome.storage.local`. Use **copy all** to attach the log to a bug report and **clear** to reset it.

## Install

Install it from the [Chrome Web Store](https://chromewebstore.google.com/detail/localhost-inspector/ekmgkpmlohjmccnbjkabnlnihmoapogp), then open a new tab.

To run it from the source instead, load it unpacked:

1. Open `chrome://extensions`.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select this folder.
4. Open a new tab.

## How it works

| File | Role |
| --- | --- |
| `manifest.json` | Manifest V3 declaration. Overrides `chrome_url_overrides.newtab` to point to `newtab.html`. |
| `background.js` | Service worker. Runs the initial multi-tier scan, then the **watch loop** that re-scans tier 1 and the recent ports every second (with hit dedupe and disappearance detection), and the **slow retry** that re-probes project ports still missing a rendered title every ~20 s. Probes each port via `http://localhost:PORT/` (IPv4 and IPv6), fingerprints responses, manages the offscreen document and persists labels. |
| `newtab.html` / `newtab.js` / `newtab.css` | The new-tab page: the terminal-style list. Streams hits from the background worker, removes rows on `ports-disappeared`, and handles keyboard navigation, labels, archive, reorder, favorites and settings. |
| `ports.js` | The three-tier port list (curated → 3000–9999 → 1024–65535). |
| `fingerprint.js` | Title extraction, framework detection, system-port signatures and SHA-1 hashing for the project identity. |
| `storage.js` | `chrome.storage.local` wrapper: labels, archived projects, custom order, favorites, seen projects (title cache), settings and the debug log. `getRecentPorts(days = 7)` feeds the watch loop. |
| `content.js` | Content script injected into `localhost`/`127.0.0.1` pages; reports `document.title` and the favicon URL back to the extension. Only acts on probe iframes (marked by `window.name = "_li_probe_<port>"`). |
| `offscreen.html` / `offscreen.js` | Offscreen document hosting the hidden iframes. Renders each candidate port to capture the post-hydration title, then forwards it to the service worker. |

### Identity, labels and archive

A project's identity is its **page title**, hashed with SHA-1 (prefix `t:`). When you label a server, the label is saved under that hash and under its alias (the title before or after JS hydration), so it keeps applying when the same project runs on a different port or its title comes from a different source. Ports without any title get a per-port anonymous id (`anon:PORT`) so they don't collide. The archive uses the same alias-aware identity, so a server you hide once stays hidden across port changes and title swaps.

The custom order is stored in `chrome.storage.local` under `customOrder` as an array of `t:` hashes (anonymous ports are skipped, since they have no stable identity). Projects whose hash isn't in the array are appended below the custom block, newest first. The list is then split so that active projects come first and offline ones follow, each group keeping that relative order.

## Permissions

| Permission | Why |
| --- | --- |
| `storage` | Persist labels, archive, order, favorites, the seen-projects cache and settings. |
| `offscreen` | Run the hidden DOM that renders SPA pages so their post-hydration title can be read. |
| host `http://localhost/*` and `http://127.0.0.1/*` | Probe local dev servers and inject the content script that reports their title. |

The extension itself never makes network requests outside `localhost`/`127.0.0.1` (the hidden frame that reads SPA titles renders your local page, so whatever that page loads on its own loads as in a normal tab), and everything it remembers stays in `chrome.storage.local`. Full text: [privacy policy](https://claudiopostinghel.com/resources/localhost/privacy/).

The store listing, its images and the answers to the privacy questions are in [`docs/store/`](docs/store/LISTING.md).

## Development

The new-tab page polls the service worker every 1.5 s for a `bootId`. When the worker restarts (for example after a reload from `chrome://extensions`), the new id triggers a `location.reload()` of every open new tab: hit **Reload** on the extension after editing and the open tabs refresh themselves.

The watch loop keeps the MV3 service worker alive for the whole new-tab session through the long-lived `chrome.runtime.Port` opened by `newtab.js`, so no alarm or keep-alive timer is needed. When the last new tab closes, the port disconnects and the watch loop stops.

### Iterating on the UI without reloading the extension

The `devel/` mock runs the real `newtab.css` and `newtab.js` against a stubbed `chrome.*` API with seeded placeholder data, so edits reload in the browser without going through `chrome://extensions`:

```
python3 -m http.server 8765
# then open http://localhost:8765/devel/
```

`devel/chrome-stub.js` polyfills `chrome.runtime.connect` (with a simulated tier 1 → tier 2 → watch sequence), `chrome.runtime.sendMessage` and `chrome.storage.local` (persisted to `localStorage["devel-storage"]`, so labels, archive and order survive a reload). The page polls the source files with `HEAD` requests and reloads when one changes.

## License

[MIT](./LICENSE)
