# PX-119 task card: agent merge integration

## Identity

- Task: PX-119, REQ-PX-119, QUAL-PX-119 / PX-E2E-119, owner workspace-git, milestone M10, release RELEASE_ZERO.
- Related preserved requirements: REQ-EV-0067 (merge transaction), REQ-EV-0071 (gates before merge), REQ-EV-0078 (child isolation), REQ-EV-0150 (parallelism with merge verification).
- Branch: px-119-merge-integration from main 50c7e1c5, 2026-11-30.
- Evidence tier: release-critical. The row is effect-bearing: it integrates branches, persists merge state and gates completion.

## Selection

`graph.py goal` listed PX-119 in wave 0 once its last prerequisites were sealed on 2026-11-30: PX-118 (99371870) and PX-066 (c7834e7f). M6.5, IMP-EV-0067 and DOC-PX-013 were already COMPLETE.

## Audit (from the production caller to Git and the log)

Classification: **IMPLEMENTED-PARTIAL**. The behavior is built and wired. Two things were missing: the as-built text in the docs and a proof by external SIGKILL.

The adoption-time audit (BLD-18) found the merge transaction in `crates/git` with no production caller. That has since been closed in Wave 2 (#64) and PR 138. The row stayed NOT_STARTED only because its prerequisites were open. The production path today:
- **Tools:** `crates/tools/src/gitstate.rs` registers `git.merge.prepare` and `git.merge.commit` as protected writes. `git.merge.abort` is a reversible write, or a protected one with `discard: true`. All three are in `tool-matrix.json` under the `git.merge` family.
- **Governance:** a call goes through the pipeline: Capability Kernel, exact-intent approval, journal and receipt (`crates/tools/src/pipeline.rs`).
- **Merge:** `services/modbit-core/src/merge_tx.rs` runs prepare, commit and abort over `modbit_git::MergeTransaction`.
  - `STARTED` is written ahead of Git. Each state change is a `MergeTransactionRecorded` snapshot, and each verification a `MergeVerificationRecorded`.
  - Post-merge verification uses the task's pinned verification configuration, or else the target's committed one, never the merged tree's.
  - A child's source is a snapshot of its worktree under `refs/modbit/snapshots/`.
- **Recovery:** `merge_tx::recover`, called from `server.rs` at startup, reconciles every open transaction with Git.
- **Completion gate:** `runtime.rs` `handle_complete` refuses with `CHILDREN_NOT_INTEGRATED`, using `spawn::unintegrated_children`, which reads Git and the worktree records on the log.

First missing links, recorded before any change:
1. The task card says docs 14, 20 and 30 are "updated by the implementing task". None of them named `git.merge`, the merge events or the completion gate.
2. QUAL-PX-119 asks for "`SIGKILL` mid-merge". The three existing kill tests (`px_119_a_core_killed_*`) abort the Core at fault points it chooses (`std::process::abort`). PX-066 set the precedent that this is not an external SIGKILL at an arbitrary moment, and added such a test for apply-back. Also, no test reached recovery's branch that resumes a conflicted merge: the abort-point test merges cleanly, so it only reaches `STAGED`.

## Change

- **New test** `worktrees_px.rs::qual_px_119_an_external_sigkill_while_git_holds_a_conflicted_merge_resumes_it_whole`:
  1. feat-a is merged and committed. The Core is then restarted with `MODBIT_FAULT_WORKTREE_STALL=MERGE_AFTER_BEGIN:120000`.
  2. feat-b's prepare is approved. While the call is held, the test watches the worktree until the conflict markers appear on disk, and checks that `MERGE_HEAD` exists and HEAD has not moved.
  3. It SIGKILLs the Core from outside (`Child::kill`).
  4. After restart the log for the transaction reads `STARTED, CONFLICTED`. The last snapshot's note says it was resumed, and its conflicts are exactly `src/shared.txt`.
  5. The resumed transaction is resolved, verified and committed. The merge commit's parents are the pre-merge head and feat-b, the tree is clean, and only the resolved file changed.
- **Docs**, as built:
  - docs/20 gains a new section, "Merging a child's work into the parent".
  - docs/14 gains the completion gate.
  - docs/30 gains the tools' output, refusal codes and events.

No product code changed.

## Acceptance (QUAL-PX-119), clause by clause

| Clause | Test (all in `services/modbit-core/tests/worktrees_px.rs`, real Core process, real Git, real SQLite log) |
| --- | --- |
| Two child branches that conflict on one file: prepare reports the conflict with per-file evidence | `px_119_two_branches_conflict_the_resolution_is_verified_and_every_merge_has_a_receipt`: `CONFLICTED`, one file, base/ours/theirs text, markers on disk |
| Resolution verified by a real test run, and the merge commits | same test: the mandatory check in `.modbit/verification.json` runs on the resolved tree, `verdict PASS`, `COMMITTED` |
| A resolution that fails verification does not count | same test: `POST_MERGE_VERIFICATION_FAILED`, head unchanged, `VERIFY_FAILED` on the log |
| Abort leaves the parent byte-identical (hashes) | same test: `tree_hashes` equal to before, head equal, `git status` empty |
| SIGKILL mid-merge resumes or aborts to a whole state | **new** `qual_px_119_an_external_sigkill_while_git_holds_a_conflicted_merge_resumes_it_whole` (external SIGKILL, resumed and finished whole); `px_119_a_core_killed_before_git_ran_aborts_the_merge_to_a_whole_tree` (aborted whole); `px_119_a_core_killed_with_the_merge_staged_resumes_it_or_aborts_it_whole`; `px_119_a_core_killed_after_git_committed_records_the_commit` |
| A parent `task.complete` with an unmerged child is refused with the typed reason, and succeeds after integration or a recorded discard | `px_119_a_parent_cannot_complete_beside_an_unintegrated_child_until_it_is_merged_or_discarded` |
| Every merge effect has a receipt naming the intent hash and both revisions | `px_119_two_branches_…`: authorization and result receipts per commit, both naming the intent; the result names `target_before` and `source` |
| Through production routing, not direct invocation only | `px_119_a_parent_merges_two_conflicting_children_through_a_real_run`: a parent run spawns two children, which conflict; it merges both through the tools and resolves the conflict as the agent |
| A merge without an approval fails the suite | `px_119_a_merge_needs_a_clean_target_and_an_approval` |
| Negative: a mutation that drops the completion gate fails the unmerged-child test | `mutation-check-2026-11-30.txt` |

## Verification (local, macOS arm64)

- `cargo test -p modbit-core --test worktrees_px`: 42 of 42 pass (`worktrees_px-2026-11-30.txt`). The nine PX-119 tests are included.
- `mutation-check-2026-11-30.txt`: each mutation fails its test, and with the source restored all nine PX-119 tests pass.
  - The startup recovery call removed: the new SIGKILL test fails, because the log stays at `STARTED`.
  - Recovery's conflict refresh dropped: it fails, because the transaction resumes as `STAGED`, not `CONFLICTED`.
  - The completion gate dropped (`if false && !open.is_empty()`): `px_119_a_parent_cannot_complete_…` fails.
- `cargo clippy -p modbit-core --all-targets -D warnings`: clean (`clippy-2026-11-30.log`). `cargo fmt --check`: clean.
- The earlier mutation check (`mutation-check.txt`, 2026-10-24, revision 374abcb8) is kept as history.

## Not proven here

- The proof is through the Core's tools, a scripted model and real Git. No live provider run merges children. QUAL-PX-119 does not ask for one.
- `worktrees_px.rs` is not gated by platform, so CI runs it on macOS, Linux and Windows. The per-OS results are retained when the PR's CI completes.

## Graph

NOT_STARTED → AUDITING → IMPLEMENTING → WIRED → REAL_TESTING on this proof, through `tools/graph.py`. E2E_PROVEN and COMPLETE follow the PR's CI on three OSes, the merge, and a green main CI. No release gate is attested.

## CI and merge

- PR 262, CI run 46483061091 on head ccb431c2 (attempt 1): conclusion success, all 19 jobs green (`ci-run-46483061091.json`).
  - Per job, from the logs (`ci-per-os-46483061091.txt`): `worktrees_px` passes 42 of 42 on macOS, Linux and Windows. All nine PX-119 tests pass on each, including the new `qual_px_119_an_external_sigkill_while_git_holds_a_conflicted_merge_resumes_it_whole`.
- Merged to main as 13d836e0 (squash), 2026-11-30.
- Main CI run 46502439135 on 13d836e0: conclusion success, all 19 jobs green on attempt 2 (`main-ci-run-46502439135.json`). `worktrees_px` again passes 42 of 42 on all three OSes, with the nine PX-119 tests (`main-ci-per-os-46502439135.txt`).
  - Attempt 1: the macOS Rust and packaged-desktop jobs were cancelled because GitHub found no macOS arm64 runner ("not acquired by Runner… capacity constraints"), so they ran no test.
  - Attempt 1 also failed one Linux desktop E2E test, `fleet-agents.spec.ts:80` (M6.6), at line 121: `child-goal` was not found within 15 seconds. The test had just counted one live child card. A child that ends between those two assertions has its review take the screen, which removes the whole child list (a local probe after the seal saw this within 1.5 s; afterwards the child sits under the collapsed finished count). That is a race in the test, fixed in PR 264. This merge changed no desktop or Core source, and the same test passed on all three OSes in the PR's run. Attempt 2 reran the failed jobs and they passed.

## Status

REAL_TESTING → E2E_PROVEN → COMPLETE through `tools/graph.py`, with evidence run:gha-46483061091, run:gha-46502439135, commit:ccb431c2, commit:13d836e0 and the CI records. No release gate is attested.
