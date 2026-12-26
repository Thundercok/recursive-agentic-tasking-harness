# Do chats affect each other's work? First look

Date: 2026-12-26. Question: when one chat edits what another chat left behind, does it go worse than working alone?

## Answer

Maybe, by about 11 points on RAT's "rejected" verdict; the data cannot settle it. The better supported cost is
**rediscovery**: the next agent pays to work out what the last one did. Try a short note between chats before any graph.

## RAT's own logs

612 edits with a diff, 95 chats, 12 projects. An edit counts as "other chat" when the last edit of one of its files
in the past 24 hours came from another chat.

| Outcome | Fresh file | Same chat | Other chat | Other minus same, 95% CI |
|---|---:|---:|---:|---|
| Turn rejected | 14% | 11% | 25% | +1.5 to +29 points |
| Next message is a correction | 0.8% | 0.6% | 2.2% | -0.6 to +5 |
| 20% or more of its lines gone within a day | 19% | 23% | 13% | -19 to -0.4 |
| It removed lines the previous edit added | - | 47% | 20% | -35 to -18 |

Matched on project, edit size and place in the chat, the difference in rejections is +10.6 points, 95% CI -0.4 to +20.1.

- Against it: the interval touches zero, the gap is smaller in the second half of the period (16% vs 7%), and for most
  rejected turns the run log holds no reason. Where claims were recorded, the most common was a contradicted test claim.
- Nothing shows chats wrecking each other: work on another chat's files is reworked less, not more.
- Simultaneous clashes are rare: 27 of 1,614 agent runs overlapped a chat of the same project and edited the same file.
- Contact over time is common: 264 of 624 code turns edited a file another chat had edited within 24 hours. Some of
  that is the same work continued in a new chat; the logs do not tell which.
- Only RAT is counted, and about half the logged runs have no chat.

## What others found (abstracts read, not the full papers)

- [Handoff Debt](https://arxiv.org/abs/2606.02875), June 2026. 724 takeover runs per model. Giving the next agent context
  cut median steps by 20-59% and prompt tokens by 42-63% against the repository alone. Solve rates moved less.
- [Passes Alone, Fails Together](https://arxiv.org/abs/2609.25396), September 2026. In mined Django pull request pairs, 1 of 834
  runs showed interference; in tasks built to interfere, 97%. One message describing the other change recovered 82%.
- [AI Agent Pull Requests on GitHub](https://arxiv.org/abs/2607.04697), July 2026. Of 747 pairs open at the same time, 19.8%
  conflicted when one agent wrote both, 41.7% when two different agents did.
- [Before the Pull Request](https://arxiv.org/abs/2606.19616), June 2026. A shared log of who does what cut repeated work from
  78% to 0% in the authors' own test of their own tool.
- [Why Do Multi-Agent LLM Systems Fail?](https://arxiv.org/abs/2503.13657), 2025. 14 failure modes in 3 groups; misalignment
  between agents is one of the three.

## What to try

One line in the prompt when a turn is about to work on a file another chat changed in the last 24 hours: which chat, when,
what for, and whether its check passed. No model call. RAT already stores all four.

Judge it on input tokens and rejected turns, with the note on for half of such turns at random. Drop it if neither moves.
A graph is worth drawing only if these notes turn out to be common and useful.
