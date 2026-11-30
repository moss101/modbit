# PX-153 task card — Model-visible denial guidance and a denial circuit breaker

Record: docs/decisions/DR-PX-2026-10-26-018-codex-mai-ui-planner-upgrade-program.md. Rows, qualification and scenario: docs/62 (PX-153).

Audit classification at start: DOCUMENTED-ONLY (the record's code read; for PX-147 the missing link was re-verified: egress.rs connected right after the allow decision). First missing link: runtime.rs returned only 'the user denied this effect'; no repeated-denial control.
Evidence: evidence/m10/PX-153/rust-tests.txt (full `cargo test --workspace --no-fail-fast` on macOS arm64, 0 failed; clippy --workspace --all-targets -D warnings clean; architecture-lint deps, modules, spawns and credentials clean). Mutations checked: each guard removed makes its test fail.
Not proven: ten-of-fifty window is covered by unit tests and the fold, not by a real-Core run.
Status ceiling: REAL_TESTING until the Linux and Windows CI legs are retained.
- Closed 2026-11-07: CI run 42384475339 (head 162735ce, merged as bc505574 via moss101/modbit#172) green on all 15 jobs (ci-run-42384475339.json); per-OS test counts in ci-per-os-42384475339.txt. The real-Core suite (run_control) is cfg(unix) and ran on macOS and Linux; the denial fold's unit tests ran on all three, including the ten-of-fifty window.

## Reopened 2026-11-30: a refusal given before the resumed run read the log was asked again

- **Seen:** `run_control.rs::qual_px_153_the_count_survives_a_restart_because_it_is_folded_from_the_log` failed three times in about 12 hours:
  - CI run 46304283688, macOS, on PR 258;
  - CI run 46377831164, Linux, on main at 06d7cafb;
  - CI run 46378187552, macOS, on PR 260.
  Each time, the diagnostics PR 254 added show two refusals before the restart, the third refusal after it, and then a fourth ToolCallProposed and ApprovalRequested in place of the park.
- **Cause, in the product:**
  - The server fails a call on the log the moment a person refuses its approval (`server.rs`, ResolveApproval). Nothing records the call's step until a run loop handles it.
  - A resumed run reads two things. The transcript comes from the steps the loop recorded, so the refused call still looks unanswered there. The protocol state holds only open calls (`open_tool_calls`), so the refused call is not in it.
  - `resumed_call` therefore found nothing, and `execute_tool_call` re-entered the call under a new id. It was proposed again and asked again, so the person was asked twice for one effect. The streak was checked only at the end of that turn, which waited on the new approval, so the run never parked.
  - The CI failures were the person's refusal landing between the restart and the resumed run's read of the log. The same gap would re-run a call whose outcome was on the log when the Core died before recording its step. That breaks exactly-once (M4.6).
- **Fix** (canonical owners, no second counter or resume path):
  - `protocol.rs` `finished_calls` finds each dangling call the log already finished, matched by run, model call id, tool and arguments hash. It counts:
    - a success, which must never run twice;
    - a failure with its recorded result;
    - a failure whose approval was refused or expired.
    A failure before anything ran (a journal failure) and a cancelled call (one the person stopped) keep running as a new call, as before.
  - `resumed_call` falls back to those calls. `runtime.rs` reads the protocol state and the finished calls under one store lock, names both in ProtocolStateResumed, and passes the finished calls only to the resumed round.
  - The pipeline's exactly-once branch then replays the recorded outcome. Nothing new is appended, so the refusal is counted once, by the fold.
- **Proof, real Core:**
  - The new test `qual_px_153_a_refusal_given_while_the_run_is_down_is_replayed_and_parks` makes the CI ordering certain: the person refuses the third call after the restart and before StartTask.
  - Before the fix it fails with exactly that sequence (`resume-refusal-before-fix.txt`). After it, all four PX-153 tests pass, 20 of 20 repetitions (`resume-refusal-after-fix.txt`).
  - Whole crate: every binary passes except four `surface_protocol.rs` tests. Three need `node_modules` for pyright, which the worktree lacks. `qual_px_018` failed once under load and passed 6 of 6 alone.
  - Clippy `--all-targets -D warnings` is clean (`clippy-2026-11-30.log`).
- **Narrowed after PR 261's first CI run:** the first version also replayed a cancelled call. That would change what a person sees after Stop and resume, and the fix doesn't need it, so a cancelled call keeps running as a new call, as before. On the narrowed code: fmt and clippy are clean, `run_control` passes 29 of 29, and the PX-153 tests pass 10 of 10 repetitions (`resume-refusal-after-fix.txt`). That CI run's two failures were outside this path: the cloud job's `qual_ev_0023` timed out waiting for a sandbox release after its task completed, and the Windows packaged job failed `apps-panel.spec.ts:407` (keyboard reachability).
- **Graph:** COMPLETE → IMPLEMENTING (backward move with note, docs/93), then WIRED and REAL_TESTING on this proof. E2E_PROVEN and COMPLETE follow the PR's CI on three OSes, the merge, and a green main CI.
