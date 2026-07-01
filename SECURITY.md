# Security Policy

## Reporting a vulnerability *in Intent Guarantor*

If you find a security issue in this tool itself (e.g. a way to make the analyzer execute untrusted
input, or a supply-chain concern), please **do not open a public issue**. Instead, use GitHub's
[private vulnerability reporting](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability)
("Report a vulnerability" under the repository's **Security** tab), or open a minimal issue asking for a
private contact channel. We'll acknowledge within a few days.

## Responsible use — this is a tool that *finds* other people's vulnerabilities

Intent Guarantor exists to surface cross-tenant data-leak (IDOR) defects. If you run it against a
**third-party** codebase and it finds something real:

- **Practice coordinated disclosure.** Report the finding privately to that project's maintainers and
  give them reasonable time to fix it before discussing it publicly.
- **Do not publish an exploit map.** A finding that names a live app plus the exact vulnerable code path
  is actionable intelligence for attackers targeting that app's users.
- This is also why this repository's **evaluation corpus is intentionally private** and its results are
  **anonymized** (`docs/RESULTS.md`): the raw labels quoted code from real repositories whose owners were
  never notified. Please hold contributions to the same bar.

## Supported versions

This is an early-stage open-source project. Only the latest `main` is supported; there is no LTS.
