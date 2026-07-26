// tidepool — UI. All the maths lives in amm.js; this file only moves numbers
// between the DOM and that module, and keeps a little state in localStorage.

import {
  RESOURCES, spot, quote, applySwap,
  addLiquidity, removeLiquidity, shareValue, simulate,
} from './amm.js';

const $ = (id) => document.getElementById(id);
const KEY = 'tidepool.v1';

// Tuned against a week of the live Tideholm season rather than the base
// production rates. Ratio 1.00 : 0.90 : 1.71, which prices gold at 0.59 wood.
// See the README for how that number was arrived at twice, independently.
const SEED = { wood: 4000, stone: 3600, gold: 6800 };
const WALLET = { wood: 3000, stone: 3000, gold: 3000 };

const LABEL = { wood: '🪵 Wood', stone: '🪨 Stone', gold: '🪙 Gold' };

// ------------------------------------------------------------------ state

function fresh() {
  return {
    reserves: { ...SEED },
    totalShares: Math.sqrt(SEED.wood * SEED.stone),
    myShares: 0,
    wallet: { ...WALLET },
    from: 'wood',
    to: 'gold',
    // floorPct is measured against the seeded amount, not what is left, so it
    // is the only one of these that survives a sustained one-way flow.
    params: { feeBps: 30, capPct: 30, slipPct: 1, floorPct: 25 },
    seeded: { ...SEED },
  };
}

let state = load();
let lastSim = null;

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return fresh();
    // Merge over a fresh object so a state saved by an older version still
    // boots rather than throwing on a missing field.
    return { ...fresh(), ...JSON.parse(raw) };
  } catch {
    return fresh();
  }
}

function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* private browsing, quota — the page works fine without persistence */
  }
}

const swapOpts = () => {
  const f = state.params.floorPct / 100;
  return {
    feeBps: state.params.feeBps,
    maxOutFrac: state.params.capPct / 100,
    floor: f > 0
      ? Object.fromEntries(RESOURCES.map((r) => [r, (state.seeded?.[r] ?? 0) * f]))
      : undefined,
  };
};

// ------------------------------------------------------------------ format

const fmt = (n, dp = 0) =>
  Number(n).toLocaleString(undefined, { minimumFractionDigits: dp, maximumFractionDigits: dp });

const pct = (x) => `${(x * 100).toFixed(2)}%`;

