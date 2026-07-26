# tidepool

A constant-product (`x·y=k`) automated market maker for a three-resource game
economy — wood, stone and gold — built as a **working simulator rather than a
mockup**, so the numbers that matter can be watched before any of this touches
a game engine.

**→ [melvincarvalho.github.io/tidepool](https://melvincarvalho.github.io/tidepool/)**

Static, no build step, no dependencies, no server. Open `index.html` and it
runs.

## Why

[Tideholm](https://nostr.social/tideholm/) has a merchant that trades resources
at fixed ratios. A pool is more interesting: prices move with scarcity, deep
reserves make trade cheap and thin ones make it expensive, and players who
supply liquidity earn from the ones who use it.

But an AMM is all parameters, and the wrong ones are only obvious in motion.
Hit **Run** in the simulate panel to play a day of trading against whatever
seed is loaded, and see whether it equilibrates or drains one-sided.

## What tuning against the real season showed

The defaults here are not chosen by hand. They come from replaying a week of
the live Tideholm world — 82 islands at their actual building levels, with
demand taken from the cost of every building and unit that has actually been
paid for — against the pool.

Three findings, in order of how much they changed the design.

**1. Gold is over-produced, so the pool is a gold sink.** Gold is 17.3% of what
the world produces but only 10.4% of what it spends, because buildings and
units are overwhelmingly priced in wood and stone. The vaults agree: 16.0M gold
sitting against 5.0M wood and 6.0M stone. So a pool prices gold *below* wood,
and the fair rate is about **1 gold = 0.6 wood** — not the 2.22 the base
production rates imply.

Two independent methods landed within 6% of each other:

| Method | 1 gold, in wood |
|---|---|
| Analytic — value as demand ÷ supply, per resource | 0.586 |
| Empirical — a week of the real economy, from four different starting ratios | 0.62 |

**2. The seed ratio matters much less than expected.** Started at 1:1:1,
2.22:1, 8:1 and 20:1, the price converged on ~0.62 within a week every time.
The economy drags it there regardless. Seeding at the tuned ratio is worth
doing — drift 1.06× against 0.28× for the base rates — but a wrong seed
self-corrects rather than breaking anything.

**3. A per-swap drain cap does not protect a reserve, and a reserve floor
does.** With everyone dumping gold and buying stone, the pool gets stripped:

| Remedy | Stone left after a week |
|---|---|
| Deeper pool — 8 hours of world production (16.6M units) | 0.6% |
| Bigger fee — 10%, which barely moved the trade count | 0.0% |
| **Reserve floor at 25% of the seeded amount** | **25.0%** |

The cap is proportional, so it slows a single trade but cannot stop a sustained
one-way flow — 0.7ⁿ still reaches zero, and over ~10,500 trades it does. The
floor is measured against the *seeded* amount instead of what is left, which is
why it holds. It is also the honest signal: when a reserve parks on its floor,
the pool is telling you the economy is lopsided.

That last point is a Tideholm balance finding as much as a pool finding. A pool
would work; it would also spend most of its life pinned against the gold side,
until gold production or gold costs are rebalanced.

## What is in here

```
amm.js                   the maths — pure, no DOM, no clock, no dependencies
app.js                   UI wiring: DOM ⇄ amm.js, plus localStorage
index.html               the page
style.css                parchment and brass, Uniswap's shapes
tune-against-season.mjs  where the defaults came from — re-derives them from a real world.json
```

The tuning script is committed so the numbers above can be checked rather than
taken on trust:

```sh
WORLD=path/to/world.json node tune-against-season.mjs
```

`amm.js` is deliberately isolated so that whatever survives tuning here can be
lifted into a game engine unchanged and unit-tested on the way:

```js
import { quote, applySwap, addLiquidity, simulate } from './amm.js';

const pool = { wood: 4000, stone: 3600, gold: 6800 };
quote(pool, 'wood', 'gold', 500);
// { out: 754.6, impact: 0.13, effPrice: 0.66, spotPrice: 0.59, capped: false, ... }

// A floor is per-resource and absolute, so callers decide what it is measured
// against — here, 25% of the seeded amount.
quote(pool, 'gold', 'stone', 99999, { floor: { wood: 1000, stone: 900, gold: 1700 } });
// { out: 1080, capped: true, cappedBy: 'floor'|'cap', used: ..., ... }
```

Three resources share one pool, but a swap only ever touches the two reserves
involved, so each pair behaves as its own curve. Fees are taken off the input
and stay in the pool, which is what makes LP shares appreciate.

## Liquidity

Deposits are taken in proportion to the current reserves and mint shares
against the pool; withdrawal burns them for a proportional slice of every
reserve. Because fees never leave, a share is worth slightly more each time
somebody trades.

Deposit at one price and withdraw at another and you will find less of the
resource that got dear and more of the one that got cheap — impermanent loss.
That is not a bug in the model, it is the cost of providing liquidity, and it
is worth seeing it happen before shipping it to players.

## Scope

This is a **simulator and a proof of concept**. It models resources inside a
game and nothing else. There is no withdrawal path to anything redeemable, no
token, no bridge, and none is planned — the pool is a game mechanic, and the
value of what is in it stops at the edge of the game.

State lives in `localStorage` and is never sent anywhere. Reseed to wipe it.

## Licence

AGPL-3.0-or-later. See [LICENSE](LICENSE).
