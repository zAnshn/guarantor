---
name: Bug report
about: A false positive, a missed defect, a crash, or wrong output
title: ""
labels: bug
---

<!--
⚠️  Do NOT paste code, schemas, or findings from a private or third-party repository whose
    vulnerabilities have not been disclosed to its maintainers. Reduce it to a minimal SYNTHETIC
    example (like the ones under fixtures/) that reproduces the behavior.
-->

**What happened**
A clear description. Is it a false positive (flagged safe code), a missed defect (recall), a crash, or
malformed output (SARIF/JSON)?

**Minimal repro (synthetic)**
The smallest schema + access-path snippet that shows it, plus the command you ran:

```bash
node dist/guarantor.js sweep|analyze <repo> ...
```

```ts
// synthetic schema + code that reproduces it
```

**Expected vs actual**
What you expected the analyzer to say, and what it said.

**Environment**
- Version / commit:
- Node version:
- Stack: Supabase | Prisma | Drizzle
- Mode: sweep | analyze (provider: mock | claude-cli | anthropic)
