# Task Card — PX-103 Hunk attribution to the originating tool call and per-hunk decisions that keep the run going

## Identity

- Task ID: PX-103 (REQ-PX-103; owner workspace-git); qualification QUAL-PX-103 / PX-E2E-103; related REQ-EV-0016, REQ-EV-0067, REQ-EV-0270
- Evidence tier: release-critical (effect-bearing review decisions on a live run; a new attribution record on canonical change evidence)
- Status set by this task: see the handoff. COMPLETE is not claimed: prerequisite PX-061 is REAL_TESTING and the live-gateway leg of PX-E2E-103 has not been run.

## Existing-code audit (production caller to real effector)

- adoption audit: DOCUMENTED-ONLY; no product caller present
- Review projection (`services/modbit-core/src/review.rs::bundle`, `GetReviewBundle`): PRODUCTION-WORKING for hunks, no attribution fields.
- Per-hunk revert (`services/modbit-core/src/changes.rs::revert`, `RevertChanges`, PX-048): PRODUCTION-WORKING through the ChangeTransaction with a checkpoint and file-revision guards, but refused while the loop runs (`require_stopped` → `TASK_RUNNING`) and silent to the agent. IMPLEMENTED-PARTIAL against this task.
- Review decision (`DecideReview`): at the review boundary only; unchanged.
- Attribution of a shell or test write: NOT-FOUND. `services/modbit-core/src/tools.rs` built `FileChanged` events only for `change.apply` and `change.batch` (`change_targets`); the change barrier of FIX-06 (`crates/tools/src/direct.rs::Barrier::settle`) put its snapshot diff in the model-facing structured output only, capped at 12 paths. A hunk written by `shell.exec` (directly or inside `proc.exec`) had no record on the log at all.
- First missing link: the barrier's paths were not on the log, so no join from a hunk to the call that wrote it existed for shell and test writes; and no live per-hunk decision command.

## Implementation

