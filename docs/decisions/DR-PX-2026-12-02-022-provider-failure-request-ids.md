---
id: DR-PX-2026-12-02-022
title: A provider failure's typed diagnostic names the failed call's request ids, so a person can copy them from the error tray
status: accepted
date: 2026-12-02
supersedes: none
approved_by: owner, chat instruction of 2026-12-02 ("Accept it")
---

# DR-PX-2026-12-02-022: request ids on a provider failure

> **Accepted 2026-12-02** on the owner's chat instruction ("Accept it"), given after reading the proposed text. It re-tiers one slice of PX-060; the rest of that row stays iteration tier.

## 1. Trigger and evidence

PX-060's card scope (docs/62) includes "the error tray with retry and copy of the request id". PX-060 is declared iteration tier: presentation of Core-served figures, with "no new effect, policy, protocol or persistence". The card also says: "a need for a protocol, persistence, policy or main-process change stops the row and re-tiers it by a Decision Record."

The 2026-12-02 audit (`evidence/m10/PX-060/TASK_CARD.md`, PR 265) found that the request id cannot be shown without a change outside that tier:

- **The ids exist inside the Core.** Each model call carries Modbit's own id, `<task id>:<call ordinal>`. It is set in `runtime.rs` (`request.request_id`) and sent to the provider as `x-modbit-request-id` (`crates/providers/src/gateway.rs`). The provider's own id is read from `x-request-id`, `request-id` or `cf-ray` into the live route record, and recorded on the call's `RoutingAttemptRecorded` (`routing_attempt_event`), including for a failed attempt.
- **The failure the person sees does not carry them.** A provider failure ends the run through one call site, `LoopEnd::ProviderFailed(code, message)` handled in `runtime.rs`. It classifies `FailureSource::Provider { code, message }` (`crates/core-runtime/src/diagnostics.rs`), and that arm always writes `evidence_refs: []`.
- **The desktop's other way in also lacks them.** The `task:economics` bridge in `apps/desktop/src/main/main.ts` passes no step or attempt request ids.

## 2. Current behavior

When a provider call fails:

- the run stops with `TaskNeedsAttention` and a typed diagnostic: class, code, user action, recovery path and retryable;
- the desktop's failure block shows that diagnostic, with Retry when the Core says the run is retryable and a copy of the prompt;
- `modbit task status` prints the same diagnostic.

Neither shows a request id. A person reporting a failure to their provider, or to whoever runs their gateway, has nothing to quote.

## 3. Proposed replacement

**The Core puts the failed call's request ids in the provider-failure diagnostic's existing `evidence_refs`, as typed refs.** The surfaces show them and offer a copy.

1. **`LoopEnd::ProviderFailed`** carries the failed call's ids beside its code and message:
   - Modbit's id, always;
   - the provider's id, when the provider returned one before failing.
2. **`FailureSource::Provider`** gains `request_ids: &[String]`. Its arm passes them to `diag` as evidence refs, in this order:
   - `request:<task id>:<ordinal>`, the value the provider received in `x-modbit-request-id`;
   - `provider-request:<id>`.

   Classification is unchanged: class, code, retryable flag, user action and the failure-memory features do not read the refs.
3. **The provider's id is external input** and is checked before it enters the log. It is kept only when it is 1 to 128 printable ASCII characters (`[!-~]`); anything else is dropped, never escaped or truncated. Modbit's own id is built by the Core.
4. **Desktop.** The failure block (`conversation.tsx`, `conv-failure`) shows "Request id" with the ids and a Copy button, and copies them as one line. It reads only the refs whose prefix it knows; other refs stay as they are shown today. This is renderer work on data the renderer already receives, through the `TaskNeedsAttention` event and the `task:status` read that already returns `evidenceRefs`. **No main-process change.**
5. **CLI.** `modbit task status` already prints each evidence ref, so the ids appear there with no change.
6. **Docs, as built.**
   - **docs/30:** the provider diagnostic's refs.
   - **docs/62:** the PX-060 card's tier line names this record for the request-id slice (a locked file, so its commit carries this record's trailer).
   - **docs/65:** an AFW-C09 as-built note.

