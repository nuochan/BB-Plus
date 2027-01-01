# CHANGELOG

```txt
Summary
	1. document grouping follow 'SemVer2.0' protocol
	2. use 'PATCH' as a minimum granularity
	3. use concise descriptions
	4. type: feat \ fix \ update \ perf \ remove \ docs \ chore
	5. version timestamp follow the yyyy.MM.dd format
```

# v1.4.0 [2027.01.01]

-   feat: isolate local Block Queue, delivery leases, and Block History per approved X account (`twid` + `ct0`), keeping legacy Queue/History and third-party integration requests under read-only manual review and surfacing account-approval state across popup, Queue, History, and Diagnostics
-   feat: deduplicate MXGA file and live imports by canonical numeric X user ID, flag conflicting handles linked to distinct IDs for manual review without merging them, align preview and import counts, and share token-safe queue auto-purge across import and pacing flows
-   feat: add an optional, warning-gated, device-local no-delay action pacing mode behind a four-step popup wizard when eligible queued accounts exceed 100, with run-scoped mute or block selection, persistent active warning banner, automatic reversion below 100 with safe turn-off cooldown, owed-pause retention, HTTP 429/401/403 and transport circuit breakers, and bounded Diagnostics reporting
-   docs: update the README, store listing notes, and English and Simplified Chinese privacy policies for per-account isolation and local no-delay pacing, and update documentation site release labels to `v1.4.0`

# v1.3.0 [2026.12.28]

-   feat: add an optional local Diagnostic report page linked from Block Queue and Block History with per-report consent, local preview, live locale switching, and copy/discard controls
-   docs: document optional local diagnostic reports in the English and Simplified Chinese privacy policies and README
-   chore: deploy the static documentation site through a gated Cloudflare Worker workflow with live asset verification

# v1.2.0 [2026.12.25]

-   feat: show live queue processing status with countdowns and session readiness across the popup, Block Queue, and Block History
-   feat: refresh Block Queue and Block History in place every 60 seconds without interrupting active controls
-   update: start the first eligible block or mute immediately without the initial startup delay, and persist pacing deadlines and burst/session counters across tabs and restarts
-   fix: keep intercepted XHR metadata in a private WeakMap so competing page scripts cannot overwrite BB-Plus request tracking
-   fix: report HTTP 404 responses as request failures without inferring account deletion, and show X user IDs when multiple History records share a handle
-   docs: require browser and BB-Plus version fields in the bug report template and document Chrome Web Store and Edge Partner Center dashboard limits

# v1.1.3 [2026.12.22]

-   fix: pin English Block History time formatting to the `'en'` locale
-   fix: align consent-page uninstall with the popup confirmation dialog and cancel/error feedback
-   fix: guard optional `social_context` and `globalObjects.users` fields in legacy search and timeline parsers
-   fix: decrement the pacing burst counter only on recorded actions and clear pending burst rest on session cap
-   fix: assign unique DOM IDs on the Integrations page and skip blank extension IDs when saving
-   remove: delete unused `src/models/block_queue.ts`

# v1.1.2 [2026.12.14]

-   fix: point the English Data Collection Disclosure privacy policy link to `bb-plus.nuochen.dev/privacy`

# v1.1.1 [2026.12.14]

-   fix: lock the toolbar popup behind a consent prompt when startup consent is missing or withdrawn, with a confirmed uninstall option and localized messaging
-   update: replace the inline popup counter line with explicit History and Queue pill links

# v1.1.0 [2026.12.14]

-   feat: add Simplified Chinese (`zh-Hans`) localization across all extension pages, toasts, and manifest descriptions, with an in-popup Auto / English / 简体中文 language switcher

# v1.0.3 [2026.12.11]

-   fix: wait for a newly created release draft and use the BB-Plus release title

# v1.0.2 [2026.12.10]

-   chore: align `.nvmrc` with Node 24, remove unused `yarn.lock`, `node-jq`, and direct `rollup`, and upgrade Vite and `@crxjs/vite-plugin`

# v1.0.1 [2026.12.05]

-   fix: include BB-Plus in automatically generated GitHub release titles

