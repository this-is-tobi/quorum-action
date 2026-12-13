# Security policy

quorum-action runs a code review on pull requests, with a model key in one job and a write token in another. A vulnerability here is not an ordinary bug. If you find one, please report it privately rather than opening a public issue.

## Reporting a vulnerability

Use GitHub's private vulnerability reporting: open the repository's **Security** tab, choose **Advisories**, then **Report a vulnerability**, or go straight to <https://github.com/this-is-tobi/quorum-action/security/advisories/new>. Describe what you found and, if you have one, a reproduction. You should get an acknowledgement within a few days.

Please don't open a public GitHub issue for a security report until a fix is available.

## Supported versions

The project is pre-1.0 and under active development. Only the latest release is supported; there is no backport policy yet.

## Scope

In scope: the three actions (`setup` at the root of the repository, `review` and `post`), their scripts, the reusable workflow `.github/workflows/review.yml`, and `quorum.pin` with the check of it. The README's "Permissions" and "Limits" say what the Action claims to guarantee, and the limits it says it has: a report that a documented limit behaves as documented isn't a vulnerability, but a gap between what the README says and what actually happens is.

Out of scope: quorum itself, the code review CLI that the Action runs, which has its own repository; the model provider a workflow points at; and GitHub, its runners, its API and its code scanning.
