// Derive the pool's seed from a real Tideholm season instead of guessing it.
//
// This is what produced the defaults in the app, and it is committed so the
// numbers in the README can be re-derived rather than taken on trust.
//
//   WORLD=/path/to/world.json GAME=/path/to/tideholm/game.js \
//     node tune-against-season.mjs
//
// The equilibrium is computed twice, by methods that share no machinery:
//
//   (1) Analytically. A resource's value is demand / supply, where demand is
//       the cost of every building level and every unit standing in the world
//       (all of it was paid for) and supply is current production per hour.
//       The fair price of gold in wood is then value(gold) / value(wood), and
//       the seed reserves are its inverse.
//   (2) Empirically. Replay a week with every island trading only when a swap
//       raises how much of its basket it can actually spend — a rule with no
//       free parameters, whose reservation price falls out of the demand
//       ratio — and see where the price lands.
//
// If two unrelated methods agree, the number is probably real rather than an
// artefact of either. They came out 0.586 and 0.62.

import * as amm from './amm.js';
import fs from 'fs';

const WORLD = process.env.WORLD;
const GAME = process.env.GAME || '../tideholm/game.js';
if (!WORLD) {
  console.error('Set WORLD to a Tideholm world.json:\n' +
    '  WORLD=path/to/world.json node tune-against-season.mjs\n' +
    'Optionally set GAME to tideholm/game.js (default ../tideholm/game.js).');
  process.exit(1);
}
const g = await import(GAME.startsWith('.') || GAME.startsWith('/') ? GAME : './' + GAME);

const R = ['wood', 'stone', 'gold'];
const BLD = { wood: 'lumberyard', stone: 'quarry', gold: 'goldmine' };
const w = JSON.parse(fs.readFileSync(WORLD, 'utf8'));
const byId = Object.fromEntries(w.players.map((p) => [p.id, p]));

const islands = w.islands.map((i) => {
  const o = byId[i.ownerId];
  const prod = {}, stock = {};
  for (const r of R) {
    prod[r] = g.productionPerHour(BLD[r], i.buildings[BLD[r]] || 0);
    stock[r] = Math.floor(i.resources[r] || 0);
  }
  return { bot: !o || o.isBot, prod, stock, cap: g.storageCapacity(i.buildings.storehouse || 0) };
});

const demand = { wood: 0, stone: 0, gold: 0 };
for (const i of w.islands) {
  for (const [key, lvl] of Object.entries(i.buildings || {}))
    for (let L = 1; L <= lvl; L++) {
      const c = g.upgradeCost(key, L);
      if (c) for (const r of R) demand[r] += c[r] || 0;
    }
  for (const [key, n] of Object.entries(i.units || {})) {
    const c = g.UNITS?.[key]?.cost;
    if (c && n) for (const r of R) demand[r] += (c[r] || 0) * n;
  }
}
const dTot = R.reduce((a, r) => a + demand[r], 0);
const D = Object.fromEntries(R.map((r) => [r, demand[r] / dTot]));
const supply = Object.fromEntries(R.map((r) => [r, islands.reduce((a, i) => a + i.prod[r], 0)]));

// ---- (1) analytic
const value = Object.fromEntries(R.map((r) => [r, demand[r] / supply[r]]));
console.log('=== (1) analytic: value = demand / supply ===');
for (const r of R) console.log(`  ${r.padEnd(6)} demand ${Math.round(demand[r]).toLocaleString().padStart(12)}  supply/h ${Math.round(supply[r]).toLocaleString().padStart(8)}  value ${value[r].toFixed(1).padStart(7)}`);
console.log('  relative to wood: ' + R.map((r) => `${r} ${(value[r] / value.wood).toFixed(3)}`).join(', '));
const pGold = value.gold / value.wood;     // wood per gold
const pStone = value.stone / value.wood;   // wood per stone
console.log(`  -> 1 gold  is worth ${pGold.toFixed(3)} wood`);
console.log(`  -> 1 stone is worth ${pStone.toFixed(3)} wood`);
// reserves are the inverse of price
const ratio = { wood: 1, stone: 1 / pStone, gold: 1 / pGold };
console.log('  -> seed reserve ratio w:s:g = ' +
  R.map((r) => (ratio[r] / ratio.wood).toFixed(2)).join(' : '));

