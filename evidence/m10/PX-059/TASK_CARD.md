# PX-059 — calibrated accounting estimate (live finding)

Row: docs/62 REQ-PX-059 / QUAL-PX-059. The graph node stays at REAL_TESTING: its live leg has to pass on main.

## Finding

Live run 45221342126 (main c5294eb0, gemini-3.8-flash) failed `estimator_within_declared_error`. The accounting estimate was 12245 tokens against Gemini's reported 9760: 2546 bp off, against the 2500 bp the view declares.

Cause: `inspector::compile_record` recorded the bare `tokens-v2` heuristic. The run already learns a calibration ratio from every reported count (`modbit_compaction::Calibration`, which compaction uses), but the accounting never applied it.

## Change

- `compile_record` takes the run's calibration, from requests 1..n-1 when compiling request n.
- Once the provider has counted at least one earlier request, every category estimate is the calibrated one. The record names its `estimator` (`tokens-v2` or `tokens-v2+calibration`) and keeps `request_estimate`, `calibration_ratio` and `calibration_samples`.
- The provider's count stays the total whenever it reports one. The first request of a run is still the bare heuristic.
- `Calibration::samples()` is new.

## Proof

- `services/modbit-core/tests/run_control.rs` `qual_px_059_after_the_first_count_the_estimate_follows_the_providers_tokenizer`: a real Core with a scripted provider whose tokenizer is about 6.5 bytes a token. After a five-turn run the estimate is under 1000 bp off the provider's count.
  - Mutation, calibration off: 9555 bp off (8747 vs 4473), and the test fails.
- The other `qual_px_059_*` tests, the whole `run_control` suite, `modbit-compaction` and `context_rules_pack` pass (`tests.log`). clippy is clean (`clippy.log`).

## Open

- The live leg on main. It needs the Gemini project's quota restored: run 45221342126 ended with HTTP 429 "exceeded your current quota".

## Live leg (2026-11-29, live-core run 46300039266, branch px-118-live-leg at bafb5181)

- `px059/accounting` passed 27 of 27 checks on gemini-3.8-flash for 0.0568 USD. The record is `benchmarks/live-results/live-core/46300039266/px059-accounting.json`.
- The estimator gave 9737 against the provider's 9821: 85 bp against the 2500 bp declared. The eight categories sum exactly to the total. Rules, skills, MCP, memory, subagents, tools and system are each non-zero. The window and the percent follow the catalog entry.
- The QUAL's model switch: the gateway key serves one priced model, so the live leg moved the window through the catalog entry. The switch between two models (64k to 16k, the percent following) is proven on the real Core with a scripted provider: `run_control.rs::qual_px_059_the_categories_sum_to_the_provider_reported_total_and_the_window_is_the_models`. The epoch clause is also proven live by `px109/compaction` in the same run: `summary_category_non_zero_with_sources`, `conversation_falls_after_the_epoch`.
- The leg's code is identical on main. The run used this branch only to share a dispatch with PX-118.
- Graph: REAL_TESTING → E2E_PROVEN. COMPLETE follows once this branch is merged and main CI is green.

## CI and merge

- PR 259, CI run 46362934335 on head b9fd24fb (attempt 2): conclusion success, all 19 jobs green (`ci-run-46362934335.json`).
- Attempt 1 failed only because the release supply-chain job ran into its 90-minute limit. Its reproducible-build step had printed "REPRODUCIBLE (12 artifacts)" and written its evidence after 19 minutes, and then the `node` process never exited. The same stall hit runs 45263916288 (main, 2026-11-23) and 46297164016 (2026-11-29), 3 of the last 60 runs. It is outside this row and is hardened in its own change. Attempt 2 reran that job and the summary, and the job passed in 15 minutes.
- The head before it, a4fab5d9, also passed every job (run 46354344445). b9fd24fb only merges main's PX-103 seal into it.
- Merged to main as 06d7cafb (squash), 2026-11-30.
- Main CI run 46377831164 on 06d7cafb: conclusion success, every job green on attempt 2 (`main-ci-run-46377831164.json`). Attempt 1 failed only `run_control.rs::qual_px_153_the_count_survives_a_restart_because_it_is_folded_from_the_log` on Linux. That is a PX-153 resume defect, unrelated to this row: a refusal given after a restart and before the resumed run read the log was asked again. It is reproduced and fixed in its own change.

## Status

E2E_PROVEN → COMPLETE through `tools/graph.py`, with evidence run:gha-46362934335, run:gha-46377831164, commit:06d7cafb and the two CI records. No release gate is attested.
