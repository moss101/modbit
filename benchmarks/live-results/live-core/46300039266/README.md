# live-core run 46300039266

- workflow run: https://github.com/moss101/modbit/actions/runs/46300039266 (`live-core`, which=px059,px109,px118, cap 8 USD, branch `px-118-live-leg` at bafb5181)
- model: gemini-3.8-flash (Google, OpenAI-compatible endpoint), endpoint https://generativelanguage.googleapis.com/v1beta/openai
- spend: 4.0781 USD of the 8 USD cap (the sum of the records below)

| row | leg | passed | checks ok | model calls | tokens in/out | cost USD | elapsed s | failed checks |
|---|---|---|---|---|---|---|---|---|
| px059 | accounting | True | 27/27 | 9 | 75004/151 | 0.0568 | 171 |  |
| px109 | compaction | True | 16/16 | 34 | 2353332/3758 | 1.7791 | 119 |  |
| px109 | fallback | True | 5/5 | 33 | 2093866/1216 | 1.5750 | 180 |  |
| px118 | worktree | True | 19/19 | 45 | 870078/3922 | 0.6673 | 535 |  |

## Reading

- **PX-059** passes on the live gateway. The estimator counted 9737 against the provider's 9821, 85 bp off against the 2500 bp declared, so the PR 251 fix holds for Gemini's tokenizer. The run of 45221342126 missed by 46 bp. The window moved through the catalog entry, because the gateway key serves one priced model. The switch to a second model is proven on the real Core by `qual_px_059_the_categories_sum_to_the_provider_reported_total_and_the_window_is_the_models` (64k to 16k).
- **PX-109 compaction** passes: an epoch at 76 percent of the 200k window, model summary installed, the run finished with `task.complete`. **PX-109 fallback** passes: extractive epoch, typed reason `SUMMARIZER_PROVIDER_REJECTED`. The count `model_fetches_through_the_pointer: 0` is not a measurement. The leg filtered `ToolCallSucceeded` by a `tool_name` that event does not carry, so it always counted 0. It is fixed on this branch (`succeeded_calls_of`), and the next run measures it.
- **PX-118** passes 19 of 19. The model asked for a deletion in the second task again (`ALWAYS_ASK:DELETION`). The leg declined it once, and all four files landed in the worktree after the kill. The record does not show whether the model itself ran a shell command or test in the worktree, a QUAL-PX-118 clause, so the leg now checks it (`the_model_ran_a_command_in_the_worktree`) for the next run.