# v1.0.0 [2026.12.05]

-   feat: publish checked browser ZIPs automatically from signed version tags
-   fix: show the unpadded version and align bottom spacing across popup tabs
-   docs: clarify Chrome Web Store disclosure of X account identifiers

# v0.9.2 [2026.12.05]

-   fix: append ranked MXGA imports behind accounts already in Block Queue
-   update: move privacy controls to General and tighten popup spacing

# v0.9.1 [2026.12.05]

-   update: move third-party integrations to Advanced
-   update: show pending positions and recorded reasons in Block Queue
-   update: preview the first ten ranked candidates before queueing an MXGA import

# v0.9.0 [2026.12.05]

-   fix: preserve the ranked account order within each Queue import
-   fix: recover interrupted delivery and retry saved toolbar counts after storage or worker failures
-   fix: distinguish mutes, blocks, and reversals in History
-   feat: clear pending Queue entries and clear local data on confirmed consent withdrawal
-   update: improve Queue and consent page spacing and pause automated Safari builds through 1.0.0

# v0.8.9 [2026.12.04]

-   fix: improve spacing on the consent disclosure and withdrawal confirmation

# v0.8.8 [2026.12.04]

-   fix: distinguish mutes, blocks, and their reversals in Block History

# v0.8.7 [2026.12.04]

-   fix: resume queue delivery after a connection interruption while retaining the affected account for review
-   fix: retry toolbar counter writes without counting entries twice after matching History
-   fix: Undo the original action when settings change and handle expired History or missing notifications

# v0.8.6 [2026.12.04]

-   test: supply the withdrawal confirmation in the headless Edge WebDriver check

# v0.8.5 [2026.12.04]

-   feat: clear local BB-Plus data after confirming consent withdrawal

# v0.8.4 [2026.12.04]

-   feat: clear queued accounts in one operation while preserving in-progress results

# v0.8.3 [2026.12.04]

-   fix: align Block Queue action buttons across rows and wrap long account names

# v0.8.2 [2026.12.04]

-   docs: add the BB-Plus support email to the project website and listing guidance

# v0.8.1 [2026.12.04]

-   chore: pause Safari CI and release packaging through v1.0.0

# v0.8.0 [2026.12.04]

-   fix: fill MXGA blacklist previews from eligible entries and skip accounts recently marked unavailable in local History
-   fix: validate Queue and safelist imports, report rejected files and preserve overlapping safelist updates
-   update: explain startup delay, pacing and cooldowns on the Block Queue page
-   fix: make the Match History count button update the toolbar count

# v0.7.0 [2026.12.03]

-   update: give the Block History summary, controls and account cards more space at narrow widths
-   update: distribute a shared Chromium ZIP for Chrome and Microsoft Edge alongside the Firefox ZIP

# v0.6.0 [2026.12.03]

-   fix: require acceptance of the current disclosure before X processing, support withdrawal, and disable private-window access
-   feat: clear Block History on demand and automatically expire records after 30 days
-   fix: keep captured request headers in the current X tab and send only the account fields required by supported integrations
-   docs: update the privacy policy, Firefox data declarations and post-merge browser acceptance
-   update: centre the consent disclosure list and display the commit version with two digits

# v0.5.4 [2026.12.03]

-   update: display the commit version with two digits in the popup
-   docs: run manual browser acceptance on the published GitHub release packages

# v0.5.3 [2026.12.03]

-   fix: centre the consent disclosure list and keep its bullets aligned at narrow widths

# v0.5.2 [2026.12.03]

-   docs: describe the privacy controls and align the Firefox data declarations with the extension's data flows

# v0.5.1 [2026.12.03]

-   fix: gate X processing and the legacy list behind the current disclosure, support withdrawal, and disable private-window access
-   feat: clear History on demand and expire records after 30 days
-   fix: keep X request credentials in tab memory and limit the account data sent to integrations

# v0.5.0 [2026.12.03]

-   fix: start the queue consumer only after startup consent, so a queue wake cannot claim a row before the disclosure page is accepted

# v0.4.0 [2026.12.02]

-   chore: merge the timeline extraction and durable queue delivery series (v0.3.0 to v0.3.3)