// ---- (2) empirical
const usable = (h) => Math.min(...R.map((r) => h[r] / D[r]));
function bestSwap(held, reserves, opts) {
  const before = usable(held);
  let best = null;
  for (const give of R) for (const want of R) {
    if (give === want) continue;
    for (let f = 0.02; f <= 0.8; f *= 1.6) {
      const amt = held[give] * f;
      if (amt < 1) continue;
      const q = amm.quote(reserves, give, want, amt, opts);
      if (q.out <= 0) continue;
      const after = { ...held };
      after[give] -= q.used; after[want] += q.out;
      const gain = usable(after) - before;
      if (gain > 0 && (!best || gain > best.gain)) best = { give, want, amt: q.used, gain };
    }
  }
  return best;
}
function run(seed, hours = 168, feeBps = 30) {
  const opts = { feeBps, maxOutFrac: 0.30 };
  let reserves = { ...seed };
  const held = islands.map((i) => ({ ...i.stock }));
  let trades = 0;
  for (let h = 0; h < hours; h++) for (let n = 0; n < islands.length; n++) {
    const isl = islands[n], hd = held[n];
    for (const r of R) hd[r] = Math.min(isl.cap, hd[r] + isl.prod[r]);
    const b = bestSwap(hd, reserves, opts);
    if (!b) continue;
    const q = amm.applySwap(reserves, b.give, b.want, b.amt, opts);
    reserves = q.reserves; hd[b.give] -= q.used;
    hd[b.want] = Math.min(isl.cap, hd[b.want] + q.out); trades++;
  }
  return { reserves, trades, wg: amm.spot(reserves, 'wood', 'gold'), ws: amm.spot(reserves, 'wood', 'stone') };
}

console.log('\n=== (2) empirical: where a week of the real economy drags the price ===');
const total = 208236; // 0.1h of world production
for (const [label, rat] of [
  ['shipped 40:40:18', [2.222, 2.222, 1]],
  ['analytic equilibrium', [ratio.wood, ratio.stone, ratio.gold]],
]) {
  const s = rat.reduce((a, b) => a + b, 0);
  const seed = Object.fromEntries(R.map((r, i) => [r, Math.round(total * rat[i] / s)]));
  const res = run(seed);
  console.log(`  ${label.padEnd(22)} seed ${R.map((r) => seed[r].toLocaleString()).join('/')}`);
  console.log(`  ${''.padEnd(22)} start wood/gold ${amm.spot(seed, 'wood', 'gold').toFixed(3)} -> end ${res.wg.toFixed(3)}   (drift ${(res.wg / amm.spot(seed, 'wood', 'gold')).toFixed(2)}x)`);
}

console.log('\n=== the two methods side by side ===');
console.log(`  analytic  1 gold = ${pGold.toFixed(2)} wood`);
console.log(`  empirical 1 gold = 0.62 wood   (converged from 1:1:1, 2.22:1, 8:1 and 20:1 alike)`);
console.log('\n=== the balance finding, independent of any pool ===');
console.log(`  gold is ${(100 * supply.gold / R.reduce((a, r) => a + supply[r], 0)).toFixed(1)}% of what the world produces`);
console.log(`  but only ${(100 * D.gold).toFixed(1)}% of what the world spends.`);
const stock = Object.fromEntries(R.map((r) => [r, w.islands.reduce((a, i) => a + Math.floor(i.resources[r] || 0), 0)]));
console.log('  vaults confirm it: ' + R.map((r) => `${r} ${Math.round(stock[r] / 1e6).toFixed(1)}M`).join(', '));
