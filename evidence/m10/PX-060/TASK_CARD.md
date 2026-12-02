# PX-060 task card: context ring, usage summary and the docked usage, limit and offline trays

## Identity

- Task: PX-060, REQ-PX-060, QUAL-PX-060 / PX-E2E-060, owner desktop, milestone M10, release RELEASE_ZERO.
- Related preserved requirements: REQ-EV-0035, REQ-EV-0131.
- Specification rows (doc 65): AFW-C09, AFW-D12, AFW-H02, AFW-H03, AFW-H04, AFW-H06; placement under DR-PX-2026-11-11-021 MWS-07 (trays above the composer box, the ring under it).
- Branch: px-060-context-ring from main 1f2c895b, 2026-12-02.
- Evidence tier: iteration, as the card declares (presentation of Core-served figures and typed error classes; no new effect, policy, protocol or persistence). Proof of record: unit and component tests plus the packaged UI smoke suite against a real local Core, and accessibility checks (doc 83).

## Selection

`graph.py goal` lists PX-060 in wave 0 with nothing waiting: PX-045 and PX-059 are COMPLETE. It is the only open wave-0 row not held by an owner decision.

## Audit (from the renderer to the Core)

Classification: **IMPLEMENTED-PARTIAL**, as the 2026-11-07 audit found (`evidence/m10/graph-audit-2026-11-07/reports/group-B-composer-approvals.md`). Re-traced at 1f2c895b:

- **Ring and its tray** (`src/renderer/context/ring.tsx`, `model.ts`): used over window from the Core's `contextAccounting`. The tray lists the Core's categories with a segmented bar, and has a usage summary under the auto, always and never setting. Proven unpackaged in `e2e/context.spec.ts:45`, after a compaction in `qual-gaps.spec.ts:173`, and across a model switch in `qual-gaps.spec.ts:202`.
- **Limit tray** (`tray-director.tsx` `BudgetTray`): docked on the Core's typed `BUDGET_EXHAUSTED`. It raises caps through `SetTaskBudgets`, which the budget policy decides (`crates/policy/src/budget.rs`: ceiling refusal, exact-intent approval, fail closed). Proven in `context.spec.ts:133`, `:223` and `:263`.
- **Offline tray**: keyed on the Core connection's state only (`model.ts` `trayPlan`). Proven by killing the Core (`context.spec.ts:306`).
- **Error surface**: the conversation's failure block (`conversation.tsx` `conv-failure`). It shows the Core's typed class, code, user action and recovery path, a Retry when the Core says the run is retryable, and copy-prompt. Retry starts one run (`qual-gaps.spec.ts:254`). Placement is the approved board's error component (research boards, Components).
- **Policy tray** (AFW-H02): the composer's `PolicyTray` (PX-056 owns the picker).

First missing links, recorded before any change:

1. **Limit tray stages and lower cost.** It has no staged outcomes and no "continue at lower cost" action. Its text is only the Core's detail. The Core has the pieces:
   - the policy's three outcomes: raise within the ceiling, approval when asked, and refusal above the ceiling;
   - the router's cost objective, `SetExecutionPreference` `OBJECTIVE_PROFILE_COST`, already bridged as `composerSetPreference`.
2. **Ring tray.** It has no link to the context inspector, as the card's scope requires.
3. **Offline tray.** It never reacts to the network, only to the Core process.
4. **Missing tests:**
   - "sending fails with the cause" while offline;
   - "a tray that traps Enter";
   - each category checked against the Core's own figure (`context.spec.ts` compares sums);
   - none of the PX-060 tests run in the packaged subset (`playwright.packaged.config.ts` `PACKAGED_SUBSET` has no `context`).

Not reachable in this tier:

- **Copy of the request id** (card scope: "the error tray with retry and copy of the request id"). The Core records a failed call's provider request id on its routing attempt, from the live route record (`runtime.rs` `routing_attempt_event`). Modbit's own id per call is `<task>:<ordinal>` (`x-modbit-request-id`). But the typed provider diagnostic carries only a code and a message (`core-runtime/src/diagnostics.rs` `FailureSource::Provider`), and the desktop's economics bridge passes no step request ids (`main.ts` `task:economics`). Either route is a Core diagnostic or main-process change, which the card says stops the row and re-tiers it by a Decision Record.
- **The live-gateway leg.** `live-core` runs Core legs only, and no workflow drives the desktop against the gateway. PX-059 proved the Core's figures on the live gateway (runs 46300039266, 46362934335, 46377831164).

## Change (renderer and tests only: no Core, protocol, persistence, policy or main-process change)

- **Limit tray** (`tray-director.tsx` `BudgetTray`, `model.ts`):
  - **Staged outcomes.** The tray lists them in the budget policy's order (`BUDGET_STAGES`):
    - raise the cap (applied, or held for approval when the organisation asks);
    - continue at lower cost;
    - stop at the ceiling (refused, and no approval lifts it).
  - **Mapping.** The reference design's slower pool has no Modbit equivalent; its automatic switch maps to the router's cost objective, and its hard block to the ceiling.
  - **Continue at lower cost.** It records `OBJECTIVE_PROFILE_COST` through the existing `composerSetPreference` (`SetExecutionPreference`), says what the router did with it (`lowerCostNote`), then raises through `SetTaskBudgets`, which the policy decides, and resumes. Lower cost alone cannot continue past a spent cap, so it needs the new cap as a raise does.
  - **Enter.** Enter in a cap field is the tray's primary action, Raise and continue.
- **Ring tray** (`ring.tsx`): an "Open the context report" link.
  - Beside the conversation it opens Task details and the context inspector, and focuses it.
  - Where the rail lives under More (a task area of 800 px or less), it opens More first (`conversation.tsx`, `details-rail.tsx`).
  - With no packed context it says the inspector is empty.
- **Network offline tray** (`model.ts` `trayPlan`, `tray-director.tsx` `useNetworkOnline`):
  - It docks when the operating system reports no network (`navigator.onLine` and its events), beside the Core-offline tray rather than in place of it.
  - Open conversations stay readable. Sending still goes to the local Core, so a turn that needs the model fails with the Core's typed cause.
- **Packaged subset** (`playwright.packaged.config.ts`): `context` is added, so CI's packaged job runs the PX-060 suite on the packaged app on macOS, Linux and Windows.

## Acceptance (QUAL-PX-060), clause by clause

All tests below are in `apps/desktop/e2e/` and run against a real Core, a real SurfaceProtocol and a scripted OpenAI-compatible provider.

| Clause | Proof |
| --- | --- |
| The ring tracks the Core's percent as a turn grows | `context.spec.ts` "the ring shows the Core's usage": 40,000, then 340,000 of 400,000 tokens, `data-percent` 85, and the ring checked against the Core's `usedBp` |
| …and after a compaction | `qual-gaps.spec.ts` "after a compaction the ring and the tray still equal the Core's accounting" |
| The tray's categories equal the Core's breakdown | `figuresMatchCore`: each category's name and tokens in the Core's order, the total and the ring against `contextAccounting`. This is no longer only a sum. A mutation that swaps figures between categories, with the sum unchanged, fails it. |
| Limit tray with the staged text; its actions call the budget policy | "BUDGET_EXHAUSTED docks a limit tray": the three stages in order. "a raise above the organisation's ceiling…": ceiling refusal, which survives a Core kill. "a raise that policy sends for approval…" |
| Continue at lower cost | "Continue at lower cost records the router's cost objective…": it is refused without a cap, with nothing recorded. Above the ceiling the objective is COST and the raise is refused, with the cap unchanged. Within the ceiling it resumes, with cap 3,600,000 and objective COST. |
| Offline tray with the network cut; the transcript stays readable; sending fails with the cause | "with the network cut the offline tray docks…": `setOffline(true)` and a provider whose connections are dropped. The tray is up, the transcript is visible, and the follow-up turn fails with the Core's provider cause. With the network back, the tray goes. |
| The error tray retries once | `qual-gaps.spec.ts` "a provider failure shows the Core's cause with Retry; Retry (even double-clicked) starts one new run" |
| Negative: a tray that traps Enter fails | "with the limit tray docked Enter is never a dead key". `composer.spec.ts` covers the policy tray (PX-056). |
| Negative: a limit action that changes a budget without the policy's approval is refused | the ceiling and approval tests above; lower cost above the ceiling |
| Negative: colour-only status fails axe | `accessible()` on each tray, including the new offline tray and the lower-cost refusal |
| Negative: a stale figure after a model switch fails | `qual-gaps.spec.ts` "the ring shows the Core's figure for the task's own model across a model switch" |

