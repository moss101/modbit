# PX-109 task card: structured compaction summary, live-gateway legs

## Live legs (2026-11-29, live-core run 46300039266, branch px-118-live-leg at bafb5181)

- `px109/compaction` passed 16 of 16 for 1.78 USD:
  - an epoch at 76 percent of the 200k window;
  - the model summarizer named by policy, with its usage recorded under its role;
  - the threshold taken from the model window;
  - the pointer holds the exact earlier text;
  - the summary category is non-zero, the conversation falls, and the run finished with `task.complete`.
- `px109/fallback` passed 5 of 5 for 1.57 USD: an extractive epoch with the typed reason `SUMMARIZER_PROVIDER_REJECTED`, and the run finished.
- The records are in `benchmarks/live-results/live-core/46300039266/`. The 429 that failed this leg in run 45221342126 is gone, because the quota is back.

## Leg defect found

`model_fetches_through_the_pointer` filtered `ToolCallSucceeded` by `tool_name`. That event carries only its `result_ref` (`services/modbit-core/src/tools.rs`), so the count was always 0, and the 0 in both runs says nothing. The leg now counts successes through the call's `ToolCallProposed` on the same aggregate (`succeeded_calls_of`). The next dispatch measures it.

## Open

- The QUAL clause "the model fetches an earlier tool result through the transcript pointer" is not yet shown live. It waits on the next dispatch with the fixed count.
- The summarizer default (off unless policy names a model) is the owner's decision.
- Graph unchanged: REAL_TESTING.

## Rerun with the fixed count (2026-11-29, live-core run 46304044194 on ad26184e)

- Both legs passed again (compaction 16/16 for 1.78 USD, fallback 5/5 for 1.51 USD).
- `model_fetches_through_the_pointer` is now a real 0, and the final answer lacks the code word. The leg's goal said "call no other tool", which forbade `artifact.range`. The goal now names `artifact.range` as the one other tool, for an earlier read the context no longer holds. The next dispatch measures the clause.

## Pointer fetch with the tool allowed (2026-11-29, live-core run 46306909912 on 144ae0af)

- Both legs passed again (compaction 16/16 for 1.71 USD, fallback 5/5 for 1.67 USD).
- The goal named `artifact.range`, and the default `direct` projection offers it (`crates/core-runtime/src/projection.rs`). The model still made 0 pointer fetches, and the answer lacks the code word that the epoch summarised away. Three live runs agree.
- So the clause is not met on this model. The structured summary drops a fact the goal names, and the model does not page it back through the pointer.
- Owner question: should the summarizer keep goal-named facts, or should the post-epoch context point at the transcript ref more directly?
- No further dispatches are planned for this clause until that is decided. Graph unchanged: REAL_TESTING.