/** "wood", "wood and stone", "wood, stone and gold". */
const list = (xs) => xs.length < 2 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`;

/** Impact gets a colour, because that is the number people ignore. */
function impactClass(x) {
  if (x >= 0.15) return 'bad';
  if (x >= 0.05) return 'warn';
  return '';
}

// ------------------------------------------------------------------ render

function fillSelects() {
  for (const [sel, key] of [[$('from-res'), 'from'], [$('to-res'), 'to']]) {
    sel.innerHTML = '';
    for (const r of RESOURCES) {
      const o = document.createElement('option');
      o.value = r;
      o.textContent = LABEL[r];
      sel.append(o);
    }
    sel.value = state[key];
  }
}

function renderPool() {
  const tb = $('reserves').tBodies[0];
  tb.innerHTML = '';
  for (const r of RESOURCES) {
    const tr = tb.insertRow();
    tr.insertCell().textContent = LABEL[r];
    tr.insertCell().textContent = fmt(state.reserves[r]);
  }

  const ul = $('prices');
  ul.innerHTML = '';
  for (const [a, b] of [['wood', 'gold'], ['stone', 'gold'], ['wood', 'stone']]) {
    const li = document.createElement('li');
    li.innerHTML = `<span>1 ${b} costs</span><b>${spot(state.reserves, a, b).toFixed(3)} ${a}</b>`;
    ul.append(li);
  }

  const share = state.totalShares > 0 ? state.myShares / state.totalShares : 0;
  if (state.myShares <= 0) {
    $('lp-summary').textContent = 'No position. A deposit earns a share of every fee paid.';
  } else {
    const v = shareValue(state.reserves, state.totalShares, state.myShares);
    $('lp-summary').textContent =
      `${pct(share)} of the pool — worth ${fmt(v.wood)} wood, ${fmt(v.stone)} stone, ${fmt(v.gold)} gold.`;
  }
}

function renderWallet() {
  $('from-bal').textContent = `Balance ${fmt(state.wallet[state.from])}`;
  $('to-bal').textContent = `Balance ${fmt(state.wallet[state.to])}`;
}

function renderQuote() {
  const amt = Number($('from-amt').value) || 0;
  const { from, to } = state;
  const note = $('swap-note');
  const btn = $('do-swap');

  if (from === to) {
    $('to-amt').value = '';
    for (const id of ['r-rate', 'r-impact', 'r-min', 'r-fee']) $(id).textContent = '—';
    note.textContent = 'Pick two different resources.';
    note.className = 'note warn';
    btn.disabled = true;
    return;
  }

  const q = quote(state.reserves, from, to, amt, swapOpts());
  $('to-amt').value = q.out > 0 ? fmt(q.out, 2) : '';
  $('r-rate').textContent = q.out > 0
    ? `1 ${to} = ${q.effPrice.toFixed(3)} ${from}`
    : `1 ${to} = ${q.spotPrice.toFixed(3)} ${from}`;

  const imp = $('r-impact');
  imp.textContent = q.out > 0 ? pct(q.impact) : '—';
  imp.className = impactClass(q.impact);

  const slip = state.params.slipPct / 100;
  $('r-min').textContent = q.out > 0 ? `${fmt(q.out * (1 - slip), 2)} ${to}` : '—';
  $('r-fee').textContent = `${fmt(q.used * state.params.feeBps / 10000, 2)} ${from} (${(state.params.feeBps / 100).toFixed(2)}%)`;

  // Two separate ways a swap can be a bad idea; say which.
  const short = amt > state.wallet[from];
  if (short) {
    note.textContent = `You only hold ${fmt(state.wallet[from])} ${from}.`;
    note.className = 'note bad';
  } else if (q.cappedBy === 'floor' && q.out <= 0) {
    note.textContent =
      `The ${to} reserve is sitting on its ${state.params.floorPct}% floor, so none is for sale. ` +
      `Lower the floor, or sell ${to} back into the pool to refill it.`;
    note.className = 'note bad';
  } else if (q.capped && q.cappedBy === 'floor') {
    note.textContent =
      `Clamped to ${fmt(q.used)} ${from}: the ${to} reserve is at its floor of ` +
      `${state.params.floorPct}% of the seeded amount. Without this the pool would be stripped of ${to} entirely — ` +
      `a proportional per-swap cap cannot stop a sustained one-way flow.`;
    note.className = 'note warn';
  } else if (q.capped) {
    note.textContent =
      `Clamped to ${fmt(q.used)} ${from}: no single swap may take more than ` +
      `${state.params.capPct}% of the ${to} reserve. The rest of your order would move the price further than the pool can absorb.`;
    note.className = 'note warn';
  } else if (q.impact >= 0.15) {
    note.textContent = 'Heavy price impact — the pool is thin relative to this trade.';
    note.className = 'note warn';
  } else {
    note.className = 'note hidden';
  }

  btn.disabled = !(amt > 0) || short || q.out <= 0;
  btn.textContent = q.capped && !short && q.out > 0 ? `Swap ${fmt(q.used)} ${from} (capped)` : 'Swap';
}

function render() {
  renderPool();
  renderWallet();
  renderQuote();
}

// ------------------------------------------------------------------ actions

$('from-amt').addEventListener('input', renderQuote);

for (const [sel, key, other] of [
  [$('from-res'), 'from', 'to'],
  [$('to-res'), 'to', 'from'],
]) {
  sel.addEventListener('change', () => {
    // Choosing the resource already on the other leg swaps the two rather
    // than leaving an invalid pair on screen.
    if (sel.value === state[other]) state[other] = state[key];
    state[key] = sel.value;
    fillSelects();
    save();
    render();
  });
}

$('flip').addEventListener('click', () => {
  [state.from, state.to] = [state.to, state.from];
  fillSelects();
  save();
  render();
});

$('do-swap').addEventListener('click', () => {
  const amt = Number($('from-amt').value) || 0;
  const { from, to } = state;
  if (from === to || amt <= 0 || amt > state.wallet[from]) return;

  const r = applySwap(state.reserves, from, to, amt, swapOpts());
  state.reserves = r.reserves;
  state.wallet[from] -= r.used;
  state.wallet[to] += r.out;
  save();
  render();
});

$('lp-add').addEventListener('click', () => {
  const wood = Number($('lp-amt').value) || 0;
  if (wood <= 0) return;

  // The wood leg is what the user typed; the other two follow the pool ratio,
  // so that desired[r] / desired.wood == reserves[r] / reserves.wood.
  const desired = {};
  for (const r of RESOURCES) desired[r] = wood * spot(state.reserves, r, 'wood');

  const note = $('lp-note');
  const short = RESOURCES.filter((r) => desired[r] > state.wallet[r]);
  if (short.length) {
    // Never alert(): a modal dialog freezes the page until it is dismissed.
    note.textContent =
      `A ${fmt(wood)} wood deposit must be matched by ${fmt(desired.stone)} stone and ` +
      `${fmt(desired.gold)} gold to keep the pool ratio — you are short on ${list(short)}.`;
    note.className = 'note bad';
    return;
  }
  note.className = 'note hidden';

  const res = addLiquidity(state.reserves, state.totalShares, desired);
  state.reserves = res.reserves;
  state.totalShares = res.totalShares;
  state.myShares += res.minted;
  for (const r of RESOURCES) state.wallet[r] -= res.required[r];
  save();
  render();
});

$('lp-rm').addEventListener('click', () => {
  if (state.myShares <= 0) return;
  const res = removeLiquidity(state.reserves, state.totalShares, state.myShares);
  state.reserves = res.reserves;
  state.totalShares = res.totalShares;
  state.myShares = 0;
  for (const r of RESOURCES) state.wallet[r] += res.out[r];
  save();
  render();
});

// ------------------------------------------------------------------ params

function readParams() {
  state.params.feeBps = Math.max(0, Number($('p-fee').value) || 0);
  state.params.capPct = Math.min(100, Math.max(1, Number($('p-cap').value) || 30));
  state.params.slipPct = Math.max(0, Number($('p-slip').value) || 0);
  state.params.floorPct = Math.min(90, Math.max(0, Number($('p-floor').value) || 0));
}

for (const id of ['p-fee', 'p-cap', 'p-slip', 'p-floor']) {
  $(id).addEventListener('input', () => { readParams(); save(); renderQuote(); });
}

function reseed(seed) {
  readParams();
  state.reserves = { ...seed };
  state.seeded = { ...seed };   // the floor is measured against this, not the current reserves
  state.totalShares = Math.sqrt(seed.wood * seed.stone) || 1;
  state.myShares = 0;
  state.wallet = { ...WALLET };
  lastSim = null;
  save();
  render();
  drawChart(null);
  $('sim-out').innerHTML = '';
}

$('reseed').addEventListener('click', () => reseed({
  wood: Math.max(1, Number($('p-wood').value) || 1),
  stone: Math.max(1, Number($('p-stone').value) || 1),
  gold: Math.max(1, Number($('p-gold').value) || 1),
}));

function preset(w, s, g) {
  $('p-wood').value = w; $('p-stone').value = s; $('p-gold').value = g;
  reseed({ wood: w, stone: s, gold: g });
}

$('preset-tuned').addEventListener('click', () => preset(4000, 3600, 6800));
$('preset-prod').addEventListener('click', () => preset(4000, 4000, 1800));
$('preset-flat').addEventListener('click', () => preset(4000, 4000, 4000));

// ------------------------------------------------------------------ simulate

/** Small deterministic PRNG, so a given seed always replays the same day. */
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

$('run-sim').addEventListener('click', () => {
  readParams();
  lastSim = simulate(state.reserves, {
    ...swapOpts(),
    trades: Math.max(1, Number($('s-trades').value) || 200),
    size: Math.max(1, Number($('s-size').value) || 400),
    goldBias: Math.min(1, Math.max(0, (Number($('s-bias').value) || 0) / 100)),
    arbAt: Math.max(1, Number($('s-arb').value) || 1.35),
    rand: mulberry32(Number($('s-seed').value) || 0),
  });

  const ratio = lastSim.endPrice / lastSim.seedPrice;
  const verdict = ratio > 2 || ratio < 0.5
    ? ['bad', 'one-sided drain — the pool did not find a level']
    : ratio > 1.4 || ratio < 0.7
      ? ['warn', 'drifted, but held']
      : ['', 'equilibrated'];

  $('sim-out').innerHTML = `
    <div><dt>Gold price</dt><dd>${lastSim.seedPrice.toFixed(2)} → ${lastSim.endPrice.toFixed(2)} wood</dd></div>
    <div><dt>Drift</dt><dd class="${verdict[0]}">${ratio.toFixed(2)}× — ${verdict[1]}</dd></div>
    <div><dt>Gold left</dt><dd>${fmt(lastSim.reserves.gold)}</dd></div>
    <div><dt>Wood left</dt><dd>${fmt(lastSim.reserves.wood)}</dd></div>
    <div><dt>Stone left</dt><dd>${fmt(lastSim.reserves.stone)}</dd></div>
    <div><dt>Trades hitting the cap</dt><dd>${lastSim.drained}</dd></div>`;

  drawChart(lastSim);
});

$('apply-sim').addEventListener('click', () => {
  if (!lastSim) return;
  // Shares are untouched: trading moves reserves around, it does not mint or
  // burn. An LP's slice is the same fraction of a differently-shaped pool.
  state.reserves = { ...lastSim.reserves };
  save();
  render();
});

// ------------------------------------------------------------------ chart

function drawChart(sim) {
  const c = $('chart');
  const ctx = c.getContext('2d');
  const W = c.width, H = c.height, pad = 12;

  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#fffdf7';
  ctx.fillRect(0, 0, W, H);

  if (!sim || sim.history.length < 2) {
    ctx.fillStyle = '#6f6349';
    ctx.font = '14px Georgia, serif';
    ctx.textAlign = 'center';
    ctx.fillText('Run a day to see the gold price move.', W / 2, H / 2);
    return;
  }

  const ps = sim.history.map((h) => h.price);
  const lo = Math.min(...ps, sim.seedPrice);
  const hi = Math.max(...ps, sim.seedPrice);
  const span = hi - lo || 1;
  const x = (i) => pad + (i / (ps.length - 1)) * (W - 2 * pad);
  const y = (p) => H - pad - ((p - lo) / span) * (H - 2 * pad);

  // The seed price, as the line the pool is trying to return to.
  ctx.strokeStyle = '#d8caa8';
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(pad, y(sim.seedPrice));
  ctx.lineTo(W - pad, y(sim.seedPrice));
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.strokeStyle = '#b8860b';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ps.forEach((p, i) => (i ? ctx.lineTo(x(i), y(p)) : ctx.moveTo(x(i), y(p))));
  ctx.stroke();

  ctx.fillStyle = '#6f6349';
  ctx.font = '11px Georgia, serif';
  ctx.textAlign = 'left';
  ctx.fillText(hi.toFixed(2), pad + 2, pad + 9);
  ctx.fillText(lo.toFixed(2), pad + 2, H - pad - 2);
}

// ------------------------------------------------------------------ boot

$('p-fee').value = state.params.feeBps;
$('p-cap').value = state.params.capPct;
$('p-slip').value = state.params.slipPct;
$('p-floor').value = state.params.floorPct;
$('p-wood').value = state.seeded.wood;
$('p-stone').value = state.seeded.stone;
$('p-gold').value = state.seeded.gold;
fillSelects();
render();
drawChart(null);
