# BB-Plus Privacy Policy

Last updated: 1 January 2027.

BB-Plus is an unofficial, open-source fork of
[Blue Blocker](https://github.com/kheina-com/Blue-Blocker). It is not affiliated with
X Corp., Twitter, or the Blue Blocker maintainers.

This policy describes what BB-Plus handles when you use it.

## Data the extension handles

- **X response data.** The extension reads X API responses that the page already
  loads. This can include posts, profile fields, relationship flags, and
  verification flags. Data is processed in your browser to evaluate accounts
  against your settings; it is not sent to BB-Plus maintainers.
- **Your X session information.** BB-Plus keeps selected authorization and CSRF
  request headers in memory for the current X tab. It checks a readable X CSRF
  cookie against the captured token before using the headers. The browser supplies
  session cookies to X when BB-Plus sends an action under your session.
- **Account selection.** After startup consent, BB-Plus reads the numeric X account ID from the
  twid cookie when available. Approving an account stores that ID and random
  local identifiers on this device to separate queues, delivery records and
  history. Switching accounts requires approval before processing resumes.
  Settings and safelists remain shared. Entries without an owner, including
  incoming extension requests, stay separate for manual review. Withdrawing
  consent clears records for all accounts. An anonymous cooldown may remain.
- **Settings and local state.** User settings are stored in browser extension
  synchronized storage and may be synchronized by the browser across devices
  using the browser's sync service. The manually maintained safelist is also synchronized.
  The queue, block history (including the action type when recorded), aggregate
  toolbar count, device-local no-delay pacing state (session-bound override
  choice, warning version, and auto-disable reason, never synchronized across
  devices), and imported Make X Great Again account IDs are kept
  in extension local storage and IndexedDB. When you import an MXGA blacklist or
  enable no-delay mode, BB-Plus checks the safelists, local queue, and local
  History before queueing or processing accounts.

## Optional diagnostic reports

Troubleshooting is optional. Each report requires separate, one-time consent.
BB-Plus generates a preview locally with extension version, browser family,
approximate queue size, processor state (including X session readiness),
action mode, collection status and pacing (randomized, fixed, or unpaced). It excludes account details, URLs,
credentials, session identifiers, and raw logs. BB-Plus does not save or upload the report.
Declining has no effect on normal operation. Discarding or closing clears
the preview. If you choose Copy, your clipboard and any copies you share
are outside BB-Plus control. Public issue posts can be read by anyone.

## Network requests

- **X.** Mute and block requests are sent to X endpoints using your existing
  session. BB-Plus does not operate a proxy or server for these actions.
- **Legacy-verified list.** After you accept the startup disclosure, the extension
  can download a pinned public CSV from GitHub Gist when **Skip legacy verified
  users** is enabled. The list request contains no X account data.
- **Make X Great Again.** When you press the fetch button on the MXGA import page,
  BB-Plus requests a public list from `x.zuoluo.tv`. The request contains no
  account data. Importing a file does not make a network request.
- **Optional third-party integrations.** A browser extension you enable for
  sending can receive the numeric X account ID and handle. BB-Plus can also accept
  mute or block requests from extensions you enable for receiving. You can revoke
  integration consent at any time. The receiving extension handles information
  already sent under its own privacy policy.

GitHub and MXGA may receive standard connection information such as your IP
address and browser user agent when you download a list. Cloudflare receives
standard connection information when you open the hosted policy.

BB-Plus has no analytics, advertising, telemetry, or developer-operated server.
It does not sell data.

## Storage and deletion

History entries expire after 30 days and are removed during scheduled cleanup or
when you open or export History or preview an MXGA blacklist. Choose
**Clear History** to delete them sooner.
Clearing local records leaves mutes and blocks already applied on X in place.
Use **Clear Queue** to remove queued accounts from this browser. A request already
in progress can finish, and its result may appear in History or stay in the queue
for review if its outcome is uncertain. The Safelist and MXGA pages have their own
removal controls. An exported file stays wherever you save it.

Uninstalling removes local extension data from that profile. Use the extension's
safelist controls and your browser's sync controls to manage synced data across
devices before uninstalling.

## Your choices

The startup disclosure explains processing needed to apply the rules and actions
you choose. Withdrawing consent through **General → Privacy** pauses X processing
and queue delivery and clears local BB-Plus records after confirmation. The reset includes
the queue, block history, imported MXGA IDs, cached legacy-verified list and local
integration settings. Use **Advanced → Safelist → Clear** to erase the separate
browser-synced manual safelist. Browser-synced settings are retained. Requests
already started can finish on X. Private windows are excluded. Third-party
integration sharing also has a separate opt-in in the Integrations page.

## Third parties

- X Corp. processes mute and block requests under its own terms.
- The Make X Great Again project publishes the list format and data under
  AGPL-3.0. BB-Plus does not bundle its code or data; an imported snapshot
  remains subject to MXGA's terms.
- The legacy-verified list is published by its author on GitHub.

## Changes to this policy

The current version is kept in the repository at
[`privacy.md`](https://github.com/nuochan/BB-Plus/blob/main/privacy.md) and
published at [this page](https://bb-plus.nuochen.dev/privacy).
Material changes are recorded in the repository history.

## Privacy requests and rights

For privacy questions or requests, email [gdpr@nuochen.dev](mailto:gdpr@nuochen.dev).
Include only the information needed to explain your request. Where applicable, you
may request access, correction, deletion, restriction or portability, object to
processing, or complain to your data protection authority. The project maintainer
cannot inspect records kept solely in your browser. Use the local controls above
to manage those records.
