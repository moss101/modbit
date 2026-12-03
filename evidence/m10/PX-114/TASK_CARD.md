# PX-114: the live paired trial run, and the harness defect it exposed (2026-12-02)

## Identity

- Task: PX-114, REQ-PX-114, QUAL-PX-114 (docs/62). Owner `procedural-runtime`, M10, RELEASE_ZERO.
- Evidence tier: release-critical. The change alters evidence semantics, meaning what a live run's report and spend account say. It changes no product code; the trial harness and its spend meter change.
- Branch `px-114-trial-spend-accounting`, from main 90b573b5.

## Selection and audit

The graph has held PX-114 at REAL_TESTING since 2026-10-17 with one open item: "live paired trial (>= 30 tasks, both arms, intervals, recorded verdict) not run".

Every other QUAL-PX-114 clause has a real-Core test in `services/modbit-core/tests/px_114_projection.rs`:

- exec_only's surface and recorded schema bytes;
- delegation adding `agent.*` for that turn;
- the budget's degradation, and its fail-closed floor;
- tool search with the kernel's refusal;
- the default staying direct until the trial decides.

The only earlier live trial, PX-114's share of live-core 45221342126, is not a valid verdict. Its exec_only arm ran after the Gemini quota was gone, and 23 of 30 runs errored `RATE_LIMITED`.

## The live trial (live-core 46947924846)

- **Dispatch:** `which=px114`, cap 10 USD, on main ac245287, 2026-12-02. The owner's standing approval of 2026-11-07 covers capped live runs.
- **Retained results:** `benchmarks/live-results/live-core/46947924846/` (report, status, summary and a README); run record `live-core-run-46947924846.json`.
- **Runs:** 30 tasks × 3 arms, all 90 runs made, gemini-3.8-flash. Accuracy: direct 30/30, procedural 30/30, exec_only 8/30.
- **Procedural vs direct:** INCONCLUSIVE.
- **exec_only vs procedural:** accuracy delta −0.733 [−0.867, −0.567], WORSE. The recommendation is that the default stays.
- **What the failed exec_only runs did:** 22 runs did not end cleanly; 19 ended waiting for an approval and 3 waiting for an answer from the person. Most used all 40 turns: the model ran shell commands, self-review steps failed with `PROGRAM_RUNNING` or `PROGRAM_FAILED`, and it asked the person questions. These are the Core's own stops, not provider errors. The quota held this time.

## The defect

`run_trial` returned the error of `task run --wait` before it read the run's account from the Core. The report's per-run lines therefore show the 22 runs with zero tokens and zero model calls, and the meter charged them nothing (`unknown_usage_calls: 22`). So:

- **exec_only's token figures are wrong.** Its token deltas count those runs as free.
- **The spend is undercounted.** The reported spend (4.111 USD) leaves them out. The estimate in `unread-usage-estimate-2026-12-02.txt` is about 9.8 USD in all if cached input bills at a quarter, and about 22 USD at the catalog price without a cache discount, which is over the cap. Only the provider's billing is exact.
- **The cap was not enforced.** The fixed reserve of 0.08 USD per run assumed a cheaper gateway. One 40-turn run on this model costs roughly 0.4 to 1.4 USD, and a reserve was checked but not held, so four runs in parallel could pass it together.

The accuracy figures stand, because an errored run was counted unverified.

## Change (harness and meter, no product code)

- **`projection_trial.rs`:**
  - `run_trial` reads the run's account (`measure`: state, economics, schema bytes, tool calls) whether or not the run ended cleanly. A run that did not end cleanly stays unverified.
  - `run_matrix_capped` holds each run's reserve while it is in flight and settles it with the usage read. A run whose usage cannot be read is charged its whole reserve.
- **`spend.rs`:** `SpendMeter::hold` and `SpendMeter::settle`. `admit` counts the held reserves. A meter that never holds behaves as before, which covers every other harness.
- **`bin/live_trial.rs`:**
  - The per-run reserve is priced from the catalog and the turn limit: every turn at 100 000 input and 2 000 output tokens. That is 3.30 USD a run for gemini-3.8-flash at 40 turns, so a 10 USD cap allows three runs in flight.
  - A cap that cannot cover one run refuses before anything starts.

## Proof

See `harness-tests-2026-12-02.txt`. All runs are on the real Core, CLI and broker with a scripted provider.

- **New test:** `px_114_trial.rs::a_run_that_stops_before_it_ends_is_still_measured_and_charged`. The exec-only arm's model only talks, so its run stalls and ends waiting.
  - Asserted: its model calls, tokens and schema bytes are read; it is not verified; the meter charged every run its tokens; `unknown_usage_calls` is 0; nothing is still held.
  - Mutation: with the early return restored, the test fails with the live run's symptom (`input_tokens: 0, model_calls: 0`).
- **Existing PX-114 trial tests:** all three still pass, the capped matrix among them.
- **Meter unit test:** held reserves keep parallel work inside the cap, an unread cost is charged whole, and a plain meter is unchanged.

## Status

Stays REAL_TESTING. The live trial's accuracy verdict is valid, but its token figures are not, and QUAL-PX-114 asks for tokens for both arms. A re-run on this fix is needed, at a cap the owner sets. The full trial may cost 10 to 22 USD, which is above the 15 USD the workflow allows, and the hold now makes the cap bind. The other options are a shorter turn limit or a higher ceiling; that is the owner's decision. No release gate is attested.
