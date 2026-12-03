# Firefox Add-ons (AMO) submission

## Manifest

`make firefox` writes these values into the generated Manifest V2 package:

```json
"browser_specific_settings": {
  "gecko": {
    "id": "bb-plus@nuochen.xyz",
    "strict_min_version": "142.0",
    "data_collection_permissions": {
      "required": ["websiteContent", "authenticationInfo", "personallyIdentifyingInfo"]
    }
  }
}
```

The ID must remain stable across releases. It is intentionally different from the
upstream Blue Blocker ID.

## Data collection declaration

Authenticated actions send website content and account identifiers to X under the
user's session. Some identifiers may also sync with the manual safelist or go to
integrations the user enables for sending. BB-Plus keeps its captured request
headers in tab memory. It downloads public lists from GitHub Gist and MXGA under
the conditions stated in the privacy policy. Browser-managed sync applies to
preferences and the manual safelist. Confirm the submission against the generated
manifest, Firefox's consent prompts and Mozilla's current taxonomy.

## Source code

The package is bundled and minified by Vite. AMO may request the source. Provide:

-   Repository: `https://github.com/nuochan/BB-Plus`
-   Build: `npm ci && npm run build && make firefox`
-   Toolchain: Node.js 22.18 or later, npm, `jq`, `zip`, `make`
-   The generated Firefox manifest is produced by the `makefile`; no secrets or
    private dependencies are involved.

## Reviewer instructions

1. Install the Firefox package in Firefox 142 or later.
2. Review the Firefox permission prompt and BB-Plus disclosure, then log in to x.com in a regular browser window.
3. Open the popup; the default action is mute.
4. On the home timeline, wait for `[BB-Plus] queued … for a mute` in the console
   and a subsequent `muted …` line.
5. The MXGA page is under popup → Advanced → MXGA lists. Fetching is optional.

## Listing text

Use [`listing.md`](listing.md). AMO's summary field has a 250-character limit.

## Notes

-   The package is Manifest V2 because the background page uses
    `browser.contentScripts.register` for the Firefox consent flow. A future release
    can migrate to Firefox MV3.
-   The extension does not use remote code.
