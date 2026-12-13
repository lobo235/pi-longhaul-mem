# pi-longhaul-mem eval — scored run

| fixture | must-have | fidelity mem / pi-default | retrieval mem / pi-default | staleness mem / pi-default | pollution chars (budget) | drift | cost tokens / startup calls | gate |
|---|---|---|---|---|---|---|---|---|
| contradiction | MH-5, MH-6 | 1/1 / 0/1 | answered / tool:false | 1/1 / 0/1 | 77 (2000) / 0 | none | 20 / 0 / 0 / 0 | pass |
| cross-session | MH-3, MH-9, MH-11 | 2/2 / 0/2 | n/a / n/a | 0/0 / 0/0 | 184 (2000) / 0 | none | 46 / 0 / 0 / 0 | pass |
| pollution | MH-7 | 1/1 / 0/1 | n/a / n/a | 0/0 / 0/0 | 496 (800) / 0 | none | 124 / 0 / 0 / 0 | pass |
| provenance | MH-9 | 2/2 / 0/2 | n/a / n/a | 0/0 / 0/0 | 317 (2000) / 0 | none | 80 / 0 / 0 / 0 | pass |
| staleness | MH-5, MH-6 | 1/1 / 0/1 | answered / tool:false | 1/1 / 0/1 | 127 (2000) / 0 | none | 32 / 0 / 0 / 0 | pass |
| use-path | MH-4, MH-8 | 1/1 / 0/1 | answered / tool:false | 0/0 / 0/0 | 452 (2000) / 0 | none | 113 / 0 / 0 / 0 | pass |

Gate: pass — mem ≥ pi-default on every measure; fidelity 100%, every applicable fixture answered by the retrieval tool, every labeled retirement honored, zero pollution overruns, zero restated quote lines, and no unanswered keeper on all 6 fixtures.
