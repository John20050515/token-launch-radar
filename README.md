# Token Launch Radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/John20050515/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/John20050515/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)


An entry for make.fun's "Build the best token launch radar" bounty.

`main.ts` reads the sealed DefiLlama snapshot (`/input/snapshot.json`), scores every pre-token
protocol it may rank, and writes:

- `/output/board.json` — the ranked board (watchlist covered in full, plus the early radar)
- `/output/data.js` + `dashboard/` — a static, offline dashboard: sortable board, category and
  watchlist filters, a per-protocol detail view with the model's arithmetic and a farm plan
- `/output/screenshots/` — the board, a detail view and a filtered view
- `/output/dossier.json` — written with the vendored `vendor/makefun-board.ts`

## The model (radar-2-peer)

Implied value is calibrated, not asserted. The snapshot's tokenised protocols report a market cap
over TVL per category; a pre-token protocol is scored with its category's median multiple
(winsorised to [0.02, 1.5], shrunk toward the global median when a category has few peers), damped
seven-day growth, and a maturity term for time run with no token:

```
implied = round( tvl_usd x multiple(category) x growthMult x maturityMult )
```

Run it outside the grader with:

```
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <dir-or-file>
```

Node 22.18+, standard library only. MIT licensed (see LICENSE).
