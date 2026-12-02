# PX-050: durable input queue management and typed interrupt (re-audit and the two missing proofs, 2026-12-02)

## Identity

- Task: PX-050, REQ-PX-050, QUAL-PX-050 / PX-E2E-050 (docs/62). Owner `core-runtime`, M10, RELEASE_ZERO. Prerequisites M2.7, IMP-EV-0191 and DOC-PX-007 are COMPLETE.
- Evidence tier: release-critical (execution and recovery semantics of the run loop). This change adds tests only; no product code changes.
- Branch `px-050-unknown-outcome-hold`, from main 05b77c9b.

## Selection

The graph has held PX-050 at REAL_TESTING since 2026-10-17, with two open items:

- "live-provider leg of QUAL-PX-050 not run by any workflow";
- "interrupt-during-unknown-outcome-effect negative not located".

`graph.py goal` lists it in wave 0 with no upstream waits.

## Audit (from the clients to the Core's run loop and log)

Classification: **IMPLEMENTED-PARTIAL in proof, PRODUCTION-WORKING in code.** Every clause has production code on the real path; two clauses had no test.

| QUAL-PX-050 clause | Production path | Proof before this task |
|---|---|---|
| Three messages queued during a streaming turn drain in order as three turns; edit and delete before dispatch take effect; reorder changes the drain order | `run_control.rs` queue commands, `input_queue.rs` fold, run loop dispatch | `run_control.rs::qual_px_050_queue_edit_delete_and_reorder_take_effect_and_drain_in_order_as_separate_turns`; live leg `px050-queue` |
| Send now on a live stream ends it as a user-interrupt abort with the partial text kept, and starts the new turn once | `send_now` → `Runtime::interrupt` → `record_interrupts` | `qual_px_050_send_now_cuts_a_live_stream_as_a_user_interrupt_and_starts_the_new_turn_once`; live leg `px050-interrupt` |
| Send now reconciles an in-flight shell command first | `shell.exec` select on the round's cancellation → broker cancel | `qual_px_050_send_now_cancels_a_long_shell_command_through_the_broker` (scripted provider) |
| SIGKILL of the Core with items queued keeps them in order and drains them after recovery | durable queue events, recovery | `qual_px_050_the_queue_survives_sigkill_and_drains_in_order_after_recovery`; live leg `px050-kill` |
| The same commands from the CLI and the desktop client give the same results | `apps/cli/src/run_control_verbs.rs` and `task steer`; the desktop's main process sends the same commands | **none for the CLI.** The desktop's queue tray is proven in `apps/desktop/e2e/composer.spec.ts` (PX-055), but no test exercised the CLI's `queue` verbs |
| Negative: a queue command without the session lease is rejected | `require_lease` | `qual_px_050_queue_commands_are_fenced_and_refuse_what_cannot_change` |
| Negative: replaying Send now with the same command id interrupts once | `send_now` prior-command and interrupt-id checks | `qual_px_050_send_now_cuts_a_live_stream…` (`cmd_with_id`); live leg checks `replay_of_the_command_is_a_replay`, `same_interrupt_id_is_the_same_interrupt` |
| Negative: an interrupt during an unknown-outcome effect does not start the new turn early | `record_interrupts`: `held` → `TaskInterruptApplied{outcome: UNKNOWN_OUTCOME, next: HOLD}` → `LoopEnd::NeedsAttention{INTERRUPT_UNRECONCILED}` | **none** |
| Negative: a deleted item is never dispatched; reordering an already dispatched item is refused | queue fold, `queued_item` | queue test above; `INPUT_NOT_QUEUED` refusals in the fenced test |
| Negative: an abort without a typed source fails the suite | `AssistantMessageAborted.source` | every Send now and Stop test asserts `source == USER_INTERRUPT` |

**The live-provider leg had run, but the graph never recorded it.** Live-core run 45221342126 (2026-11-23, main c5294eb0, gemini-3.8-flash, cap 15 USD) ran `px050-queue`, `px050-interrupt` and `px050-kill`. All three passed: 15, 16 and 7 checks, no failed check. The records are in `benchmarks/live-results/live-core/45221342126/px050-*.json` (merged in PR 251), and that run's README already reads them as passing. `crates/core-runtime/src/input_queue.rs` and `services/modbit-core/src/run_control.rs` have not changed since c5294eb0.

First missing links: (1) no test of the unknown-outcome hold; (2) no test of the CLI's queue verbs against the desktop client's results.

## Change (tests only)

### 1. The unknown-outcome hold, on the real Core

`services/modbit-core/tests/run_control.rs::qual_px_050_an_interrupt_during_an_unknown_outcome_effect_holds_the_new_turn_until_it_is_reconciled` (unix). It uses the real `modbit-core` binary, its real terminal broker (`modbit-execd`), a real git repository and a scripted OpenAI-compatible provider.

1. The model's first turn runs `sleep <N>`, where N is random per run.
2. The broker running that command is found as an ancestor of the command's process, checked against this Core's data directory, and frozen with SIGSTOP. It cannot report the exit.
3. A message is queued and Send now is asked; the Core accepts it with the run alive.
4. The broker is killed with SIGKILL. The shell call ends with an unknown outcome inside the interrupted round ("broker connection closed before the process reported an exit").
5. Asserted:
   - `TaskInterruptApplied` is recorded once, with `outcome: UNKNOWN_OUTCOME`, `next: HOLD`, one unknown call and no cancelled calls;
   - the task waits for the person with `failure_code: INTERRUPT_UNRECONCILED`;
   - after 2 s no model request has been made for a new turn, and the sent input is still `QUEUED`.
