# live-core run 46947924846

- Workflow run: https://github.com/moss101/modbit/actions/runs/46947924846 (`live-core`, which=px114, cap 10 USD, **main ac245287**), 2026-12-02 19:08 to 20:08 UTC.
- Model: gemini-3.8-flash (Google, OpenAI-compatible endpoint, `https://generativelanguage.googleapis.com/v1beta/openai`).
- Files: `px114-report.json` (every run and the report), `px114-status.json` and `px114-summary.md`, as the job retained them in the `live-core-px114` artifact.

## Result as reported

- **Runs:** 30 tasks × 1 repeat × 3 arms; all 90 runs were made, and the cap did not stop the trial.
- **Procedural vs direct:** accuracy delta 0.000 [0.000, 0.000], verdict INCONCLUSIVE.
- **exec_only vs procedural** (today's default): accuracy delta −0.733 [−0.867, −0.567], verdict WORSE. The recommendation is that the default stays as it is.
- **Accuracy by arm:** direct 30/30, procedural 30/30, exec_only 8/30.

## What is wrong with this report (harness defect, fixed after the run)

The 22 exec_only runs that did not end cleanly are in the report with **zero tokens and zero model calls**. Their ends:

- 19 waiting for an approval;
- 3 waiting for a person's answer.

Most reached the 40-turn limit.

The harness (`benchmarks/context-economics/src/projection_trial.rs`, `run_trial`) returned the error before it read the Core's economics view. So:

- **exec_only's token figures are wrong.** Its mean, and its token deltas (−74 198 against direct, −68 698 against procedural), count those runs as free. They are not a saving.
- **The spend is undercounted.** The spend account (4.111 USD over "90 calls", `unknown_usage_calls: 22`) leaves those runs out. The cap check could not see them.
  - The estimate in `evidence/m10/PX-114/unread-usage-estimate-2026-12-02.txt` puts the unread usage at about 24M input tokens, about 22M of them cached.
  - That is about 9.8 USD in all if cached input bills at a quarter, or about 22 USD at the catalog price without a cache discount.
  - The upper figure is over the 10 USD cap.

The accuracy figures and the verdict on accuracy stand, because an errored run was counted unverified, which it is.

Run 45221342126's PX-114 figures had the same defect: 23 runs without usage. Its exec_only runs ended `RATE_LIMITED`, most of them early.

The fix is on branch `px-114-trial-spend-accounting`:

- every run's account is read whether or not it ended cleanly;
- the meter holds each run's reserve while it is in flight;
- the reserve is priced from the model and the turn limit;
- a run whose usage cannot be read is charged its whole reserve.
