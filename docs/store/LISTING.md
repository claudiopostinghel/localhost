# Chrome Web Store listing

Everything the developer dashboard asks for, ready to paste. The images in this
folder are sized for the store; `docs/` is left out of the extension zip.

## Package

Build the zip from the repository root with the same exclusions as
`.github/workflows/publish.yml`:

```
zip -r localhost-inspector.zip . -x '.git/*' '.github/*' '.gitignore' 'LICENSE' 'README.md' '*.zip' 'node_modules/*' 'devel/*' 'docs/*' '.DS_Store' '*/.DS_Store'
```

## Store listing tab

**Name** (from the manifest): Localhost Inspector

**Summary** (from the manifest, 132 characters at most):

> A terminal-style new tab that lists every dev server running on localhost, with framework, port and real page title.

**Category**: Developer Tools · **Language**: English

**Description**:

```
Localhost Inspector turns your new tab into a live list of every dev server running on your machine.

Made for days spent on several projects at once. Open a new tab and you see what is running, on which port and with which framework, without hunting through terminal windows.

WHAT IT DOES
• Scans about 80 common development ports in under a second, then the 3000–9999 range. A full scan of ports 1024–65535 is one switch away.
• Then checks the common ports, and every port you used in the last 7 days, every second: servers you start there appear and the ones you stop drop out almost at once.
• Keeps the projects you used in the last 7 days as dimmed rows after their server stops.
• Reads the real page title, even for single-page apps that set it with JavaScript.
• Recognises the framework: Vite, Next.js, Nuxt, Astro, SvelteKit, Remix, Angular, Storybook, Flask, FastAPI, Express and more.
• Moves system endpoints (macOS Control Center, AirTunes, Discord, Chrome DevTools) into their own collapsed section.

KEYBOARD FIRST
↑↓ or j/k to move, enter to open, ⌘+enter to open a favorite in a new tab, l to relabel, a to archive, r to reorder, n to add a favorite. The legend at the bottom shows only the keys that apply to the selected row.

YOURS TO ARRANGE
• Labels follow the project, not the port, so they keep working when a server moves.
• Archive what you don't need, reorder the rest, pin favorite URLs above the list.

PRIVATE BY DESIGN
The extension sends its own requests only to localhost. It has no analytics, no account and no server of its own: everything it remembers stays in Chrome's local storage on your computer.

Open source (MIT): https://github.com/claudiopostinghel/localhost
Live demo: https://claudiopostinghel.com/resources/localhost/demo/
```

**Graphic assets**

| Field | File |
| --- | --- |
| Store icon (128×128) | `icons/icon128.png` |
| Screenshots (1280×800) | `docs/store/1-list.png` … `5-keys.png`, in this order |
| Small promo tile (440×280) | `docs/store/promo-small-440x280.png` |
| Marquee promo tile (1400×560) | `docs/store/promo-marquee-1400x560.png` |

**Additional fields**

| Field | Value |
| --- | --- |
| Official URL | none |
| Homepage URL | https://claudiopostinghel.com/resources/localhost/ |
| Support URL | https://github.com/claudiopostinghel/localhost/issues |
| Mature content | No |

## Privacy practices tab

**Single purpose**

> Replaces the new tab page with a list of the web servers running on the user's own computer (localhost), so developers can see and open them.

**Permission justifications**

| Permission | Justification |
| --- | --- |
| `storage` | Saves the user's labels, archived projects, custom order, favorite URLs, settings, the local projects it has seen (title, framework, port, icon) and a debug log of its own activity (last 800 entries, which the user can view, copy or clear), all in chrome.storage.local on the user's computer. |
| `offscreen` | Opens a hidden offscreen document that loads each local page in an iframe, so the extension can read the page title set by JavaScript in single-page apps. Only localhost pages are loaded. |
| Host permission `http://localhost/*`, `http://127.0.0.1/*` | Needed to find the servers: the extension requests http://localhost:PORT/ on development ports and reads the response to detect the framework and the title. 127.0.0.1 is included because many local servers redirect to it or bind only to it. The extension sends no request of its own to any other host. |
| Content script on localhost | Runs on localhost pages and reports the document title and favicon URL to the extension. The extension uses only the reports from its own hidden probe iframes and ignores the others. Nothing is sent outside the browser. |
| New tab override | The extension's single purpose is the new tab page that shows the local servers. |

**Remote code**: No, I am not using remote code. All JavaScript is in the package.

**Data usage**: none of the categories is collected. The extension reads titles and responses of pages served on localhost, but keeps them on the device and never transmits them. (To read a single-page app's title it renders the local page in a hidden frame; any fonts or scripts that page loads itself load as they would in a normal tab.)

Certifications to tick:

- I do not sell or transfer user data to third parties, outside of the approved use cases.
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- I do not use or transfer user data to determine creditworthiness or for lending purposes.

**Privacy policy URL**: https://claudiopostinghel.com/resources/localhost/privacy/

## Distribution tab

Free, public, all regions.