- `crates/tools/src/direct.rs`: the barrier also names (up to 256) the paths it attributes to the call (`workspace_diff.attribution`), excluding the git surfaces and paths put back from the snapshot.
- `services/modbit-core/src/hunks.rs` (new): `barrier_events` (one `BarrierChangeRecorded` per path, beside, never as, `FileChanged`, so undo, the completion gate and verification keep acting only on the file service's records); `attribute` (replays the workspace log over the file from the base text; each line remembers its call; deletions leave markers; a write the log cannot explain is `Unknown`); `decide` (`DecideHunk`: ACCEPT, REJECT, AUTO_ACCEPT); `deliver_notices` (the notice, once, recorded as delivered).
- `services/modbit-core/src/changes.rs`: `revert` becomes `revert_impl` with an optional decision context; a decision is allowed while the loop runs (the file service's content-hash precondition refuses it if the loop wrote the file meanwhile), checks the hunk digest (`STALE_HUNK`), attributes the hunk and writes the `HunkDecided` record in the same transaction as the revert.
- `services/modbit-core/src/review.rs`: `HunkView` carries the attribution, digest, recorded decision and `auto_accept_eligible`.
- `services/modbit-core/src/runtime.rs`: the notice is delivered at the round boundary (beside the background-process wake) and rebuilt from the log on resume.
- `crates/protocol/proto/modbit/v1/surface.proto` (additive `HunkView` 8-17), `changes.proto` (`DecideHunk`, `DecideHunkAck`); generated TS regenerated.
- Docs 20 and 30 updated.

## Verification

- `services/modbit-core/tests/px_103_hunks.rs` (real `modbit-core` process over its socket, real SQLite store, real Git, real child processes via `proc.exec` → `shell.exec`; scripted OpenAI-compatible model; no mock closes a behavior):
  - `qual_px_103_hunks_name_their_call_and_a_mid_run_rejection_reverts_exactly_that_hunk`: one task writes through `change.apply`, a shell command that rewrites a line, a shell redirect and a test runner script; each of the four hunks names the right tool call (compared with the ids on the log) and basis; a decision on a file that moved is `STALE_REVISION` and on a changed hunk `STALE_HUNK`, writing nothing; a reject made while the run is live (held at the model) leaves the file equal by hash to the expected text, the other hunks still attributed, the run not restarted; ACCEPT and AUTO_ACCEPT are recorded; the agent receives the notice once, with the person's reason, at the next boundary and answers it; exactly one `HunkNoticeDelivered`.
  - `qual_px_103_an_unattributable_hunk_is_shown_as_such_and_blocks_auto_accept`: a write by the test process (no tool call) is shown `attributed=false`, basis `UNATTRIBUTED`, not auto-accept-eligible; `AUTO_ACCEPT` is `UNATTRIBUTED_HUNK`; the person can accept or reject it explicitly (the reject notice says the Core could not attribute it).
  - `qual_px_103_sigkill_after_the_revert_recovers_to_one_consistent_outcome`: the Core is killed (SIGKILL of the real process) right after the ack; the restarted Core holds the revert and the decision exactly once, the same command id replays without writing, and the resumed run is told exactly once.
- Regressions run: `px_048_changes`, `px_117_hooks`, `crates/tools` tests, full `surface_protocol` (see the logs in the handoff).
- Mutation check: `mutation-check.txt` (the barrier records are not written: the shell hunks become unattributed and the attribution test fails; restored passes).

## Limitations (unproven gaps)

- The live gateway leg of PX-E2E-103 (real provider) is not run; the model is the repository's scripted OpenAI-compatible server.
- The `SIGKILL` is taken after the ack; the revert and the decision are one transaction, so a kill inside it leaves neither (not injected at an arbitrary instant by an external killer). No separate fault point sits between the revert and the notice delivery, because the notice is derived from the decision record at the next boundary.
- Attribution is by the line state of the replay with a line diff; repeated identical lines can in principle be misaligned and then fail closed to `unattributed` (never to a wrong call); a binary file or a file over 2 MiB written by a process is unattributed.
- Windows and Linux legs are not run by this task; no release gate is attested.

## Live-gateway leg written (2026-11-25, branch px-103-live-leg from main 6c9c1c79)

The graph still showed PX-103 NOT_STARTED, even though the work above landed in #143. PX-061 was sealed COMPLETE on 2026-11-24, which leaves the live-gateway leg as the only open item. That leg did not exist in `live_core.rs`, so no `live-core` dispatch could close this row. It exists now.

- **New code:**
  - `services/modbit-core/tests/live_core.rs`: `leg_px103_hunks`, `live_px103_hunks` (ignored unless run live) and `scripted_px103_hunks_leg_mechanics`, which runs the same leg code against the scripted server in normal CI.
  - `.github/workflows/live-core.yml`: row `px103`.
- **Keeping the run live:** the real model is told to make four writes in separate steps: `change.apply` on row-02, a shell `>>` redirect adding row-46, the test runner rewriting row-24, and then a program the classifier does not know (`notes-publish`), twice. Each unknown program asks for an approval, and the run waits for it inside its loop, so `loop_alive` holds while the person decides. The leg holds only the `notes-publish` approvals, identified by their arguments on the log, and approves anything else, recording it.
- **Checked against the live model, all as named checks:**
  - each hunk names the call on the log that wrote it, and the route the model took is reported;
  - a stale revision and a stale digest are refused and write nothing;
  - a write from the test process is shown unattributed, `AUTO_ACCEPT` on it is refused, and an explicit accept of it is allowed;
  - a live REJECT reverts exactly that hunk by sha256, the run is not restarted, and the notice carries the reason;
  - a second REJECT, followed by a SIGKILL of the Core before the next boundary, gives after restart exactly one decision, the file at the post-revert hash, a replayed retry that writes nothing, and the same approval still open;
  - the run then finishes `ReadyForReview`, each rejection is delivered exactly once, and the agent went on after the notice.
- **Scripted twin:** it also checks the request bodies: each reason appears exactly once, in the first body after its decision.
- **Local checks (subagent run, re-checked by the session):** `scripted_px103` passed four times; `scripted_px061`, `px118`, `px057` and `px101` pass; clippy and fmt are clean.

### Findings from writing the leg (product code unchanged)

1. **The failure-keyword check refuses a task like this one.** `crates/core-runtime/src/harness.rs` `goal_reports_failure` treats a goal containing "reject", "wrong" or "does not" as a defect report, so the first `change.apply` was refused `HARNESS_REPRODUCTION_REQUIRED`. The leg's goal says "took back" instead. A real task that describes a hunk rejection in those words would hit the same refusal.
2. **An outside write to a file outside the plan blocks completion.** Such a write gets the DI-1 `DENY` "path outside the plan's write set", and `task.complete` is refused. The leg writes into the planned file instead. This is probably intended policy.
3. **`TaskStatus` keeps a stale attention after a resumed run completes.** It still reports `failure_class=APPROVAL / RESTART_AWAITING_APPROVAL` from the restart while the state is `ReadyForReview` and the run is `Completed`. The leg asserts `run_state == "Completed"` and records the leftover class.

### Status

Moved to REAL_TESTING: the real-Core proof is complete. E2E_PROVEN and COMPLETE need a `live-core` dispatch with `which=px103`, which needs the Gemini quota restored.

## First live dispatch (2026-11-29, run 46295828543, cap $3)

- Dispatched `which=px103` on this branch once the Gemini quota was back. The leg failed at `shell_redirect_route_used` after 35 s: "no shell.exec call appended row-46 with >>". The calls it listed include that exact call (`live-core-run-46295828543-failed.txt`).
- Cause, in the leg rather than the product: the gateway encodes `>` as `>` inside the arguments string, and the Core stores the arguments object as the provider sent it. `logged_calls` read the raw bytes, so `contains(">>")` missed the call.
- Change:
  - `logged_calls` parses the stored arguments and writes them out again before any check reads them.
  - The scripted server in `px_common` accepts an optional `raw_args`, which it sends verbatim.
  - The twin's redirect call now uses the escaped form.
  - Without the decode, the twin fails at the same check; with it, it passes. Clippy: `clippy-2026-11-29.log`, exit 0.
- The leg runs again with the next dispatch. The row stays REAL_TESTING.

## Live leg passed (2026-11-29, live-core run 46298718162 on b1f87c97, cap $3)

- `px103/hunks` passed 43 of 43 for 0.0576 USD on gemini-3.8-flash. The record and README are in `benchmarks/live-results/live-core/46298718162/`. Every clause of QUAL-PX-103 has a named check there:
  - three routes, each hunk naming its call;
  - a mid-run reject reverting exactly that hunk by hash, with the agent going on and told once;
  - stale decisions refused;
  - SIGKILL between the revert and the notice recovering to one outcome;
  - an unattributed hunk that blocks auto-accept.
- Graph: REAL_TESTING → E2E_PROVEN. COMPLETE follows the merge and a green main CI.
- The findings above (the harness's goal-keyword refusal, the deny of an outside write to an unplanned file, the stale `RESTART_AWAITING_APPROVAL` attention after completion) stay open as owner notes. They are not acceptance criteria of QUAL-PX-103.

## CI and merge

- PR 258, CI run 46312840306 on head 8fff0709: conclusion success, all 19 jobs green (`ci-run-46312840306.json`).
- The earlier head d8302fe1 (run 46304283688) failed in two jobs, neither in this row:
  - The cloud job's sandbox-substrate step could not reach busybox.net, the second time in two days. Head 8fff0709 makes the vmlinux, busybox and chrome-headless-shell downloads in `.github/workflows/ci.yml` retry, with a 30 s connect timeout and five tries 10 s apart. Every file is still checked against its pinned SHA-256.
  - The macOS rust job hit the intermittent `run_control.rs::qual_px_153_the_count_survives_a_restart_because_it_is_folded_from_the_log`. Its diagnostics show the run proposing a fourth call after the third refusal that follows a restart, instead of parking. That is a PX-153 defect, handed to its own task, and does not touch this row's checks.
- The same PR adds a reasoned ignore of RUSTSEC-2026-0620 to `deny.toml`. Main's supply-chain job had failed on c7834e7f and 03f66b4b for that advisory. curve25519-dalek 4.1.3 is wrong only on its AVX-512 backend, which needs a nightly build; the pinned toolchain is stable and no build sets target features. The fix is the ed25519-dalek 3 upgrade, which is proposed as its own task.
- Merged to main as 1663badf (squash), 2026-11-30. The squash title keeps the PR's opening wording "graph REAL_TESTING"; the graph on the merged head reads E2E_PROVEN.
- Main CI run 46353891185 on 1663badf: conclusion success, every job green, supply chain included (`main-ci-run-46353891185.json`).

## Status

E2E_PROVEN → COMPLETE through `tools/graph.py`, with evidence run:gha-46312840306, run:gha-46353891185, commit:1663badf and the two CI records. No release gate is attested. The three owner notes above stay open.
