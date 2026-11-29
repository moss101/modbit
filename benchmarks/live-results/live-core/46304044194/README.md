# live-core run 46304044194

- workflow run: https://github.com/moss101/modbit/actions/runs/46304044194 (`live-core`, which=px109,px118, cap 6 USD, branch `px-118-live-leg` at ad26184e)
- model: gemini-3.8-flash (Google, OpenAI-compatible endpoint), endpoint https://generativelanguage.googleapis.com/v1beta/openai
- spend: 4.0141 USD of the 6 USD cap (the sum of the records below)

| row | leg | passed | checks ok | model calls | tokens in/out | cost USD | elapsed s | failed checks |
|---|---|---|---|---|---|---|---|---|
| px109 | compaction | True | 16/16 | 34 | 2353722/4069 | 1.7806 | 130 |  |
| px109 | fallback | True | 5/5 | 32 | 2003524/1220 | 1.5072 | 147 |  |
| px118 | worktree | True | 20/20 | 49 | 950527/3579 | 0.7263 | 390 |  |

## Reading

- **PX-118** passes 20 of 20. The new `the_model_ran_a_command_in_the_worktree` check holds: the model ran 8 shell or test commands of its own in the worktree, while the checkout's tree and HEAD stayed identical. The second task asked for a deletion again; it was declined once, and all four files landed in the worktree after the kill.
- **PX-109** passes both legs. Measured with the fixed count, `model_fetches_through_the_pointer` is a real 0, and the final answer lacks the code word that compaction summarised away. The leg's goal told the model to "call no other tool", which forbade `artifact.range`, the pointer fetch QUAL-PX-109 asks for. The goal now allows `artifact.range` for exactly that purpose, and the next dispatch measures it.
