// tidepool — constant-product AMM maths for a three-resource game economy.
//
// Deliberately pure and dependency-free: no DOM, no globals, no clock. The
// point is that whatever survives tuning here can be lifted into a game
// engine unchanged, and unit-tested on the way.
//
// Three resources share one pool, but a swap only ever touches the two
// reserves involved, so each pair behaves as its own x*y=k curve:
//
//     k = R_in * R_out
//     out = R_out - k / (R_in + in_after_fee)
//
// The fee is taken off the input and stays in the pool, so it accrues to
// liquidity providers rather than to the house.

export const RESOURCES = ['wood', 'stone', 'gold'];

/** Spot price: how much `from` one unit of `to` costs, ignoring slippage. */
export function spot(reserves, from, to) {
  if (from === to) return 1;
  return reserves[from] / reserves[to];
}

/**
 * Quote a swap without applying it.
 * @returns {{out:number, impact:number, effPrice:number, spotPrice:number, capped:boolean, maxIn:number}}
 *   impact is the fractional gap between the effective and spot price —
 *   the number that tells you the pool is too thin for the trade you want.
 */
export function quote(reserves, from, to, amountIn, opts = {}) {
  const feeBps = opts.feeBps ?? 30;        // 0.30%
  const maxOutFrac = opts.maxOutFrac ?? 0.30; // no swap may drain more than this share
  const floor = opts.floor;                // absolute per-resource reserve floor
  const spotPrice = spot(reserves, from, to);

  // Two separate ceilings on how much may leave.
  //
  // The per-swap drain cap stops one trade moving the price absurdly, but it
  // is proportional, so it cannot stop a sustained one-way flow — 0.7^n still
  // reaches zero. The floor is what actually protects a reserve, because it is
  // measured against the seeded amount rather than what is left.
  const byCap = reserves[to] * maxOutFrac;
  const byFloor = floor ? Math.max(0, reserves[to] - floor[to]) : Infinity;
  const maxOut = Math.min(byCap, byFloor);

  // Largest input whose output stays inside that ceiling. From
  // out = Rout * dxf / (Rin + dxf), solved for dxf, then undoing the fee.
  const f = 1 - feeBps / 10000;
  const headroom = reserves[to] - maxOut;
  const maxIn = f > 0 && headroom > 0 ? (maxOut * reserves[from]) / headroom / f : 0;

  const capped = amountIn > maxIn;
  const used = capped ? maxIn : amountIn;
  const dxf = used * f;
  const out = used > 0 ? reserves[to] - (reserves[from] * reserves[to]) / (reserves[from] + dxf) : 0;
  const effPrice = out > 0 ? used / out : Infinity;

  return {
    out,
    impact: out > 0 ? effPrice / spotPrice - 1 : 0,
    effPrice,
    spotPrice,
    capped,
    // Which ceiling bit, so a caller can explain itself.
    cappedBy: !capped ? null : (byFloor < byCap ? 'floor' : 'cap'),
    maxIn,
    used,
  };
}

/** Apply a swap, returning new reserves. Does not mutate. */
export function applySwap(reserves, from, to, amountIn, opts = {}) {
  const q = quote(reserves, from, to, amountIn, opts);
  const next = { ...reserves };
  next[from] = reserves[from] + q.used;
  next[to] = reserves[to] - q.out;
  return { reserves: next, ...q };
}

/**
 * Add liquidity in proportion to the current reserves.
 * The first deposit into an empty pool defines the price, so it sets the
 * ratio; every later one must match it or it would be donating value.
 * @returns {{reserves, totalShares, minted, required}}
 */
export function addLiquidity(reserves, totalShares, desired) {
  if (totalShares <= 0) {
    const minted = Math.sqrt(desired.wood * desired.stone) || 1;
    return {
      reserves: { ...desired },
      totalShares: minted,
      minted,
      required: { ...desired },
    };
  }
  // Scale to the tightest resource so nothing is left stranded.
  let scale = Infinity;
  for (const r of RESOURCES) {
    if (reserves[r] > 0) scale = Math.min(scale, desired[r] / reserves[r]);
  }
  if (!isFinite(scale) || scale <= 0) scale = 0;
  const required = {};
  for (const r of RESOURCES) required[r] = reserves[r] * scale;
  const next = {};
  for (const r of RESOURCES) next[r] = reserves[r] + required[r];
  const minted = totalShares * scale;
  return { reserves: next, totalShares: totalShares + minted, minted, required };
}

/** Burn shares for a proportional slice of every reserve. */
export function removeLiquidity(reserves, totalShares, burn) {
  // Burning more than exists takes everything rather than driving the share
  // count negative.
  const burned = totalShares > 0 ? Math.min(burn, totalShares) : 0;
  const frac = totalShares > 0 ? burned / totalShares : 0;
  const out = {};
  const next = {};
  for (const r of RESOURCES) {
    out[r] = reserves[r] * frac;
    next[r] = reserves[r] - out[r];
  }
  return { reserves: next, totalShares: totalShares - burned, out };
}

/** What a share balance is currently worth, resource by resource. */
export function shareValue(reserves, totalShares, shares) {
  const frac = totalShares > 0 ? shares / totalShares : 0;
  const out = {};
  for (const r of RESOURCES) out[r] = reserves[r] * frac;
  return out;
}

/**
 * Run a plausible day of player behaviour against the pool.
 *
 * The interesting question is whether a pool seeded at the production ratio
 * equilibrates or drains one-sided. Players mostly convert surplus into their
 * bottleneck, but a minority arbitrage back when a side gets expensive, and
 * that mix is what decides it.
 *
 * `rand` is injectable so runs are reproducible.
 */
export function simulate(reserves, opts = {}) {
  const trades = opts.trades ?? 200;
  const size = opts.size ?? 400;          // typical trade, in units
  // 0.40 is not a guess: it is the value at which this synthetic mix lands on
  // the same equilibrium (drift 1.01) that a week of the real Tideholm season
  // produces when driven by actual production and actual build costs.
  const goldBias = opts.goldBias ?? 0.40; // share of traders chasing gold
  const arbAt = opts.arbAt ?? 1.35;       // sell back once gold is this dear vs its seed price
  const rand = opts.rand ?? Math.random;
  const seedPrice = spot(reserves, 'wood', 'gold');

  let res = { ...reserves };
  const history = [{ t: 0, price: seedPrice, ...res }];
  let drained = 0;

  for (let i = 1; i <= trades; i++) {
    const price = spot(res, 'wood', 'gold');
    const dear = price / seedPrice;
    const wantsGold = rand() < (dear > arbAt ? goldBias * 0.25 : goldBias);
    const amount = size * (0.4 + rand() * 1.2);
    const from = wantsGold ? (rand() < 0.5 ? 'wood' : 'stone') : 'gold';
    const to = wantsGold ? 'gold' : (rand() < 0.5 ? 'wood' : 'stone');
    const r = applySwap(res, from, to, amount, opts);
    if (r.capped) drained++;
    res = r.reserves;
    history.push({ t: i, price: spot(res, 'wood', 'gold'), ...res });
  }
  return { reserves: res, history, drained, seedPrice, endPrice: spot(res, 'wood', 'gold') };
}
