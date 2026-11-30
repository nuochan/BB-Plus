# Security Policy

BB-Plus runs inside `x.com` with access to the page's API responses and uses the
signed-in user's own X session to issue mute or block requests. Security reports are
taken seriously, especially anything that could expose session data, act on accounts
without consent, or escape the extension's permission model.

## Supported versions

| Version | Supported |
| --- | --- |
| 0.1.x | Yes |
| Earlier | No |

Fixes land on `main` and in the latest release. Older builds are not maintained.

## Reporting a vulnerability

Do not open a public issue for a security problem, and do not include exploit
details in a public discussion.

Use GitHub's private vulnerability reporting:

https://github.com/nuochan/BB-Plus/security/advisories/new

If private reporting is unavailable, open a minimal issue asking for a private
channel without describing the vulnerability.

A useful report includes:

- the affected version (shown in the popup footer), browser, and operating system;
- the component or file involved;
- reproduction steps or a proof of concept;
- the impact, such as session or CSRF token exposure, unauthorised requests,
  data leakage, or a permission bypass;
- whether upstream Blue Blocker is affected as well;
- any suggested fix;
- whether you want credit in the release notes.

Never include X session cookies, CSRF tokens, passwords, private messages, or
other people's personal data. Redact handles and numeric IDs unless they are
necessary to reproduce the issue.

## What to expect

- Acknowledgement on a best-effort basis, usually within seven days.
- No bug bounty.
- Coordinated disclosure: please allow a reasonable window for a fix before
  publishing details.
- Credit in the release notes unless you ask to remain anonymous.

## Scope

In scope:

- extension source code, content and injected scripts, background worker;
- build, packaging, and release pipeline;
- manifest permissions and least-privilege behaviour;
- handling of imported MXGA files and exported backups;
- privacy properties described in `privacy.md`.

Out of scope:

- the behaviour of X itself, including rate limits and account enforcement;
- the accuracy of third-party MXGA data or moderation decisions;
- social engineering, spam, or physical access;
- denial of service against X or against other users.

## Safe harbour

Good-faith research that stays within scope, avoids privacy violations, and does
not disrupt X or other users will not be pursued. Do not access other people's
accounts or data.

## Related documents

- [Privacy policy](privacy.md)
- [Contributing rules](CONTRIBUTING.md)
