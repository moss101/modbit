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
