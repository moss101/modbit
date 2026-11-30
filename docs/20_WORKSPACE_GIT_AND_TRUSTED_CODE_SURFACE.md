# Workspace, Git, Worktrees, Diagnostics, and Trusted Code Surface

> **Authority date:** 2026-09-05  
> **Product:** Modbit — clean-slate implementation dossier  
> **Status vocabulary:** **LOCKED**, **PROVISIONAL**, **EXPERIMENT**, **DEFERRED**, **REJECTED**  
> **Source-of-truth rule:** latest explicit Modbit decision > locked decisions > current dossier > older project documents. Older Code-OSS/Modbit Lite material is historical only when it conflicts with this dossier.


## Canonical workspace

Filesystem + Git revision are authoritative. UI buffers are never canonical because Modbit has no embedded IDE/editor architecture.

**Rejected proposal (DR-PX-2026-10-03-009, `67_WORKSPACE_EDITOR_SPECIFICATION.md`; rejected 2026-11-11 by DR-GOV-2026-11-11-009).** A draft-overlay Workspace Editor was proposed and dropped: it never took effect, so the buffer and editor statements of this document stand as written.

`WorkspaceRevision` is a monotonic Modbit revision linked to Git HEAD, worktree identity and a content fingerprint of changed files. Every CodeReference and ContextPack binds to it.

## Workspace File Service

All model/tool writes use typed operations: read, stat, list, apply patch, atomic replace, create, delete, mkdir and move. Path normalization occurs before policy; symlink traversal is resolved and checked against allowed roots/protected paths. Writes use optimistic revision preconditions to prevent blind overwrite.

## Git strategy

- Coding task defaults to a dedicated branch + worktree.
- Read-only analysis can share immutable snapshot.
- Concurrent builders use separate worktrees.
- Merge/rebase is a typed Git operation with conflict evidence, never hidden shell magic.
- User can choose to merge, export patch/branch, open PR, or discard.

No task writes directly to the user's active worktree unless the explicit permission profile allows it.

## Headless diagnostics

Modbit launches language servers independently of any IDE. `diagnostics` crate manages server discovery/configuration, document sync from canonical files, health, timeout and normalized errors/warnings/symbols. Language capability follows the tiers of `76_LANGUAGE_AND_PLATFORM_SUPPORT_MATRIX.md`: Tier A has language services, Tier B structural parsing with build-output diagnostics, Tier C text-safe edits with configured-command evidence, and Unsupported languages are read-only unless the user opts in per task; degradation is always explicit.

## Trusted Code Surface

Renderer requests immutable file/diff payloads from Core:

```text
CodeViewModel {
  workspace_revision
  file_revision
  path
  content_ref
  syntax_language
  symbols[]
  diagnostics[]
  changed_ranges[]
  evidence_links[]
}
```

Display supports syntax highlighting, line anchors, symbol outline, diff, diagnostics and test/evidence links. It does not own unsaved editor buffers.

## Stale reference handling

A CodeReference carries workspace/file revision. If later edits invalidate the line/symbol mapping, UI marks it stale and asks Core for remapping; agent context must not treat old line numbers as current truth.

## Direct user edits

P0 does not build a general editor. “Open externally” uses OS/editor URI integrations where available. A constrained inline patch action is approved for Beta (DR-PX-2026-09-05, PX-005): it goes exclusively through the canonical ChangeTransaction on the Workspace File Service with revision precondition, path policy after symlink resolution and provenance `user_direct_edit`; it creates no buffer model in any client, and external development-environment adapters use the same command (`29_CLIENT_SURFACES_AND_SOURCE_CONTROL_INTEGRATION.md`). Pull requests from a reviewed result use the typed Git branch push plus the `forge.pr.*` tools as protected external effects (PX-007).

