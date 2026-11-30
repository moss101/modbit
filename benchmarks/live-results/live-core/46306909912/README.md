# live-core run 46306909912

- workflow run: https://github.com/moss101/modbit/actions/runs/46306909912 (`live-core`, which=px109, cap 5 USD, branch `px-118-live-leg` at 144ae0af)
- model: gemini-3.8-flash (Google, OpenAI-compatible endpoint), endpoint https://generativelanguage.googleapis.com/v1beta/openai
- spend: 3.3788 USD of the 5 USD cap (the sum of the records below)

| row | leg | passed | checks ok | model calls | tokens in/out | cost USD | elapsed s | failed checks |
|---|---|---|---|---|---|---|---|---|
| px109 | compaction | True | 16/16 | 34 | 2263322/3850 | 1.7119 | 171 |  |
| px109 | fallback | True | 5/5 | 34 | 2215726/1355 | 1.6669 | 217 |  |

## Reading

- Both PX-109 legs pass again: compaction 16/16 with an epoch at 73 percent of the 200k window; fallback 5/5.
- With the goal now naming `artifact.range` for an earlier read the context lost, and the default `direct` projection offering it, the model still made **0** pointer fetches. The final answer again lacks the code word the epoch summarised away. On gemini-3.8-flash the structured summary does not keep the goal's code word, and the model does not fetch it back. Three runs (46300039266, 46304044194, this one) agree.
- The QUAL-PX-109 clause "the model fetches an earlier tool result through the transcript pointer" is therefore not shown live. Whether the summarizer should carry goal-named facts, or the pointer should be offered more directly after an epoch, is a design question for the owner.
