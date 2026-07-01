# Contributing

Thanks for your interest. Intent Guarantor is a narrow, opinionated tool (tenant-isolation for
Next.js + Supabase/Prisma/Drizzle) and a research artifact — contributions are welcome, especially new
ORM front-ends, precision levers, and additional correctness classes on the Engine/Pack seam.

## Dev setup

```bash
npm install
npm test        # unit + fixture tests (must be green)
npm run typecheck
npm run build   # esbuild bundle -> dist/guarantor.js
```

Node 20+. No API key is needed for the tests or the `sweep`; the LLM `analyze` modes use the `mock`
provider offline by default.

## Ground rules

1. **Don't break the firewall** (`docs/DESIGN.md §0.1`). `analyze()` must learn the tenant key, scoped
   tables, and sensitive fields *only* from the goal-derived spec — never from the schema directly. A
   test pins this; keep it.
2. **Keep the goal-ablation honest.** `goalDependent` is keyed on location, not `(location, kind)`
   (`docs/DESIGN.md §0.2`). Any post-filter (e.g. the adjudicator) must run identically goals-on and
   goals-off.
3. **Measure precision levers before shipping them.** The project's discipline is to change behavior only
   with a measured delta and **zero recall cost** on the verified defects — and to *report the negatives*
   (several proposed levers were reverted as measured net-negative). Add a synthetic fixture under
   `fixtures/` + a test that pins any new behavior end-to-end.
4. **Never add third-party vulnerability data to this repo.** The evaluation corpus is deliberately
   private and anonymized (see `SECURITY.md`). Don't commit real app names, exploit code paths, or a
   catalog of live vulnerabilities. Demonstrate behavior with the synthetic fixtures instead.

## Pull requests

- Keep PRs focused; explain the *why*.
- `npm test` and `npm run typecheck` must pass.
- If you change analyzer behavior, include the fixture + test that proves it, and note the precision/recall
  effect if you measured it.

## Architecture

Read `README.md` (Architecture) and `docs/DESIGN.md`. The short version: a class-agnostic **Engine**
drives a class-specific **Pack**; a Pack turns discovered `AccessPath`s + a goal-derived spec into
findings. New ORMs are new front-ends that emit the same `AccessPath`; new bug classes are new Packs.
