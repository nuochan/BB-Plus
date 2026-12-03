# Chrome Web Store privacy practices

Use this as the source text for the Privacy practices tab. The final form is a set of
checkboxes and free-text fields; keep the answers consistent with the actual build.

## Single purpose

> Mute or block paid blue-check accounts on X.

## Permission justifications

See [`permissions.md`](permissions.md).

## Remote code

Select **No, I am not using remote code.**

BB-Plus ships all JavaScript in the package. It does not load or execute remote
scripts, does not use `eval`, and does not fetch configuration code.

## Data usage disclosure

Recommendation: disclose **website content** and **authentication information**, and
state that both are processed locally. The extension reads X posts, profiles, and
relationship flags, and reads the X session cookie and CSRF token needed to call X's
own mute/block endpoint. Neither is sent to the developer, and neither is sold.

Suggested explanation:

> BB-Plus processes website content locally to identify accounts. It sends action
> requests to X under the user's existing session and keeps captured request
> headers in the current tab's memory. Public list downloads go to GitHub Gist or
> MXGA. Browser-managed sync can copy preferences and manual safelist entries to
> the user's other devices. BB-Plus has no developer-operated data endpoint.

Optional third-party integrations are off until the user accepts a dedicated,
versioned warning on the integrations page. Accepting allows the configured
extension to receive the numeric X account ID and handle or send block requests.
Revoking consent disables every integration's future requests. The other
extension's privacy policy applies to data it already received.

If the form treats local-only processing as outside its definition of collection,
select only the categories the extension actually handles and keep the explanation
above. Do not claim “no data” while the extension reads website content; reviewers
can see the content script.

## Certifications

-   Data is not sold to third parties.
-   Data is not used for purposes unrelated to the single purpose.
-   Data is not used for creditworthiness or lending.
-   The privacy policy URL is published and reachable.

## Privacy policy URL

`https://nuochan.github.io/BB-Plus/privacy.html`

## Reviewer notes

-   Login is required to exercise the mute/block path.
-   Mute is the default action. The History page has a Clear History control and
    entries expire after 30 days.
-   The MXGA fetch is optional and user-initiated.