6. The person reconciles the call (`ReconcileToolCall EFFECT_ABSENT`, ack `USER_ABSENT`). Reconciling alone starts nothing: still one request, and the input is still queued.
7. Resumed (`StartTask`, `resumed: true`), the first request starts from the sent input (`[SEND_NOW] do this instead`). Also asserted:
   - one `TaskInterruptApplied` in total and one `ToolCallReconciled`;
   - no `ToolCallSucceeded`;
   - the queue is empty.

### 2. The CLI and the desktop client give the same results

`apps/cli/tests/px_050_queue.rs::qual_px_050_the_queue_commands_give_the_same_results_from_the_cli_and_the_desktop_client` (unix). One Core, started by the CLI, runs two tasks. Each has the same goal, scripted provider, input ids and steps.

- **CLI task:** driven by the real `modbit-cli` binary: `workspace trust`, `task create`, `task run`, `task steer` ×3, `queue edit`, `queue move`, `queue remove`, `queue list`, `queue send-now`, `task status` and `queue list --all`.
- **Desktop task:** driven by a Desktop-kind protocol client sending the commands the desktop's main process sends: `TrustRepository`, `CreateTask`, `StartTask`, `QueueInput` ×3, `EditQueuedInput`, `ReorderQueuedInput`, `RemoveQueuedInput`, `ListQueuedInputs`, `SendQueuedInputNow`, `GetTaskStatus` and `ListQueuedInputs`.

Each task's first turn runs a long command, so the queue is changed while the run is busy.

Compared, and equal:

- the queue after the changes;
- Send now's kind;
- the queue once the run stopped, settled items included;
- the task's queue and interrupt events, without the client-minted interrupt id;
- the labelled inputs of every model request.

The compared outcome is also checked against what QUAL-PX-050 names:

- the edited input is listed as edited;
- the moved input is first;
- the removed input is `REMOVED`, and its text never reaches the model;
- Send now is applied once as `TOOL_CANCELLED` / `DISPATCH`;
- the next request starts from `[SEND_NOW] third`;
- the edited input then drains as its own turn.

The desktop app itself (Electron, preload, main process and renderer) sending these commands is proven by `composer.spec.ts` (PX-055); this test proves the two clients reach the same Core results.

## Verification (local, macOS arm64, real Core and broker built at this branch)

See `hold-test-2026-12-02.txt`, `cli-parity-2026-12-02.txt` and `run-control-suite-2026-12-02.txt`.

- **Hold test, first version:** 1 pass, then 5 consecutive failures, all at the outcome assertion after 2.3 s, then 32 passes. The failing runs' messages were not kept (they were captured with only the panic's first line). The mutated run below fails at the same assertion and in the same time (2.9 s, `outcome: IDLE`, `next: DISPATCH`). So in those five runs the interrupted call was most likely not counted as unknown. The test then found its command with `pgrep -f "sleep 995"`, which a leftover process could match, and froze whichever broker matched the data directory before checking that the command was this run's. If it froze the broker before the Core had dispatched the call, the call failed to connect, which is not an unknown outcome. The test was hardened so that cannot happen: the duration is random per run, and the frozen broker must be the command's own ancestor. The failure is not reproduced and the explanation is not proven.
- **Hold test, hardened:** 20 of 20, plus 1 before them.
- **Hold test mutation:** with `held` forced to `false` in `record_interrupts`, it fails: `outcome: IDLE, next: DISPATCH, unknown_outcome_calls: ["call_0_0"]`. Restored and rebuilt afterwards.
- **CLI parity test:** passes, 5 of 5 more repeats.
- **CLI parity mutation:** with the CLI's `queue move` dropping `--before`, the equality assertion fails. Restored and rebuilt afterwards.
- **The whole `run_control` suite** on this branch: see `run-control-suite-2026-12-02.txt`.

## Not proven here

- Send now during a shell command is proven with the scripted provider, not the live one. The broker's cancel path does not depend on the provider, and the live leg cuts a live stream.
- The unknown-outcome hold and the CLI parity test are unix-only, because they use `pgrep`, `kill` and `sleep`. Windows CI does not run them.

## CI and merge (PR 267)

- **PR 267 CI.** Run 46894447609 on head 3bdb374d (`ci-run-46894447609.json`, `ci-pr267-2026-12-02.txt`).
  - Attempt 1 failed one job, `rust CI_COMPATIBLE (windows-latest)`, on a test outside this change: PX-179's `gui_suite` (`gui_element/files-archive-confirm`, no completion-time `GuiEvidenceEvaluated FAIL` in the regressed run). Both new tests are unix-only, so that job does not build them.
  - The Windows job alone was rerun as attempt 2, and it passed, PX-179 included. All 19 jobs are green.
- **Merge.** Merged to main as ac245287 (squash, no locked file touched), 2026-12-02.
- **Main CI** on ac245287: run 46925346020 (`ci-run-46925346020.json`): conclusion success, 19 of 19 jobs on attempt 2. Attempt 1 had two macOS jobs (desktop E2E and rust) cancelled before they started: "The job was not acquired by Runner of type hosted even after multiple attempts" (macOS capacity). They were rerun alone.

## Status

REAL_TESTING → E2E_PROVEN → COMPLETE through `tools/graph.py`, on:

- the live leg (live-core 45221342126);
- the two new tests and the existing `run_control` suite on the real Core;
- PR CI 46894447609;
- main CI on the merge.

No release gate is attested.