## Verification (local, macOS arm64, unpackaged, real Core built at 1f2c895b)

- `context.spec.ts`: 9 of 9 pass (`context-spec-2026-12-02.txt`).
- The specs that touch the trays, ring or rail pass 30 of 30 (`related-specs-2026-12-02.txt`): awl, gallery-controls, keyboard, px-201-details-rail, px-200-task-view, qual-gaps, supervision and wave4.
- Desktop unit tests: 489 of 489. `model.test.ts`: 8 of 8 (`unit-2026-12-02.txt`). `tsc -p apps/desktop/tsconfig.json`, which includes `e2e/`, is clean.
- `mutation-check-2026-12-02.txt`: each of five mutations fails its test, and the restored source passes 9 of 9.
- **Screens** (`screens/`, 1280×800, light): a real app and a real Core.
  - `limit-tray.png`: the limit tray with its stages.
  - `limit-tray-lower-cost-refused-at-ceiling.png`: the routing note, the ceiling refusal, and the model chip reading "Auto Cost".
  - `network-offline-tray.png`, `context-tray-with-report-link.png` and `context-report-opened.png`.
  - No approved board draws these trays. The boards show only the Core-disconnected and task-failed states, which are unchanged.
- **Chip check.** A first capture caught the composer's model chip still reading "Auto Balance" just after lower cost was recorded. The chip refreshes on the `ExecutionPreferenceSet` event within one second. The lower-cost test now waits for "Cost", so a chip that stays stale fails. The mutations:
  - the network tray dropped;
  - lower cost never asking the router;
  - the categories showing each other's tokens with the sum unchanged;
  - Enter in a cap field dead;
  - the report link asking for nothing.

## Not proven here

- **Copy of the request id.** This is out of this tier, as the audit records; it needs a Decision Record for the Core diagnostic or main-process route. The failure block keeps Retry and copy-prompt.
- **A live-gateway leg for the desktop.** None exists. The Core's figures on the live gateway are PX-059's proof.
- **The packaged leg.** It runs in CI's packaged job; no packaged build was made locally, because packaging can download Electron artifacts.
- **The limit tray's stages** are static text describing the policy (AFW-H03 is STATIC). The Core decides each case.

## Graph

NOT_STARTED → AUDITING → IMPLEMENTING → WIRED → REAL_TESTING on this proof, through `tools/graph.py`. The row stays at REAL_TESTING after the PR's CI, until the request-id copy (a Decision Record) and a desktop live-gateway leg are settled. No release gate is attested.

## CI and merge (PR 265)

- **PR 265 CI.** Run 46825732694 on head 2bde122e (attempt 1): conclusion success, all 19 jobs green (`ci-run-46825732694.json`).
- **Per job, from the logs** (`ci-desktop-per-os-46825732694.txt`): the nine context tests pass in all six desktop jobs, 54 of 54:
  - the unpackaged desktop E2E on macOS, Linux and Windows;
  - **the packaged app** (UNSIGNED test build, starting the Core it carries) on macOS, Linux and Windows.
- **Merge.** Merged to main as 4a429b32 (squash), 2026-12-02.

## Request-id slice (DR-PX-2026-12-02-022)