**Alternatives considered:**

- **B. Pass the economics steps' or routing attempts' request ids through `task:economics`.** Rejected:
  - it is a main-process change, and PX-096 is the row that owns the IPC inventory;
  - a failed call is not a step;
  - the renderer would have to guess which attempt failed;
  - the CLI would not gain the ids.
- **C. New typed fields on the diagnostic message** (for example `request_id` and `provider_request_id` on the wire). Rejected for now: it is a protocol change, with regenerated Rust and TypeScript code and the round-trip gate, for data the documented field already holds. `surface.proto` documents `evidence_refs` as "object hashes / ids that prove the failure". If a later surface needs the ids typed, a new record can add the fields.

**Owner and tier.** The change stays with existing owners and adds no new system:

- the classifier (`core-runtime`, diagnostics) and the run loop (`core-runtime`);
- the renderer (`desktop`).

The Core part is **release-critical**: external input enters the canonical log, and a diagnostic's evidence changes. The renderer part stays iteration tier.

## 4. Migration

None. No persisted schema changes:

- `TaskNeedsAttention` events already on a log keep their empty refs;
- new failures carry the ids;
- replay reads both.

## 5. Compatibility

- **Additive.** A client that ignores evidence refs is unaffected. A client that prints them, such as the CLI and the failure block's "Evidence:" line, shows two more lines.
- **Diagnostics digests.** The record changes no other diagnostic. `ExportDiagnostics` packages carry the refs as they are on the log, and the export's secret redaction is unchanged. A request id is not a secret, and the implementing task confirms the redactor leaves both forms intact.
- **Determinism.** `classify` stays deterministic: the same source, including its ids, gives the same diagnostic.

## 6. Security impact

- **Hostile input.** A provider-supplied header is hostile input. The checks in item 3 above keep control characters, newlines, ANSI sequences and oversized values off the log and out of the renderer and the terminal. The renderer shows the refs as text, never as markup or links.
- **No new reach.** No credential, prompt or response text is added. Modbit's id names only the task and the call's ordinal, which the person's session can already read.
- **Nothing else moves.** No capability, policy, approval or main-process change.

## 7. Test impact

**Release-critical, Core**, in `services/modbit-core/tests/`, with a real Core, a real log and a scripted provider:

- **Error with an id.** The provider fails with HTTP 500 and `x-request-id: req-abc`. The `TaskNeedsAttention` diagnostic's refs are exactly `request:<task>:<n>` and `provider-request:req-abc`, and `<task>:<n>` equals the `x-modbit-request-id` the provider received.
- **Dropped connection.** The provider drops the connection before answering. The refs are only `request:<task>:<n>`.
- **Hostile values.** A provider id with a newline, an ANSI sequence, or 4,096 characters is dropped, and Modbit's id is kept.
- **Restart.** After the Core restarts, `GetTaskStatus` returns the same refs from the log.
- **Mutation.** With the ids left out of `classify`, the first test fails.

**Iteration tier, desktop**, in `apps/desktop/e2e/` (in the packaged subset): the failure block shows both ids, and Copy puts them on the clipboard as one line.

**CLI**, in `apps/cli/tests/`: `modbit task status` on the failed task prints both refs.

**Not covered:** a live-provider leg. A live failure cannot be produced on demand, so the scripted provider stands in, as it does for the other failure clauses.

## 8. Rollback

Revert the implementing commits. Events written meanwhile keep their refs, and every reader tolerates them, because they are strings in an existing list. No data migration is needed either way.

## 9. Approval

Approved by the owner in chat on 2026-12-02 ("Accept it"), in answer to "Accept DR-PX-2026-12-02-022 as drafted?" after the proposed text was sent to them. The record is otherwise unchanged from that text.
