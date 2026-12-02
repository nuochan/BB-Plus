# BB-Plus Privacy Policy

Last updated: 1 December 2026.

BB-Plus is an unofficial, open-source fork of
[Blue Blocker](https://github.com/kheina-com/Blue-Blocker). It is not affiliated with
X Corp., Twitter, or the Blue Blocker maintainers.

This policy describes what BB-Plus handles when you use it.

## Data the extension handles

- **X response data.** The extension reads X API responses that the page already
  loads. This can include posts, profile fields, relationship flags, and
  verification flags. Data is processed in your browser to evaluate accounts
  against your settings; it is not sent to BB-Plus maintainers.
- **Your X session information.** BB-Plus captures selected request headers from
  X requests and stores them in the extension's local storage so it can send mute
  or block requests to X using your existing session. These headers can include
  authentication-related values. BB-Plus also reads the CSRF token from the X page
  cookie when sending a request. This information is stored in the extension's
  local storage, not its synchronized settings storage, and is not sent to
  BB-Plus maintainers.
- **Settings and local state.** User settings are stored in browser extension
  synchronized storage and may be synchronized by the browser across devices
  using the browser's sync service. The manually maintained safelist is also synchronized.
  The queue, block history, imported Make X Great Again account IDs, and captured request headers are stored
  in extension local storage and IndexedDB, rather than BB-Plus-operated servers.

## Network requests

- **X.** Mute and block requests are sent to X endpoints using your existing
  session. BB-Plus does not operate a proxy or server for these actions.
- **Legacy-verified list.** When "skip legacy verified users" is enabled, the
  extension downloads a pinned public CSV from a GitHub gist. The request contains
  no account data.
- **Make X Great Again.** When you press the fetch button on the MXGA import page,
  BB-Plus requests a public list from `x.zuoluo.tv`. The request contains no
  account data. Importing a file does not make a network request.
- **Optional third-party integrations.** BB-Plus can share account data with other
  browser extensions that you configure. The data may include X user IDs,
  handles, display names, verification flags, relationship flags, and profile
  fields. BB-Plus can also accept mute/block requests from those extensions.
  Sharing is disabled until the current integration warning is accepted, and
  revoking consent disables configured integrations. The other extension is not
  controlled by BB-Plus; its own privacy policy applies.

BB-Plus has no analytics, advertising, telemetry, or developer-operated server.
It does not sell data.

## Storage and deletion

BB-Plus stores data in browser-managed extension storage and IndexedDB. Browser
synchronized settings may be copied to other devices through the browser's sync
service; local storage and IndexedDB data are not synchronized by BB-Plus.
Uninstalling the extension removes its local storage. The History page displays
recorded actions. The queue, safelist, and imported-list pages provide controls
for clearing or removing entries.
The queue retains actions with an uncertain outcome locally for review.

## Third parties

- X Corp. processes mute and block requests under its own terms.
- The Make X Great Again project publishes the list format and data under
  AGPL-3.0. BB-Plus does not bundle its code or data; an imported snapshot
  remains subject to MXGA's terms.
- The legacy-verified list is published by its author on GitHub.

## Changes to this policy

The current version is kept in the repository at
[`privacy.md`](https://github.com/nuochan/BB-Plus/blob/main/privacy.md) and
published at [this page](https://nuochan.github.io/BB-Plus/privacy.html).
Material changes are recorded in the repository history.

## Contact

Questions about this policy can be raised through
[GitHub Issues](https://github.com/nuochan/BB-Plus/issues).
