# Store listing

## Name

**BB-Plus**

## Short description

Chrome allows 132 characters:

> Mutes or blocks paid blue-check accounts on X. Local-only, reversible, open source.

Firefox allows 250 characters:

> Mutes or blocks paid blue-check accounts on X, with local-only data, reversible
> actions, safe pacing, and optional community-list import. A maintained,
> open-source fork of Blue Blocker.

## Long description

BB-Plus mutes or blocks paid blue-check accounts on X so they stop appearing in your
timeline. It is a maintained fork of the unmaintained Blue Blocker project.

**What it does**

-   Watches the X responses the page already loads and finds accounts with a paid
    blue checkmark.
-   Adds matches to a local queue and mutes or blocks them with randomised gaps
    by default. Users can also set a fixed interval from 45 to 240 seconds.
-   Defaults to **mute**, which is easier to reverse; blocking is one toggle away.
-   Spares accounts you follow, accounts that follow you, legacy-verified accounts,
    affiliated organisations, and accounts above a configurable follower threshold.

**Safe by default**

-   All decisions and history stay in your browser. There is no analytics, no
    advertising, and no developer server.
-   Both pacing modes retain batch rests, a session cap, and rate-limit cooldowns.
-   Review or clear recorded actions on the History page. Entries expire after
    30 days. Manage entries on the Queue, Safelist, and MXGA pages.

**Optional extras**

-   Import or fetch public Make X Great Again lists; blacklist entries can be queued,
    whitelist entries become a local safelist.
-   Export a backup compatible with MXGA's backup importer.
-   Optional rules for promoted posts, disallowed usernames, accounts using blue-only
    features, and accounts that mention `@grok`.
-   Silent mode hides all popups.
-   Optional third-party integrations, behind a blocking, versioned warning; they are
    off by default and revocable.

**Open source**

Source, issues, and release notes are at
[github.com/nuochan/BB-Plus](https://github.com/nuochan/BB-Plus). BB-Plus is licensed
under MPL-2.0 and is not affiliated with X Corp. or the Blue Blocker maintainers.

## Category

Social & Communication.

## Links and contact

-   Website: `https://bb-plus.nuochen.dev/`
-   Source repository: `https://github.com/nuochan/BB-Plus`
-   Support: `https://github.com/nuochan/BB-Plus/issues`
-   Email support at [bb-plus@nuochen.dev](mailto:bb-plus@nuochen.dev).
-   Privacy policy: `https://bb-plus.nuochen.dev/privacy`

## Languages

English.

## Notes for reviewers

-   BB-Plus requires a logged-in X session because it performs mute and block actions
    through X's own web endpoints.
-   It never asks for a password and does not operate a server.
-   The MXGA fetch buttons are optional and user-initiated; importing a file makes no
    network request.
