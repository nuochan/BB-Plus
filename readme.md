<p align="center">
	<img src="public/icon/icon-128.png" alt="BB-Plus extension icon" width="128" height="128">
	<br>
	Mutes or blocks paid blue-check accounts on X.
</p>

# BB-Plus

<p align="center">
	<a href="https://github.com/nuochan/BB-Plus/actions/workflows/ci-main.yml"
		><img
			src="https://github.com/nuochan/BB-Plus/actions/workflows/ci-main.yml/badge.svg"
			alt="CI"
	/></a>
	<a href="https://github.com/nuochan/BB-Plus/releases"
		><img
			src="https://img.shields.io/github/v/release/nuochan/BB-Plus?label=release"
			alt="Latest release"
	/></a>
	<img src="https://img.shields.io/badge/license-MPL--2.0-blue" alt="License" />
</p>

BB-Plus is a maintained fork of [kheina-com/Blue-Blocker](https://github.com/kheina-com/Blue-Blocker),
previously published here as Blue Blocker Plus.
The upstream project has not been updated since June 2025 and its maintainer is not accepting
pull requests. X has changed both its client and its API since then. This fork restores blocking
on the current site, starts its own version line at 0.1.0, and adds tests and a build pipeline so
the next breakage is easier to find.

Licensed under the Mozilla Public License 2.0. See [LICENSE](LICENSE), the
[website](https://bb-plus.nuochen.dev/), and the
[privacy policy](https://bb-plus.nuochen.dev/privacy).

For support, email [bb-plus@nuochen.dev](mailto:bb-plus@nuochen.dev) or use the
[GitHub issue tracker](https://github.com/nuochan/BB-Plus/issues).

## What it does

The extension watches the X API responses that the page already loads, identifies
accounts with a paid blue checkmark (and options such as business verification,
promoted tweets, or disallowed words), and adds them to a local queue. A background
consumer mutes or blocks those accounts at a bounded pace. In the popup's
**Advanced** tab, **Action pacing** offers randomised gaps by default or a
fixed interval between 45 and 240 seconds. A saved setting applies when the
next wait is scheduled. The first eligible action can run immediately. Batch
rests and rate-limit cooldowns apply in both modes.

For large backlogs (**more than 100 eligible queued accounts** after deduplicating
and purging safelisted, recent 404, and already-handled entries), the **Advanced**
tab also provides an optional, high-risk **No-delay mode** behind a four-step
warning wizard. No-delay mode is strictly device-local and bound to the currently
approved X session; it never synchronises across devices. It uses a run-scoped
action choice (defaulting to **Mute**) without changing synced preferences,
automatically returns to safe pacing below 100 eligible accounts with a safe
cooldown, preserves existing wait timers, and disables immediately on HTTP 429,
401, 403, or transport failures.

**Switching X accounts** — Open BB-Plus on a signed-in X tab, check the
numeric account ID and choose **Allow and resume**. Refresh X after approval.
The extension requires a readable account cookie and matching CSRF header
and cookie. If it cannot verify these, delivery stays paused. On a detected
switch, approve the new account before resuming. Returning to an account
restores its own pending queue and unexpired history. One account is active
per browser profile. Use separate profiles for simultaneous logins.

Settings and safelists remain shared. Older entries without a known owner and
incoming requests from other extensions stay in a separate review section.
Recreate intended actions manually. Old History is read-only. Withdrawing
consent clears local records for all accounts. Queue and History refresh
every 60 seconds.

The queue retains an account until the result is recorded. If a request's
outcome is uncertain, the Queue page keeps the account available for review.
Check the account on X before retrying or removing it. A rate-limit delay
applies across all X tabs in the browser profile.

Use **Clear Queue** to remove queued entries for the selected account. A request
already in progress can finish and report its result. It will be removed from
the queue if X asks BB-Plus to retry it. Review any entry with an uncertain outcome.

The default action is a **mute**, not a block. Blocking is one toggle away in the
popup; muting is the safer starting point because it is easier to reverse and does
not make the account mutually invisible.

By default, accounts you follow, accounts that follow you, legacy-verified accounts,
government-verified accounts, affiliated organisations, and accounts above the
follower threshold are spared. Every option is configurable from the extension popup.

The legacy-verified check uses a fixed snapshot of accounts that held legacy
verification on **4 April 2023**. X ended legacy verification in 2023, so the list is
not updated and that is expected; there are no new legacy accounts to add. Accounts
that later lost verification may remain on the snapshot. Turn
**skip legacy verified users** off for indiscriminate muting.

The queue and block history live in IndexedDB. Block History identifies newer
mutes, blocks and reversals by action. Older entries without an action type use
the labels **handled** and **action reversed**. The toolbar count is also stored
locally and can be matched to retained records from Block History. Preferences
and the manual safelist use browser sync. History expires after 30 days or can be
cleared from the History page. To pause X processing and clear local BB-Plus data,
open **General → Privacy**, choose **Review or withdraw consent**, and confirm
withdrawal. See the [privacy policy](privacy.md) for requests, optional integrations,
and public list downloads.

## Make X Great Again lists

BB-Plus can read the public v1 snapshots published by
[Make X Great Again](https://github.com/foru17/make-x-great-again):

-   **`blacklist/v1.json`** queues accounts for blocking or muting. BB-Plus keeps
    the X numeric ID and records the verdict, confidence, and first reasons as the
    queue reason. BB-Plus skips entries without a valid positive numeric X ID,
    duplicate IDs, accounts already queued or on either safelist, accounts already
    handled with the same action in Block History, accounts marked unavailable in
    Block History in the past seven days, and handles mapped to multiple distinct
    numeric IDs (flagged for manual review). The preview shows the first ten
    eligible candidates in rank order and reports when the loaded list falls short.
    Each MXGA batch joins the end of Block Queue in that order. Queue rows show
    pending positions and recorded reasons, including MXGA verdicts and confidence
    when available.
-   **`whitelist/v1.json`** adds accounts to a local safelist. They are never
    blocked, and matching entries are removed from the queue.

Download a snapshot from the
[data-mirror branch](https://github.com/foru17/make-x-great-again/tree/data-mirror/data),
or use the page's **fetch blacklist** and **fetch whitelist** buttons to pull the
latest lists directly from MXGA's public API (bounded to 500 blacklist and 2,000
whitelist entries; the full list is far too large for a browser import). The page
is under the popup's **Advanced** tab, next to the safelist tools and the
block queue importer.

The manual safelist accepts JSON and comma-separated CSV, including quoted values.
The Block Queue importer accepts multiple JSON files and reports each malformed file
separately.

Importing is either a file you choose or an explicit fetch from `x.zuoluo.tv`;
the request carries no account data and BB-Plus bundles no MXGA code or data.
Fetched and imported data remains subject to MXGA's own AGPL-3.0 terms. Only the
v1 snapshot and the public API shapes are read; the sharded CDN format is not
imported. Safe pacing means a large import takes hours or days, so start with a
small limit and review the queue page. Keep an x.com tab open: the queue is
consumed there.

### Exporting BB-Plus blocks to MXGA

The same page exports your blocked history in MXGA's `mxga-backup` v1 format.
MXGA's backup importer accepts the `data.hidden` section as locally hidden
accounts. Each record keeps the BB-Plus reason and date; a spam verdict is
included only when the block originally came from an imported MXGA blacklist
entry. Ticking **include accounts still waiting in the queue** also exports
accounts that BB-Plus has not blocked yet.

## Changes in BB-Plus 0.1.0

-   Restored blocking on Chromium 146+ and current Firefox builds. Chromium now exposes
    a partial `browser` global, which previously hid `chrome.action` and crashed the
    service worker.
-   Restored parsing after X moved timeline traffic from `XMLHttpRequest` to `fetch()`.
    Both transports are intercepted now, and the request headers needed for blocking
    are captured from either one.
-   Made parsing tolerant of X's new user schema. Display names and handles are read
    from `core`, verification from `verification` and the top-level flag, follower
    counts from `relationship_counts`, and relationship flags from
    `relationship_perspectives`, with the old `legacy` locations kept as fallbacks.
    This also fixes the "skip accounts over N followers" option, which had silently
    stopped working when `legacy.followers_count` disappeared.
-   Added a shape-based parser that finds timeline entries without relying on a fixed
    GraphQL operation name or JSON path. Unknown timeline operations fall back to it
    instead of raising an error toast.
-   Fixed several latent bugs: unbound cache-clear timers, a duplicated block request
    fired from the retry handler, and a Firefox consent check that was always truthy.
-   Added unit tests (Node's built-in test runner, no extra dependencies) and a CI
    workflow that typechecks, tests, and builds the extension.
-   Rebranded as BB-Plus with a new icon set and store-ready manifest metadata.
-   Gave the Firefox package a unique extension ID and the AMO data-collection
    declaration.
-   Added a hosted privacy policy and a complete store submission pack.

## Install

Install BB-Plus from your browser's extension store (or visit [bb-plus.nuochen.dev](https://bb-plus.nuochen.dev/)):

- [Chrome Web Store](https://chromewebstore.google.com/detail/bb-plus/ifjmkfhiinealfiffokjfepkglejgdej) (Chrome and Chromium browsers)
- [Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/bb-plus/jagmgmheddjbgdkeaganpehmohbihemd) (Microsoft Edge)
- [Firefox Add-ons (AMO)](https://addons.mozilla.org/firefox/addon/bb-plus/) (Firefox)

## Install from a release

Download the Chromium or Firefox ZIP from the
[Releases page](https://github.com/nuochan/BB-Plus/releases).

- Chrome and Edge use the same Chromium ZIP. Extract it, then select the extracted
  folder with **Load unpacked** on the browser's extensions page. For older
  releases, either the Chrome or Edge ZIP works in both browsers.
- In Firefox, select the Firefox ZIP with **Load Temporary Add-on** in
  `about:debugging#/runtime/this-firefox`.

Safari builds are paused through `1.0.0`. The experimental unsigned Safari ZIP remains
available on the [`0.8.0` release](https://github.com/nuochan/BB-Plus/releases/tag/v0.8.0).

## Install from source

Requirements: Node.js >= 22.18 and npm.

```shell
git clone https://github.com/nuochan/BB-Plus.git
cd BB-Plus
npm install
npm run build
```

### Chrome and Edge

1. Run `npm run build`.
2. Open `chrome://extensions` (or `edge://extensions`).
3. Enable **Developer mode**.
4. Choose **Load unpacked** and select the `build` directory.

### Firefox

Firefox needs the Manifest V2 conversion performed by the makefile, which requires
Firefox 142 or later, plus `jq` and `zip` to be installed.

```shell
npm run build
make firefox
```

Then open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and
select `build/manifest.json`.

The Firefox add-on is temporary: it is removed when the browser closes. Reload it with
the same steps after a restart.

### Safari (experimental download and source build)

Safari uses the same Manifest V3 build. Requirements: macOS with Xcode 15 or later and
Safari 17 or later.

1. Run `npm run build`.
2. Run `xcrun safari-web-extension-converter ./build` and follow the prompts.
3. Open the generated project in Xcode and run the app.
4. In Safari, open **Settings > Extensions**, enable **BB-Plus**, and while
   testing allow unsigned extensions from the **Develop** menu if Safari asks.

For the experimental `0.8.0` Safari build, download `bb-plus-safari-macos-unsigned-0.8.0.zip`
from the `0.8.0` release, extract the app and try launching it on macOS. In Safari 17 or
later, enable web developer features in Settings > Advanced, then use Settings >
Developer > Allow unsigned extensions for beta testing. Safari resets that option
when it quits. See [Apple's testing instructions](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension).
The app is unsigned and not notarized, and macOS may refuse to launch it. Safari
runtime validation is deferred until after `1.0.0`.

## Development

```shell
npm install
npm run dev        # Vite dev server
npm run typecheck  # TypeScript only
npm test           # Node-native unit tests
npm run build      # production build in build/
```

The tests cover the schema accessors, the shape-based traversal, and URL matching.
They run directly on TypeScript through Node's built-in type stripping, so no test
framework is installed.

Project layout:

-   `src/injected` - page-context fetch and XHR hooks; forwards matching responses.
-   `src/content` - listens for those events, routes by operation, runs the parsers.
-   `src/parsers` - path-based parsers plus the shape-based fallback.
-   `src/shared.ts` - block decisions, queueing, toasts.
-   `src/background` - queue consumer, IndexedDB, toolbar state.
-   `src/pages` and `src/popup` - options, queue, history, safelist and integrations UI.

## Store listings

BB-Plus is published on the [Chrome Web Store](https://chromewebstore.google.com/detail/bb-plus/ifjmkfhiinealfiffokjfepkglejgdej),
[Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/bb-plus/jagmgmheddjbgdkeaganpehmohbihemd), and
[Firefox Add-ons](https://addons.mozilla.org/firefox/addon/bb-plus/). The submission pack in
[`store/README.md`](store/README.md) records the store identifiers, listing copy, permission
justifications, Chrome privacy-practice answers, Firefox AMO declaration, screenshot
checklist, and release checklist.

## Roadmap

- Improve database and queue reliability, import/export correctness, and parser resilience.
- Revisit Safari CI, packaging, runtime validation and App Store distribution after `1.0.0`.

## Notes and limitations

-   Muting or blocking requires a logged-in X session. The extension reuses the page's
    own credentials and CSRF token; it never asks for a password.
-   Open **Advanced → Third-party integrations → Manage integrations** to configure
    integrations. They are off by default and require accepting a versioned warning.
    Revoking consent disables all integrations.
-   X changes its private API frequently. The shape-based fallback is designed to keep
    working through renames, but a change to the user object itself may still need a
    code update. If either action stops, open **Diagnostic report** from Block Queue or
    Block History while the problem is visible. You can decline without affecting
    the extension. To generate one local snapshot, choose **I agree — generate once**.
    Review it before using **Copy report** and optionally paste it into a GitHub
    issue. Public issues are visible to everyone. Never include raw console logs,
    cookies, request headers or X account details. **Discard report** clears the
    preview. Copies on the clipboard or in an issue remain there.
-   Automated blocking can be rate-limited or flagged by X. BB-Plus spaces
    requests and applies a cooldown when X returns HTTP 429.
-   The extension does not collect analytics, and no data leaves the browser except the
    requests the extension makes to X itself.

## Credits

Original project: [kheina-com/Blue-Blocker](https://github.com/kheina-com/Blue-Blocker)
by kheina and contributors. The legacy-verified list comes from
[travisbrown's public gist](https://gist.github.com/travisbrown/b50d6745298cccd6b1f4697e4ec22103).

Ideas and fixes adapted into BB-Plus, with thanks:

-   **rougetimelord** — parser fixes and the Grok-rule idea (upstream PR #412).
-   **cancerdoc389** — fetch interception, schema accessors, the queue-wedge fix, and the randomised pacing model.
-   **isowkii** — shape-based parsing.
-   **solusops** — silent mode.
-   **alcayaga** — Safari packaging (upstream PR #430).
-   **foru17 and the MXGA contributors** — the public v1 list format that the importer reads.
