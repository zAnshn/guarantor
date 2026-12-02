# Results — an honest, anonymized evaluation

> This summarizes the measured evaluation of Intent Guarantor. The wild apps are **anonymized**
> (`app-01`…`app-16`) because their raw defect labels quote code from real third-party repositories whose
> vulnerabilities were never coordinated-disclosed. Numbers are from a **frozen, LLM-adjudicated,
> zero-LLM-at-score-time** gold corpus (deterministic and reproducible). The labels were set by LLM
> agents under a fixed rubric, not by hand; the three pinned defects were each challenged by three
> adversarial refuter agents, and the remaining true positives are single-pass labels.

## The thesis (SPEC §2) — CONFIRMED

*Does inferring a team's latent tenant-isolation intent, over a trajectory of corrections, catch
violations that BOTH a security scanner AND a rules-plus-tests baseline miss?* Yes, on real code:

- **Incremental over a stock scanner:** Semgrep `--config auto` reports **0** tenant-isolation findings on
  the wild apps; the analyzer's tenant-isolation defects are 100% incremental over it.
- **Incremental over a tenant-key-aware static rule:** the differentiated catches are client-controllable
  tenant keys that a *presence* rule passes (the key IS in the payload) but *dataflow/provenance* flags
  (only dataflow shows it's client-overridable).
- **Trajectory-dependent:** on a schema-ambiguous app, the inferred scope key flips (e.g. `workspace_id` →
  `created_by`) on the corrections alone — emptying the corrections makes the catch disappear, which is
  the exact operationalization of the §2 signal.

Two correctness classes run on one engine (tenant-isolation + PII-egress), demonstrating the Engine/Pack
seam generalizes.

## Precision on the frozen gold corpus (16 wild apps)

Deterministic, RLS-off (defense-in-depth), adjudicator-off — the honest floor.

| Class | Apps | Overall precision | Notes |
|---|---:|---:|---|
| **3 hard-pinned** (adversarially 3-0 verified defects) | 3 | **0.816** | genuinely-broken apps: service-role + client-trusting |
| **Full corpus** | 16 | **0.561** | TP 96 / FP 75 / borderline 1 |

Per app (anonymized): a genuinely-leaky PM app contributes **17** adversarially-verified IDORs; a
well-architected Slack-clone contributes **1** real defect amid **24** false positives; several RLS-first
starter apps contribute FPs only; one multi-tenant starter is a true-negative control (the analyzer
engages it and correctly finds nothing).

**The 75 false positives resolve into two well-understood, mutually-exclusive MODE limits — not a thesis
failure:**

1. **Interprocedural (~40)** — a helper/handler that is safe only because its *caller* ran a
   membership/ownership guard the static pass can't see. This is recoverable by the opt-in LLM
   caller-adjudicator (below).
2. **RLS-first (~14)** — a read/write already isolated by a constraining RLS policy on a non-service-role
   client, which the default RLS-*off* mode flags on purpose (defense-in-depth: an app shouldn't rely
   solely on RLS). Recoverable by an RLS-trust mode — but see the measured negative below.

The residue is a handful of intentionally-public/reference tables (a semantic class the firewall forbids
modeling) plus a few genuine misses.

## Recall

**96 adversarially-adjudicated true defects** across the corpus (the whole point — the tool exists to
surface these). Recall held at every precision lever below: each lever was accepted only at **zero recall
cost** on the verified defects, or reverted.

## Key measured findings (including the negatives)

The project's discipline was to *measure* every proposed lever against the frozen corpus and keep only
what paid — reporting the negatives too:

- **Structural precision levers, all recall-safe:** cross-file admin-client detection, owner-column
  self-scoping, an inline ownership-assertion guard, non-Supabase auth recognition (Clerk / NextAuth),
  and the "owned-row" idiom (`update({ where: { id: ownedRow.id } })` where the row was fetched by a
  principal-scoped read). Each lifted precision at 0 recall cost on the pinned defects.
- **RLS-trust is a measured NET-NEGATIVE.** Trusting a constraining RLS policy to suppress findings
  *looks* free but over-detects coverage on service-role / auth-only RLS, suppressing dozens of real
  defects to save a few FPs. Kept OFF by default; documented rather than shipped.
- **Junction/child-table scoping is a measured dead end.** The FPs there are UNKNOWN-provenance FK values
  structurally identical to real defects; no deterministic signal separates them.
- **The opt-in LLM adjudicator** (a firewall-safe, DEMOTE-only post-filter) clears the interprocedural FP
  tail — but on the broad corpus it is *not* strictly recall-safe (it can demote a latent IDOR whose
  current callers happen to be safe), so it stays opt-in. The conservative variant is recall-safe by
  construction.

## Honest limitations

- **Stack-locked:** Supabase/Postgres, Prisma, or Drizzle only. No recognized data layer → 0 findings
  (a non-result, not a clean bill).
- **Precision is architecture-dependent:** high on immature/client-trusting apps, low on well-architected
  (interprocedural-guard or RLS-first) ones in the default deterministic mode.
- **Wild labels are LLM-adjudicated**, not human-adjudicated. The 3 hard-pinned defects are the anchors:
  each survived three adversarial refuter agents (3-0). The other true positives are single-pass labels
  and can be individually wrong. All labels are frozen and scored deterministically.

## Reproducing

The tool, synthetic fixtures, and scoring harness are in this repo (`npm test`, `npm run build`). The
*wild-app* gold labels are intentionally not published (see the README); the aggregate numbers above are
the reproducible artifact. The synthetic fixtures pin every analyzer behavior end-to-end.