The owner accepted DR-PX-2026-12-02-022 in chat on 2026-12-02 ("Accept it"). The request-id copy that this card left out is built under it in PR 266, and recorded in `DR-022.md`:

- the Core names the failed call's request ids in the provider failure's diagnostic;
- the failure block shows them with Copy;
- the CLI prints them.

## The network-cut test's race (main run 46837560372)

Main CI on PR 265's merge commit (4a429b32) failed one test in the packaged macOS job: `context.spec.ts:410`, the network cut (`ci-fix-2026-12-02.txt`, section 2). It had passed in all six desktop jobs on the PR.

- **Cause.** A race in the test, not in the product:
  - the scripted model answered every call with text only, which does not finish a task;
  - on the fast runner the run's next turns all answered before the test cut the network;
  - so the Core's stall rule stopped the run after three turns without progress, waiting for a person;
  - the message sent while offline was then queued until Resume, and no call failed.

  The screenshot at close shows three "Hello." turns, the stall notice and the queued message.
- **Fix** (in PR 266, which carries main). Two changes to the test:
  - **The second call is held.** The provider answers the first call, then holds every later call open until the test ends. The run's next call is the one the cut drops. The run stops with the Core's provider cause, naming the failed call.
  - **Sending is proven to start a turn.** The test waits for the composer to offer Resume, then sends while offline. The new turn's call must fail with a new request id. Before, the test only checked that some failure was on screen.
- **Checks** (`ci-fix-2026-12-02.txt`, section 3). Each check is a temporary edit, restored afterwards:
  - **A.** With the cut made 3 s late, the test passes.
  - **B.** With the cut 3 s late and no hold, it fails as CI did.
  - **C.** With a message sent to a waiting task never starting a turn, it fails on the request id.
  - **Repeats.** 10 of 10.
- **A second race, found while repeating** (1 of 5 before the Resume wait). Pressed the moment the failure appears, Enter can queue the message instead of starting a turn. The composer reads the Core's queue state, which can still report the run alive for a moment. The message is not lost: the queue says it runs when the task runs again, beside Resume. The test now waits for Resume, as a person would see it. Whether the composer should start a turn from the event alone is a question for the composer's rows, not changed here.

## CI and merge (PR 266)

- **PR 266 CI.** Run 46860450934 on head 413ce62e (attempt 1): conclusion success, all 19 jobs green (`ci-run-46860450934.json`).
- **Per job, from the logs** (`ci-desktop-per-os-46860450934.txt`): all ten context tests pass in all six desktop jobs, 60 of 60, on the unpackaged desktop E2E and the packaged app on macOS, Linux and Windows. They include the network cut with its fix and the request-id test. `states.spec.ts` passes on all three OSes.
- **Merge.** Merged to main as f9dd41dc (squash), 2026-12-02.
- **Main CI** on f9dd41dc: run 46873133101 (`ci-run-46873133101.json`, `main-ci-f9dd41dc.txt`). 17 of 19 jobs green after one rerun of the cloud job (`qual_m8_2`, a worker-failover timeout in `apps/cloud-worker`, passed on attempt 2). The locked-files check fails on that run: the squash message put the `Decision-Record:` trailer in a middle paragraph. The change is authorized by the accepted record in the same commit, and history is not rewritten (details in `DR-022.md`). The summary job fails with it.
- **Main CI after the record.** Run 46890615664 on 05b77c9b, the commit that recorded PR 266 (`ci-run-46890615664.json`): conclusion success, 19 of 19 jobs, attempt 1. It is the first green main run with PR 266's code, and its packaged macOS job includes the network-cut test that failed on 4a429b32.

## Status

REAL_TESTING. One thing is open:

- **A desktop live-gateway leg** must be settled. QUAL-PX-060 asks for one, and none exists. The Core's figures on the live gateway are PX-059's proof. It needs either a capped live run on the packaged app or the owner's waiver.

The request-id slice is built and merged (DR-PX-2026-12-02-022, PR 266). No release gate is attested.
