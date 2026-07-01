import path from "node:path";
import { existsSync } from "node:fs";
import { scoreGold } from "./gold";

/**
 * Deterministic precision over the FROZEN gold corpus (roadmap #2). No LLM at score time,
 * so re-running yields identical numbers — the stable ruler the noisy LLM-labeling lacked.
 *
 *   npx tsx killtest/gold-run.ts            # score all wild apps
 *
 * Re-clone the wild apps into .realcorpus/<app> first (gitignored); labels + trajectories
 * are committed under killtest/real-labels/<app>/.
 */
// The 3 hard-pinned-verified apps + broader-evidence apps (Updates 48/54, LLM-adjudicated per the rubric,
// every TP adversarially refuted). Update 54 added app-07/app-08/app-09 (9 -> covers a
// well-guarded Slack clone, a genuinely-leaky PM app, and a clean RLS todo app).
const APPS = [
  "app-01", "app-02", "app-03", "app-04", "app-05", "app-06",
  "app-07", "app-08", "app-09",
  // Update 55: 6 more starter/boilerplate apps (RLS-first Supabase + Stripe webhooks). All well-isolated
  // (0 TP) — their FPs are RLS-protected reads the RLS-OFF gold flags by design; they characterize the
  // RLS-off precision cost on RLS-first apps (the flip side of Update 50's RLS-trust being net-negative).
  "app-10", "app-11", "app-12",
  "app-13", "app-14", "app-15",
  // Update 56: one GENUINE clean-control app — the analyzer engages it (infers tenant key `company_id`,
  // 2 scoped tables) and correctly finds 0 violations (all paths scoped): a true negative. The other 5
  // candidate "clean" apps were dropped as DISHONEST controls — the analyzer never engages them (no
  // schema / no tenant key inferred), so their 0 findings is a non-result, not a clean bill.
  "app-16",
];

async function main() {
  let tpAll = 0;
  let fpAll = 0;
  let blAll = 0;
  let driftAll = 0;
  for (const app of APPS) {
    const appPath = `.realcorpus/${app}`;
    const traj = `killtest/real-labels/${app}/trajectory.json`;
    const gold = `killtest/real-labels/${app}/gold.json`;
    if (!existsSync(appPath)) {
      console.log(`# ${app}: SKIP — re-clone into ${appPath}`);
      continue;
    }
    if (!existsSync(gold)) {
      console.log(`# ${app}: SKIP — no gold file at ${gold}`);
      continue;
    }
    const s = await scoreGold(appPath, traj, path.resolve(gold));
    tpAll += s.tp;
    fpAll += s.fp;
    blAll += s.borderline;
    driftAll += s.unlabeled.length;
    console.log(
      `# ${app}: precision ${s.precision}  (TP ${s.tp} / FP ${s.fp}; borderline ${s.borderline}; total ${s.total})` +
        (s.unlabeled.length ? `  DRIFT: ${s.unlabeled.length} unlabeled` : "") +
        (s.staleLabels.length ? `  STALE: ${s.staleLabels.length}` : ""),
    );
    for (const u of s.unlabeled) console.log(`    unlabeled: ${u}`);
  }
  const prec = tpAll + fpAll === 0 ? 1 : +(tpAll / (tpAll + fpAll)).toFixed(3);
  console.log(`\n# OVERALL precision ${prec}  (TP ${tpAll} / FP ${fpAll}; borderline ${blAll}; drift ${driftAll})`);
  if (driftAll > 0) {
    console.log("# NOTE: unlabeled findings mean the analyzer output drifted from the frozen gold — re-adjudicate.");
    process.exitCode = 2;
  }
}

main();