# v0.3.3 [2026.12.02]

-   feat: add an Advanced tab with fixed and randomized action pacing and links to the import controls

# v0.3.2 [2026.12.02]

-   update: improve the layout of MXGA lists and the third-party integration warning

# v0.3.1 [2026.12.02]

-   fix: process reply modules after the first usable timeline entry
-   fix: wake idle queue consumers after imports and wait for the legacy verification snapshot
-   update: display the commit version with four digits in the popup

# v0.3.0 [2026.12.02]

-   fix: extract TimelineUser accounts and fall back when a timeline yields no usable users
-   fix: retain queued actions until History is recorded, hold uncertain outcomes for review, and share cooldown across tabs

# v0.2.5 [2026.12.02]

-   chore: verify live MXGA list previews, synthetic blacklist and safelist imports, and MXGA backup export
-   chore: verify the Grok rule and silent mode in Edge with simulated X responses

# v0.2.0 [2026.12.01]

-   fix: wait for IndexedDB initialization before queue and history operations; allow connection retry after initialization failures (#18)
-   fix: serialize legacy queue migration, preserve malformed entries, handle historical numeric keys and duplicates, and clear migrated local storage only after the destination transaction succeeds (#18)
-   fix: update the popup queue count from the database when the legacy queue changes, including after migration (#18)
-   chore: add Chromium queue/database regression tests for startup, migration transaction failure and retry, and historical queue keys (#18)
-   docs: align History descriptions in privacy and marketplace materials with the actual interface (#18)

# v0.1.5 [2026.12.01]

-   update: replace the BB+ lettering icon with a blue verification badge crossed by a red prohibition sign, including grayscale paused and website variants
-   fix: gate X interception and queue processing on startup consent; restrict consent acceptance to the extension disclosure page
-   fix: validate incoming integration requests and require current consent and explicit receive permissions; persist new integrations as disabled
-   fix: restrict locally captured request headers, retain the CSRF fallback, and clear captured headers on block/mute authentication failure
-   docs: clarify browser sync storage and privacy disclosures; display the current extension icon in the README
-   chore: add browser smoke tests for Chromium, Edge and Firefox, plus unsigned macOS Safari build verification and package checks
-   chore: consolidate CI, share one tested build, pin action SHAs, and use workflow-based CodeQL for JavaScript/TypeScript and GitHub Actions

# v0.1.0 [2026.11.30]

-   fix: detect the WebExtension namespace per API, so Chromium 146+ (which exposes a partial `browser` global) no longer loses `chrome.action` and crashes the service worker (#427)
-   fix: read blue verification, relationship flags and follower counts from the current user schema (`core`, `verification`, `relationship_perspectives`, `relationship_counts`), with legacy fallbacks (#437)
-   fix: intercept `fetch()` as well as `XMLHttpRequest`; x.com moved timeline traffic to fetch, so responses were never parsed
-   fix: locate timeline entries by shape when the GraphQL operation or the `instructions` path changes; unknown timeline operations no longer raise an error toast
-   fix: handle promoted-tweet advertisers, `TweetWithVisibilityResults`, and `UserByScreenName` responses
-   fix: bind the block-cache clear timers (the unbound methods threw on every interval) and remove a duplicated block request fired from the retry handler
-   fix: honour the Firefox consent state on startup; `canLoad` was tested as an object and was therefore always truthy
-   feat: opt-in silent mode that hides every toast, including errors (idea from solusops' fork)
-   feat: opt-in block reason for accounts that mention `@grok`, reading text from `note_tweet`, `legacy.full_text`, and wrapped results (idea from upstream PR #412 by rougetimelord; rewritten for the current schema)
-   feat: bounded randomised block pacing with bursts, rests, a session cap, rate-limit back-off, and a lease-based cross-tab lock; the fixed block-interval setting is removed (model adapted from cancerdoc389's `feat/humanise-block-pacing` branch)
-   change: default to muting instead of blocking; blocking remains a one-toggle option
-   feat: fetch the latest MXGA blacklist or whitelist from its public API in the MXGA lists page, in addition to file import; the fetch is bounded to 500 blacklist and 2,000 whitelist entries
-   update: the default follower-skip threshold is now 500, so new installs spare accounts above 500 followers unless the threshold is changed
-   feat: import Make X Great Again v1 snapshots; blacklist entries queue with their verdict and reasons, whitelist entries become a local safelist that outranks every blocking rule (data format by foru17/MXGA)
-   feat: export BB-Plus block history as an MXGA `mxga-backup` v1 file for MXGA's backup importer, preserving reasons without inventing spam verdicts
-   feat: Safari build path using the same MV3 output and Xcode's converter, plus promise-namespace detection for Safari (idea from upstream PR #430 by alcayaga)
-   fix: reject an empty or non-numeric follower threshold instead of storing `NaN` and silently disabling the option
-   fix: ignore community cards and the inline tweet composer, and stop on tweet tombstones instead of reporting parse errors (from upstream PR #412)
-   fix: read quote-tweet authors through the `tweet.core` wrapper, so the skip-following-quotes check works on wrapped results
-   fix: settle the queue-consumer promise after a recoverable queue read error; it could previously stay pending until a page reload
-   perf: install the page hooks at `document_start` and create the toast container once `<body>` exists
-   chore: add Node-native unit tests for schema accessors, shape traversal and URL matching
-   chore: replace the upstream CI with a typecheck/test/build job and remove upstream store-publishing automation
-   chore: start BB-Plus versioning at 0.1.0 and require Node >= 22.18 for the test runner
-   docs: note that the legacy-verified skip uses a fixed 4 April 2023 snapshot
-   feat: add a "skip government-verified accounts" option, enabled by default; turning it off treats Government verification as blockable
-   feat: gate third-party integrations behind a blocking, versioned warning; migrated Soupcan settings start disabled (includes a revoke control)
-   chore: rebrand the extension as BB-Plus with a new icon set and store-ready manifest metadata
-   chore: give the Firefox package a unique gecko ID and the AMO data-collection declaration
-   docs: add a hosted privacy policy and a complete store submission pack
-   fix: regenerate `package-lock.json` so `npm ci` installs esbuild's platform optional packages on Linux CI

# v0.3.4 [2023.07.04]

-   feat: show alert when user is logged out
-   patch: write to history when block fails due to account deletion
-   fix: retry after db failure
-   fix: errors not surfacing during db transactions
-   chore: add typedefs to all messages
-   chore: display variance in popup

# v0.3.3 [2023.07.01]

-   feat: track block history, click blocked number in context menu to access (#63)
-   feat: added safelist control buttons: import, export, clear
-   feat: import block lists into queue via json files (#145)
-   feat: added close button to all popups (#68)
-   feat: auto-safelist unblocked users (#136)
-   update: popups can now be placed in any corner of the screen (#68)
-   fix: skip legacy verified error recovery
-   chore: make toasts slightly slimmer
-   chore: more and better header assignment
-   chore: add entropy to block interval

# v0.3.2 [2023.06.28]

-   fix: chrome prior to version 109
-   fix: stop parsing twitter error responses when sent using status 200
-   fix: stop blocking automated accounts (those clearly labelled as such by twitter)
-   fix: better error handling in blocking logic, wrap legacy verified logic to prevent deadlocks when db doesn't start
-   chore: remove some unneeded debug logs

# v0.3.1 [2023.06.27]

-   feat: overhaul popup menu to have new quickmenu for quick changes and an advanced tab for full options list (#141)
-   remove: management permissions requirement in manifest (#155)
-   chore: update integration logic to send test message instead of using management api
-   feat: block users promoting tweets (#5)

## v0.3.0 [2023.06.26]

-   chore: migrate to create-chrome-ext with typescript
-   chore: also check profile shape to detect nft avatars (#130)
-   feat: use travis brown's verified db to check legacy verifications (#134)
-   feat: integration with soupcan (#139)
-   fix: queue locking and overly fast blocking (#66)
-   fix: critical point logic in queue and counter new generate ref ids per lock
-   fix: ignore error responses from twitter (#142)
-   perf: change user object in queue to be slimmer
