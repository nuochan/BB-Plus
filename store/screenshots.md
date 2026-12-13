# Screenshots and promotional images

Synthetic-account marketplace and reviewer screenshots for `v1.0.0` are tracked under
[`assets/screenshots/1.0.0/`](../assets/screenshots/1.0.0/README.md), alongside the
framing helper `assets/screenshots/frame-screenshots.ps1` and `slides.example.json`.
If any future capture is taken from a signed-in X session instead of synthetic rows,
capture from a test account and review every visible handle, avatar, and post before
committing or uploading.

Use [`public/icon/icon-128.png`](../public/icon/icon-128.png) as the canonical
marketplace icon. Do not reuse historical upstream artwork.

## Chrome Web Store

| Asset | Size | Required |
| --- | --- | --- |
| Extension icon | 128×128 PNG | Yes |
| Screenshot | 1280×800 or 640×400 | At least one |
| Small promo tile | 440×280 | Optional |
| Marquee | 1400×560 | Optional |

## Firefox Add-ons

| Asset | Size | Required |
| --- | --- | --- |
| Icon | 128×128 PNG | Yes |
| Screenshot | 1280×800 recommended | At least one |

## Capture list

1. Popup, General tab, with the mute default visible and a non-zero queue count.
2. History page with a few muted entries; redact names and handles if they are real.
3. Queue page showing pending and processed entries.
4. MXGA import page with a fetched preview, no real account rows visible.
5. Optional: the Advanced tab showing action pacing and import tools.

## Rules

-   Do not show your own handle, email address, or session details.
-   Do not show a real person's profile in a way that implies they are a target; use
    synthetic or redacted rows.
-   Do not use X or Blue Blocker logos in promotional art.
-   Keep the BB-Plus icon and name consistent with the listing.
