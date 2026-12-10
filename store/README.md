# Store submission pack

Everything needed to submit BB-Plus to the Chrome Web Store, Firefox Add-ons, and
Microsoft Edge Add-ons. Safari builds, runtime testing and App Store distribution are
deferred until after `1.0.0`.

## Files

-   [`listing.md`](listing.md) — name, short and long descriptions, category, URLs.
-   [`permissions.md`](permissions.md) — plain-language justification for every
    permission and host match.
-   [`chrome-privacy-practices.md`](chrome-privacy-practices.md) — field-by-field
    answers for the Chrome Web Store privacy practices tab.
-   [`firefox-amo.md`](firefox-amo.md) — AMO data-collection declaration, source-code
    note, and reviewer instructions.
-   [`screenshots.md`](screenshots.md) — required image sizes and a capture checklist.
-   [`release-checklist.md`](release-checklist.md) — build, verify, upload, and tag.

## Published store listings

| Store | Listing | Identifiers |
| --- | --- | --- |
| **Chrome Web Store** | [BB-Plus on Chrome Web Store](https://chromewebstore.google.com/detail/bb-plus/ifjmkfhiinealfiffokjfepkglejgdej) | Item ID `ifjmkfhiinealfiffokjfepkglejgdej` |
| **Microsoft Edge Add-ons** | [BB-Plus on Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/bb-plus/jagmgmheddjbgdkeaganpehmohbihemd) | CRX ID `jagmgmheddjbgdkeaganpehmohbihemd`, Store ID `0RDCKFD3S10S`, Product ID `b552a305-7bce-4c24-8a99-aff3087547d1` |
| **Firefox Add-ons (AMO)** | [BB-Plus on Firefox Add-ons](https://addons.mozilla.org/firefox/addon/bb-plus/) | AMO item `3148762`, Add-on ID `bb-plus@nuochen.xyz` |

## Submission order

1. Publish the privacy page (`https://bb-plus.nuochen.dev/privacy`) and
   confirm it loads.
2. Run the release checklist and produce the Chromium and Firefox ZIPs.
3. Submit the Chromium ZIP to the Chrome Web Store and Edge Add-ons. Submit the Firefox ZIP to Firefox Add-ons.
4. After `1.0.0`, revisit Safari packaging, runtime testing and the requirements for
   App Store distribution.

## Identity

The public name is **BB-Plus** (Blue Blocker Plus), with the subtitle “a maintained fork of Blue Blocker”
in descriptions. The icon is a blue verification-style badge crossed by a red prohibition sign on a dark rounded square. Descriptions state
that the project is unofficial and not affiliated with X Corp. or the Blue Blocker
maintainers.

## Licence boundary

BB-Plus is MPL-2.0. It does not bundle Make X Great Again code or data; the importer
reads a file the user chooses. An imported snapshot remains under MXGA's AGPL-3.0
terms. No store assets include X or Blue Blocker logos.
