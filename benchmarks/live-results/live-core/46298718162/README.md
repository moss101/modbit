# live-core run 46298718162

- workflow run: https://github.com/moss101/modbit/actions/runs/46298718162 (`live-core`, which=px103, cap 3 USD, branch `px-103-live-leg` at b1f87c97)
- model: gemini-3.8-flash (Google, OpenAI-compatible endpoint), endpoint https://generativelanguage.googleapis.com/v1beta/openai
- spend: 0.0576 USD of the 3 USD cap (the sum of the records below)

| row | leg | passed | checks ok | model calls | tokens in/out | cost USD | elapsed s | failed checks |
|---|---|---|---|---|---|---|---|---|
| px103 | hunks | True | 43/43 | 7 | 74801/392 | 0.0576 | 50 |  |

## Reading

- **PX-103** passes 43 of 43 on the live gateway:
  - the three write routes (`change.apply`, a shell `>>` redirect, a test runner through `shell.exec`), each hunk naming its call;
  - stale decisions refused on a moved revision and on a changed hunk;
  - an outside write shown unattributed, blocking auto-accept;
  - a live reject reverting exactly that hunk by hash while the run stays live, with the agent told once;
  - a SIGKILL after the reject's ack, recovering to one decision, one revert and one notice after the resume;
  - the agent going on and finishing.
- The first dispatch, 46295828543, failed only because the leg matched `>>` in the raw arguments while the gateway writes `>`; fixed in b1f87c97.
- Note: after completion, the status still names the restart's attention (`APPROVAL RESTART_AWAITING_APPROVAL`). This is the stale-attention finding already on the card; no check depends on it.
