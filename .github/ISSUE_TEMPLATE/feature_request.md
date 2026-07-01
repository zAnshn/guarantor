---
name: Feature request
about: A new ORM front-end, precision lever, correctness class, or integration
title: ""
labels: enhancement
---

**What & why**
What should it do, and what problem does it solve? If it's a precision/recall lever, describe the
false-positive or missed-defect pattern it targets.

**Scope**
Which part does it touch? New ORM front-end (→ emits `AccessPath`) · new correctness class (→ new Pack) ·
precision lever · CLI/SARIF/Action · other.

**How would you measure it?**
Behavior changes should come with a synthetic fixture + test and, ideally, a precision/recall effect at
**zero recall cost** on the verified defects (see `CONTRIBUTING.md`).
