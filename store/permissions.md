# Permission justifications

Use these answers in the Chrome Web Store permission fields and the AMO reviewer
notes. Keep the wording aligned with `manifest.json`.

## `storage`

Stores the user's preferences, the local mute/block queue, block history, safelist,
and imported list identifiers. Nothing is transmitted to the developer.

## `unlimitedStorage`

The block history and an imported MXGA safelist can exceed the normal extension
storage quota. All of it stays in the browser.

## `alarms`

Schedules local cleanup of History entries after their 30-day retention period.

## Host access to `x.com` and `twitter.com`

Required to read the timeline, profile, and relationship responses that the page
already loads, so the extension can identify paid blue-check accounts. It is also
required to send the mute or block request to X's own endpoint when the user has
enabled that action.

No other hosts are requested. The extension does not read pages outside X.

## Content script at `document_start`

The page hook must be installed before X makes its first timeline request; otherwise
those responses are missed and no accounts can be identified.

## `web_accessible_resources`

The manifest exposes the injected X page hook (`src/injected/*`), extension icons
(`icon/*`), and startup consent page assets (`pages/consent/*`) to `x.com` and
`twitter.com`. In the built Chromium Manifest V3 package, `@crxjs/vite-plugin` also
declares its locally bundled ES-module chunks (`assets/chunk-*.js`) as web-accessible
so the content script loader can dynamically import them. All files are packaged
locally in the extension and contain no remote code and no credentials.

## Remote code

**No.** All JavaScript is packaged in the extension. The extension does not load or
execute scripts from a server, and it does not use `eval` or a remote configuration
script.

## Optional network requests

-   The legacy-verified CSV is downloaded from GitHub Gist after the user accepts
    the startup disclosure and with the option enabled. The request carries no X
    account data.
-   The MXGA endpoints are contacted only when the user presses a fetch button. The
    request contains no account data.
