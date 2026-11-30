# PX-118 task card: worktree isolation as a typed task option, the live leg

## Identity

- Task: PX-118, REQ-PX-118, QUAL-PX-118, owner workspace-git, milestone M10.
- Branch: px-118-live-leg from main 03f66b4b, 2026-11-29.
- Graph: REAL_TESTING (unchanged by this branch).

## Finding

In live-core run 45221342126 (2026-11-23, main, Gemini gateway) the `px118/worktree` leg passed every check of its first task:
- the unwritable root was refused;
- the worktree was used, with the user's work carried in by copy;
- the checkout tree and HEAD stayed identical;
- the fix worked inside the worktree;
- `..`, an absolute path and a symlink into the checkout were each refused;
- nothing reached the checkout.

It then panicked in the kill-and-resume phase with "timed out waiting for the first file". The last events show why. In the second task the model asked to delete with `shell.exec` before writing any file. That is `ALWAYS_ASK:DELETION`, and the leg had already stopped its approver, so the run waited for an answer nobody would give.

This is not a product fault. The Core asked, as the policy says it must, and waited, as a supervised run must. The fault is in the leg, which left a possible question unanswered.

## Change

- `services/modbit-core/tests/live_core.rs`: `spawn_approver_for` now shares its loop with a new `spawn_decliner_for`, which declines (`approve: false`, naming the intent hash shown) every approval for the tools a predicate selects.
- The second phase of `leg_px118_worktree` runs a decliner before the kill and a new one after the restart, because the restart renews the fencing generation. A declined effect goes back to the model and the run continues.
- The phase's acceptance is unchanged: same worktree after the kill, resumed work in the worktree and never in the checkout. The number of declines is recorded as `approvals_declined_in_the_second_task`.

## Verification (local, macOS)

- `clippy-2026-11-29.log`: `cargo clippy -p modbit-core --tests -D warnings`, exit 0.
- `scripted_px118_worktree_leg_mechanics` passes against the scripted server, proving the harness mechanics only.
- The live leg runs by dispatching live-core with `which` containing px118 on this branch. Its result decides whether the row can move on.

## Open

- The reaper clause of QUAL-PX-118 is proven in the scripted suite only, against real Git and the real Core. The leg records this as a note, because the reaper is time-driven and does not depend on a model.
- No release gate is attested.

## Live leg (2026-11-29, live-core run 46300039266, cap 8 USD shared)

- `px118/worktree` passed 19 of 19 for 0.67 USD (`benchmarks/live-results/live-core/46300039266/px118-worktree.json`). The model asked for a deletion in the second task again. The decliner answered it once (`approvals_declined_in_the_second_task: 1`), and the four files landed in the worktree after the kill, never in the checkout.
- One QUAL clause the record does not show is that the isolated task runs shell commands and tests itself. The leg counted only the approvals it gave, and an allowlisted test command needs none. A new check, `the_model_ran_a_command_in_the_worktree`, counts successful `shell.exec`/`test.run` calls of the task through their proposals (`succeeded_calls_of`). The scripted twin passes it, so the matching works. The next dispatch measures it live.
- Clippy (`clippy-2026-11-29.log`) and rustfmt pass.
- Graph unchanged until that run: REAL_TESTING.

## Live leg with the command check (2026-11-29, live-core run 46304044194 on ad26184e)

- `px118/worktree` passed 20 of 20 for 0.73 USD (`benchmarks/live-results/live-core/46304044194/px118-worktree.json`). It shows `the_model_ran_a_command_in_the_worktree` with 8 successful shell/test calls of the model's own, and the checkout tree and HEAD identical throughout.
- Every clause of QUAL-PX-118 that depends on a model is now shown on the live gateway:
  - edits, commands and tests in the worktree;
  - checkout identical;
  - `..`, absolute-path and symlink escapes refused;
  - an unwritable root refused with nothing written;
  - a kill mid-run resuming in the same worktree.
- The reaper clause is time-driven and model-independent. It is proven on real Git and the real Core in the scripted suite.
- Graph: REAL_TESTING → E2E_PROVEN. COMPLETE follows the merge and a green main CI.
