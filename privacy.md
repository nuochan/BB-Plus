# BB-Plus Privacy Policy

Last updated: 30 November 2026.

BB-Plus is an unofficial, open-source fork of
[Blue Blocker](https://github.com/kheina-com/Blue-Blocker). It is not affiliated with
X Corp., Twitter, or the Blue Blocker maintainers.

This policy describes what the BB-Plus browser extension handles when you use it.

## Data the extension handles

- **X response data.** The extension reads the X API responses that the page already
  loads. This includes posts, profile fields, relationship flags, and verification
  flags. The data is processed in your browser to decide whether an account matches
  your settings. It is not sent to the BB-Plus maintainers.
- **Your X session credentials.** The extension reads the session cookies, CSRF
  token, and request headers that X itself uses, and stores them in the extension's
  local storage. They are used only to send mute or block requests to X under your
  own session. They are never sent to the BB-Plus maintainers.
- **Local state.** Settings, the mute/block queue, block history, the safelist, and
  imported Make X Great Again account IDs are stored locally in the browser's
  extension storage and IndexedDB.

## Network requests

- **X.** Mute and block requests go to the same X endpoints the web client uses,
  with your existing session. BB-Plus does not operate a proxy or a server for these
  actions.
- **Legacy-verified list.** When "skip legacy verified users" is enabled, the
  extension downloads a public CSV from a GitHub gist. The request contains no
  account data.
- **Make X Great Again.** When you press a fetch button on the MXGA import page, the
  extension requests the public list from `x.zuoluo.tv`. The request contains no
  account data. Importing a file does not make any network request.
- **Optional third-party integrations.** BB-Plus can send account data to another
  browser extension that you configure, and it can accept mute or block requests
  from that extension. The integrations page shows a blocking warning until you
  accept the current version; revoking consent disables every integration. The
  other extension is not controlled by BB-Plus, and its own privacy policy applies.

BB-Plus has no analytics, advertising, telemetry, or developer-operated server. It
does not sell data.

## Storage and deletion

All state is stored in your browser. Uninstalling the extension removes its storage.
The history, queue, safelist, and imported-list pages also provide controls for
clearing or removing entries.

## Third parties

- X Corp. processes the mute and block requests described above under its own terms.
- The Make X Great Again project publishes the list format and data under AGPL-3.0.
  BB-Plus does not bundle its code or data; a snapshot you import remains subject to
  MXGA's terms.
- The legacy-verified list is published by its own author on GitHub.

## Changes to this policy

The current version is kept in the repository at
[`privacy.md`](https://github.com/nuochan/BB-Plus/blob/main/privacy.md) and published at
[this page](https://nuochan.github.io/BB-Plus/privacy.html). Material changes are
recorded in the repository history.

## Contact

Questions about this policy can be raised through
[GitHub Issues](https://github.com/nuochan/BB-Plus/issues).
