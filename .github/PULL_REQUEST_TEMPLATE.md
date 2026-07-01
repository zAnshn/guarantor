<!--
⚠️  Do not add real third-party vulnerability data (app names, exploit code paths, or a catalog of
    live defects). Demonstrate behavior with SYNTHETIC fixtures under fixtures/. See SECURITY.md.
-->

## What & why
<!-- What does this change and why? -->

## Checklist
- [ ] `npm test` passes
- [ ] `npm run typecheck` is clean
- [ ] Behavior changes include a **synthetic fixture + test** that pins them
- [ ] I did **not** break the firewall (`analyze()` learns tenant facts only via the goal-derived spec) or the goal-ablation keying (`docs/DESIGN.md §0.1–0.2`)
- [ ] No real/third-party app names, code, or vulnerability details are added to the repo
- [ ] If this is a precision/recall lever, I noted the measured effect (and that recall held on the verified defects)
