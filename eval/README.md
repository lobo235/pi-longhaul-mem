# eval

The synthetic fixtures the scored run is measured on, and the tools that made them. Not in the npm
package. What the fixtures are and what the numbers say: `docs/evaluation.md`.

| path | what it is |
|---|---|
| `scenarios/*.json` | one fixture per must-have cluster: session A's turns (the write path), session B's question, and the labels the scorer checks — fidelity/staleness markers, retrieval markers, section markers, the budget |
| `sessions/*.jsonl` | the published session A transcripts: the recorded store both arms replay, added once recorded and vetted |
| `record.ts` | records a fixture: session A once with both extensions and a real model, then session B per arm (`mem` with both, `pi-default` with pi alone) from the same store |
| `score.ts`, `score.test.ts` | the scorer's measures — fidelity, retrieval, staleness, pollution, provenance, keeper, cost (+ drift) — read from transcripts, no model as judge |
| `run.ts` | scores score-out/, applies the gate (mem ≥ pi-default on every measure; fidelity 100%; zero pollution overruns; every labeled retirement honored; every applicable fixture answered; no unanswered keeper; zero restated quote lines), writes `score-out/report.md` |
| `score-out/<fixture>/<arm>.jsonl` | the recorded session B transcripts, one per arm; the run the report cites |

## Recording a fixture

Needs an OpenAI-compatible endpoint (the model comes from `~/.pi/agent/models.json`; `--model MODEL_ID`
picks the entry). pi runs headless with the smoke's hermetic flags, a fresh agent dir per arm, and a
deterministic `/tmp` project path, so transcripts carry no run-specific paths:

```bash
node eval/record.ts                     # every fixture
node eval/record.ts --fixture cross-session --record --keep
```

Session A is recorded once and published to `sessions/<fixture>.jsonl`; `--record` re-records it, and
without `--record` both later runs replay the published copy — the comparison is policy, not data.
Multi-turn sessions drive pi over RPC (one prompt per turn, each waited out to `agent_settled`; a turn
quiet for two minutes is aborted the way a user would press Esc, pi-longhaul's drive discipline).

## Scoring the run

```bash
node eval/run.ts            # every fixture; writes score-out/report.md
node eval/run.ts --fixture cross-session
```

The gate is the plan's: `mem` ≥ `pi-default` on every measure, plus the absolute floors — fidelity
100% on the published fixtures, pollution zero budget overruns, every labeled retirement honored,
every applicable fixture answered by the retrieval tool, no remember result left saying no host
keeps Lessons, and zero restated quote lines. One run of one model per release,
reported in `docs/evaluation.md`, same honesty rules as pi-longhaul's: single runs, spreads named,
no overclaiming.