As built (PX-005): `services/modbit-core/src/user_patch.rs` serves `ApplyUserPatch` (doc 30). The task's loop must not be running; the workspace revision the client saw is required and must be current, and an optional file revision (the content hash the review showed) must be too — otherwise `STALE_REVISION` and nothing is opened; the path is resolved through symlinks and checked against the protected patterns before the file is read (`PROTECTED_PATH`, `PATH_OUTSIDE_ROOT`; a symlink named inside the tree that resolves to `.env` is refused as `.env`); `old` must match exactly once at a ladder tier (`NO_UNIQUE_MATCH`); the write is one `ChangeOp::Edit` through `WorkspaceService::apply_transaction` with both preconditions, so the file service advances the revision exactly once; `FileChanged` (provenance `user_direct_edit`, the command id where a tool call id would be) and `UserPatchApplied` land in one transaction under the command record, and a retry with the same command id replays without writing. A code reference bound to the old file revision reads `stale` from `GetCodeView`. Clients: the review surface's per-file "Edit" panel (two fields that are the command's arguments, cleared once the Core answers, re-read from the Core after) and `modbit-cli task patch`. Test: `qual_px_005_a_user_edit_lands_only_through_the_change_transaction`; desktop `e2e/user-patch.spec.ts`.

## Reading the change set leaves the index alone

As built (PX-048, `Repo::diff_worktree_with_untracked`): the change set shows untracked files as additions, computed in a throwaway copy of the index in the git directory. No Changes or review read writes the person's index or refreshes its stat data, so `git status` goes on calling those files untracked and `git clean` removes them. In these surfaces only an explicit stage, unstage, commit or review accept changes the index.

## Hunk attribution and live per-hunk decisions

As built (PX-103, `services/modbit-core/src/hunks.rs`): each hunk of the review projection (`HunkView`) carries the tool call, turn and run that produced it, whether it is attributed, the basis (`CHANGE_TRANSACTION`, `BARRIER_DIFF`, `USER`, `UNATTRIBUTED`), a `hunk_digest` (sha256 over its lines, so a neighbour's revert does not change what the hunk is), a recorded `ACCEPTED` decision and `auto_accept_eligible`. Attribution is a replay of the workspace log over the file: the base (HEAD) text is folded forward through every `FileChanged` the file service recorded and every `BarrierChangeRecorded` the change barrier recorded for a shell or test process (FIX-06: the snapshot diff, with the content after the call kept by reference), and each line remembers the call that wrote it. A file that moved without a recorded call, an unreadable record or a base line that does not resolve leaves lines unattributed: the hunk says so and is never accepted automatically (`UNATTRIBUTED_HUNK`). The barrier record is a separate event type so that undo, the completion gate and verification continue to act only on the file service's own `FileChanged`.

`DecideHunk` (doc 30) is the person's per-hunk decision in any task state, a live run included. REJECT reverts exactly that hunk through the same ChangeTransaction as `RevertChanges` (checkpoint first, file-revision and content-hash preconditions, protected paths refused) and records `HunkDecided` in the same transaction; a decision against a moved file is `STALE_REVISION`, against a hunk that is no longer the one shown `STALE_HUNK`. The agent is told at its next round boundary by a labelled Core notice carrying the person's reason (`HunkNoticeDelivered` records the delivery, so a resumed run does not hear it twice and an undelivered notice is offered again); the run is not restarted. ACCEPT records that a person accepted that exact hunk digest and writes nothing; `AUTO_ACCEPT` is refused for an unattributed hunk.

## Applying a worktree result to the checkout

As built (PX-066, `crates/git/src/apply.rs`, `services/modbit-core/src/apply_back.rs`): a task that ran in its own worktree leaves a candidate, a commit holding the worktree's whole state beside the base it was made from. `ApplyWorktree` (doc 30) brings it to the person's checkout as a file-level three-way operation in four steps. `plan` reads the checkout without writing and classifies each path the task changed: `CLEAN`, `ALREADY_APPLIED`, `AUTO_MERGE` (disjoint text edits merged by `git merge-file`), `CONFLICT` or `UNSUPPORTED` (symlink, submodule), with protected paths flagged. `prepare` turns the plan and the person's option into writes and stores the exact pre-apply bytes of every path it will touch in the object store: the pre-apply checkpoint. `execute` writes one atomic rename at a time. `restore` puts the checkpoint back.

The effect is the governed tool `git.apply.worktree`, so the Capability Kernel asks for an approval bound to the plan digest, which covers the base, the candidate tree, the checkout's head and every per-path fact. The pipeline journals the dispatch and receipts the result; the receipt names the intent hash, and `WorktreeApplied` names the candidate tree and the checkout head before. A plan with conflicts and no explicit option comes back as a typed `ApplyConflictView` and writes nothing. Its options are `CANCEL` (the default), `MERGE_MANUALLY` (conflict markers left in place), `STASH` (tracked and untracked changes stashed, then applied), `OVERWRITE` (conflicting files only), `FULL_OVERWRITE` and `UNDO_AND_APPLY`. An overwrite needs `confirm_paths` naming the files (`OVERWRITE_NOT_CONFIRMED` otherwise, before any approval is asked), and a protected path needs its name typed. A choice is remembered per task only if it is non-destructive. A review revision or plan that no longer matches the checkout is refused with `STALE_REVISION` or `STALE_PLAN` until it is reviewed again.

`WorktreeApplyStarted` is on the log and the checkpoint is stored before the first write. A Core that dies at any point after that finds the apply started and unfinished at startup and restores the checkpoint before any client can read the checkout (`WorktreeApplyRolledBack`): the checkout is the pre-apply state, never a mixture. `UndoApply` (tool `git.apply.undo`, its own approval) is the same restore, all or nothing; a path edited since the apply is `UNDO_CONFLICT` with the `divergent_paths`, and nothing changes. A resend of `ApplyWorktree` is planned again against the checkout as it is: after the apply it is `NOTHING_TO_APPLY`, over a later edit it is a conflict, and after an Undo it asks for a new approval. A replay of the approved effect after a crash between the record and the answer returns the recorded `APPLIED` with `replayed`. The CLI's `worktree list`, `worktree apply` and `worktree undo` are thin clients of the same commands (`apps/cli/src/worktree_verbs.rs`); the desktop's modal is PX-068.

## Merging a child's work into the parent

As built (PX-119, the `crates/git` merge transaction, `services/modbit-core/src/merge_tx.rs`, `crates/tools/src/gitstate.rs`): a parent task brings a child's work, or any branch or revision, into its own checkout through three governed tools. PX-066 above is the other direction, a task's result into the person's checkout.

- `git.merge.prepare { child | source, id }` is a protected write, so it needs an approval bound to its exact intent. It starts a transaction and commits nothing.
  - The target must be clean (`MERGE_TARGET_DIRTY`) and on a branch (`MERGE_TARGET_DETACHED`).
  - A child's source is its worktree as it is: its commits and its dirty files, snapshotted into a commit under `refs/modbit/snapshots/` without touching the child's tree. A child whose worktree holds nothing beyond its base is `NOTHING_TO_MERGE` and settled.
  - A clean merge is `STAGED`. A conflicted one is `CONFLICTED`, with evidence per file: the path, the base, our and their text, the current text and whether conflict markers remain.
- `git.merge.commit { id, message }` is a protected write.
  - A file that still carries conflict markers is refused (`UNRESOLVED_MARKERS`). Each resolution is recorded with its digest and author.
  - The resolved tree then runs post-merge verification: the mandatory checks of the task's pinned verification configuration, or else of the target's committed `.modbit/verification.json` at the pre-merge commit, never the merged tree's own copy.
  - Only a pass commits. A failure is `POST_MERGE_VERIFICATION_FAILED`: the transaction stays open as `VERIFY_FAILED` to be fixed or aborted, and nothing is committed.
  - The result names the pre-merge revision (`target_before`), the source revision and the merge commit (`result_commit`). The pipeline's receipt names the intent hash.
- `git.merge.abort { id | child, discard, reason }` returns the checkout to exactly the pre-merge commit, with nothing staged or conflicted. It is a reversible write, which the default policy runs without asking. A committed transaction cannot be aborted (`MERGE_ALREADY_COMMITTED`).
  - With a child and `discard: true` it also records the decision to drop that child's work (`WorktreeDisposed` with `DISCARDED` and the reason). That is a protected write and needs an approval.

The transaction is on the log as `MergeTransactionRecorded` snapshots: `STARTED`, then `STAGED` or `CONFLICTED`, `VERIFY_FAILED`, and `COMMITTED` or `ABORTED`. Each verification adds a `MergeVerificationRecorded`. `STARTED` is written before Git is touched. At startup the Core reconciles every open transaction with Git:
- if Git had committed the merge, it is recorded as `COMMITTED`;
- if Git still holds the merge, it is resumed as `STAGED` or `CONFLICTED`, with the conflicts Git reports;
- otherwise the checkout is restored to the pre-merge commit and the transaction is `ABORTED`.

A merge never starts on a dirty target, so the restored tree is whole. A merged child's worktree is marked `MERGED`, which settles it for the parent's completion gate (docs/14).

## Verified compound candidate application

Conditional transaction autonomous mutation reuses the existing isolated worktree/checkpoint/change engine. Gate, reviewer and risk evidence binds an exact candidate revision. Escalation explicitly continues from that candidate or restores the base; revisions never merge silently. Compare-and-apply verifies current user/workspace preconditions before accepting the complete patch. A cancelled, failed or stale plan leaves no partially accepted patch; preserve unaccepted evidence and safe recovery. Irreversible external effects use the ordinary Effect Ledger and cannot be undone by worktree rollback. Test EPR-006/007 and their fault scenarios in doc 61.
