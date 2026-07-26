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

But an AMM is all parameters, and the wrong ones are only obvious in motion. A
pool of 100 of each resource sounds reasonable until you notice that a single
hour of one island's wood production moves the price by 1,367%. So this exists
to make three decisions observable:

| Decision | Why it bites |
|---|---|
| **Seed reserves** | Seed flat 1:1:1 and gold is underpriced from the first minute — it is produced at 18/h against wood's 40/h, so the opening move is to drain the gold side. Seeding at the production ratio 40:40:18 starts at fair value. |
| **Fee** | Too low and liquidity providers are not paid for the risk; too high and nobody trades. 0.3% is Uniswap's default and a reasonable prior, not an answer. |
| **Max drain per swap** | Without a cap, one whale empties a side and every later trade is priced against a broken pool. The cap converts that into a clamped order and a visible message. |

Hit **Run** in the simulate panel to play a day of plausible trading against
whatever seed is loaded, and see whether it equilibrates or drains one-sided.

## What is in here

```
amm.js       the maths — pure, no DOM, no clock, no dependencies
app.js       UI wiring: DOM ⇄ amm.js, plus localStorage
index.html   the page
style.css    parchment and brass, Uniswap's shapes
```

`amm.js` is deliberately isolated so that whatever survives tuning here can be
lifted into a game engine unchanged and unit-tested on the way:

```js
import { quote, applySwap, addLiquidity, simulate } from './amm.js';

const pool = { wood: 4000, stone: 4000, gold: 1800 };
quote(pool, 'wood', 'gold', 500);
// { out: 199.5, impact: 0.13, effPrice: 2.51, spotPrice: 2.22, capped: false, ... }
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
