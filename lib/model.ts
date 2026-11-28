// The token radar's model: one snapshot of the protocol universe in, one ranked board out.
//
// The board covers every slug in the snapshot's watchlist (the floor, never a ceiling) and adds the
// pre-token protocols below the floor that pass the same screen the house applied to the watchlist
// itself: no token recorded, not a wrapped, staked or bridged product of a token that already trades,
// not an exchange's own product and not a versioned pool of another protocol. The snapshot's
// live-token protocols are kept apart and shown at the market's own values, never ranked.
//
// Implied value is calibrated from the snapshot's own market, not asserted. The protocols in the
// snapshot that already trade a token say what the market pays for a dollar of TVL in each category:
//
//   peers(C)   = the tokenised protocols in category C, each with mcap_usd / tvl_usd, winsorised
//                to [0.02, 1.5] first: one speculative micro-cap peer must not set a category.
//   multiple   = median of peers(C) when C has 4 or more peers; shrunk toward the all-category
//                median when it has 1 to 3 (weight n / (n + 4)); the all-category median when it
//                has none. Clamped to [0.03, 2.5] so one thin category cannot run away.
//   base       = tvl_usd x multiple
//   growth     = clamp(change_7d, -40, 60) per cent, damped: growthMult = 1 + (growth / 100) x 0.6
//   maturity   = 0.6 + min(age_days, 1095) / 1095 x 0.4   (age_days unknown: 365)
//   implied    = max(1, round(base x growthMult x maturity))
//
// One week of TVL change is weather, not climate, so growth is damped and clamped tighter than the
// house starter's; three years without a token is the maturity the term pays for in full. No protocol
// name is ever special-cased: the same function scores every row, and the dashboard shows each row's
// multiple, its peer count and the arithmetic behind its rank.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** The model's constants, as the dashboard states them. */
export interface ModelConstants {
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_days: number;
  multiple_floor: number;
  multiple_cap: number;
  shrink_k: number;
  category_min_peers: number;
}

export const MODEL: ModelConstants = {
  growth_weight: 0.6,
  growth_floor: -40,
  growth_cap: 60,
  maturity_floor: 0.6,
  maturity_range: 0.4,
  maturity_days: 1095,
  unknown_age_days: 365,
  multiple_floor: 0.03,
  multiple_cap: 2.5,
  shrink_k: 4,
  category_min_peers: 4,
};

/** The model's version label: the dashboard names it. */
export const MODEL_VERSION = 'radar-2-peer';

/** How many live-token protocols the Live token view carries, by market cap. */
export const LIVE_ROWS = 24;

/** A farm step: the action, what it costs, and how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** One row of board.json: the ranked board's row. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  model: {
    multiple: number;
    multiple_source: 'category' | 'shrunk' | 'global';
    peer_count: number;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

/** The dashboard's compact view of one row. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  multiple: number;
  multiple_source: 'category' | 'shrunk' | 'global';
  peer_count: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  watchlist: boolean;
  farm_steps: string[];
}

/** A live-token protocol: it already trades, so the board shows the market's own value, not a model's. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** One category's peer calibration, for the dashboard's model panel. */
export interface CategoryStat {
  category: string;
  peers: number;
  multiple: number;
}

/** Everything the dashboard needs: the board, the live set, and the model it runs. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  global_multiple: number;
  tokenised_peers: number;
  categories: CategoryStat[];
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  rows: RadarRow[];
  live: LiveRow[];
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

/** A finite number, else `fallback`. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** The peer calibration the snapshot's own tokenised protocols imply. */
export interface PeerTable {
  global: number;
  peers: number;
  byCategory: Map<string, { median: number; n: number }>;
}

/** Peer ratios are winsorised to this band before any median is taken. */
const RATIO_FLOOR = 0.02;
const RATIO_CAP = 1.5;

/** Build the peer table: every tokenised protocol's market cap over its TVL, by category and overall. */
export function peerTable(snapshot: Snapshot): PeerTable {
  const ratios: number[] = [];
  const byCategory = new Map<string, number[]>();
  for (const p of snapshot.protocols) {
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    const raw = p.mcap_usd / p.tvl_usd;
    if (!Number.isFinite(raw) || raw <= 0) continue;
    const r = Math.min(RATIO_CAP, Math.max(RATIO_FLOOR, raw));
    ratios.push(r);
    if (p.category !== null) {
      const list = byCategory.get(p.category) ?? [];
      list.push(r);
      byCategory.set(p.category, list);
    }
  }
  const medians = new Map<string, { median: number; n: number }>();
  for (const [category, list] of byCategory) medians.set(category, { median: median(list), n: list.length });
  return { global: ratios.length > 0 ? median(ratios) : 0.2, peers: ratios.length, byCategory: medians };
}

/** The multiple one protocol is scored with, and where it came from. */
export function multipleFor(
  p: SnapshotProtocol,
  table: PeerTable,
  model: ModelConstants = MODEL,
): { multiple: number; source: 'category' | 'shrunk' | 'global'; peers: number } {
  const entry = p.category !== null ? table.byCategory.get(p.category) : undefined;
  let multiple: number;
  let source: 'category' | 'shrunk' | 'global';
  let peers = 0;
  if (entry !== undefined && entry.n >= model.category_min_peers) {
    multiple = entry.median;
    source = 'category';
    peers = entry.n;
  } else if (entry !== undefined && entry.n >= 1) {
    const w = entry.n / (entry.n + model.shrink_k);
    multiple = w * entry.median + (1 - w) * table.global;
    source = 'shrunk';
    peers = entry.n;
  } else {
    multiple = table.global;
    source = 'global';
  }
  multiple = Math.min(model.multiple_cap, Math.max(model.multiple_floor, multiple));
  return { multiple, source, peers };
}

/** The multipliers and the implied value one protocol gets under `model`. */
export function impliedValue(
  protocol: SnapshotProtocol,
  asOf: string,
  table: PeerTable,
  model: ModelConstants = MODEL,
): { implied: number; multiple: number; source: 'category' | 'shrunk' | 'global'; peers: number; growthPct: number; growthMult: number; maturityMult: number; age: number | null } {
  const age = ageDays(asOf, protocol.listed_at);
  const rawGrowth = finite(protocol.change_7d, 0);
  const growthPct = Math.min(model.growth_cap, Math.max(model.growth_floor, rawGrowth));
  const growthMult = 1 + (growthPct / 100) * model.growth_weight;
  const ageForModel = age ?? model.unknown_age_days;
  const maturityMult = model.maturity_floor + (Math.min(Math.max(ageForModel, 0), model.maturity_days) / model.maturity_days) * model.maturity_range;
  const { multiple, source, peers } = multipleFor(protocol, table, model);
  const base = protocol.tvl_usd * multiple;
  const implied = Math.max(1, Math.round(base * growthMult * maturityMult));
  return { implied, multiple, source, peers, growthPct, growthMult, maturityMult, age };
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Categories the house's watchlist rule keeps off: products of a token that already trades, and CEX. */
const PRODUCT_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);

/** Whole words that mark a wrapped or staked product of another asset. */
const PRODUCT_WORD = /\b(wrapped|staked|staking)\b/i;

/** Names that begin with an exchange's name are that exchange's product, per the house rule. */
const EXCHANGE_LEAD = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/**
 * Whether a protocol is one the board may rank: pre-token, and passing the same screen the house
 * applied to its watchlist (no product categories, no wrapped/staked names, no exchange leads, no
 * versioned pools). The screen is the house's, extended below the floor unchanged.
 */
export function isRankable(p: SnapshotProtocol): boolean {
  return (
    isPreToken(p) &&
    (p.category === null || !PRODUCT_CATEGORIES.has(p.category)) &&
    !PRODUCT_WORD.test(p.name) &&
    !EXCHANGE_LEAD.test(p.name) &&
    !VERSIONED.test(p.name)
  );
}

/** The snapshot's protocol by slug. */
function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const table = peerTable(snapshot);
  const index = bySlug(snapshot.protocols);
  const chosen = new Map<string, SnapshotProtocol>();
  // The watchlist is the floor: every slug, even one the snapshot no longer carries (it cannot, but the
  // board's coverage is the gate's row and is never gambled on a missing record).
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  // The early radar: every other rankable pre-token protocol, at any TVL the snapshot carries. The
  // radar exists to find the early ones, so the screen, not a TVL cap, decides.
  for (const p of snapshot.protocols) {
    if (!chosen.has(p.slug) && isRankable(p)) chosen.set(p.slug, p);
  }

  const scored = [...chosen.values()].map((p) => ({ p, ...impliedValue(p, snapshot.as_of, table, model) }));
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token',
    age_days: s.age,
    implied_value_usd: s.implied,
    model: {
      multiple: round4(s.multiple),
      multiple_source: s.source,
      peer_count: s.peers,
      growth_pct: s.growthPct,
      growth_multiplier: round4(s.growthMult),
      maturity_multiplier: round4(s.maturityMult),
      age_days: s.age,
    },
    farm_steps: farmSteps(s.p, s.age).map(stepText),
  }));
}

/** A step as one string: its action, then its cost and time, within the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

/** The first chain a protocol names, or a neutral phrase. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** Gas for one transaction on the protocol's first chain: mainnet is dear, L2s and alt-L1s are not. */
function gasUsd(p: SnapshotProtocol): number {
  const c = chainOf(p);
  if (c === 'Ethereum') return 9;
  if (c === 'Bitcoin' || c === 'BSC') return 2;
  return 1;
}

/** How much capital one farm position needs, from the protocol's own TVL. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  if (p.tvl_usd >= 20_000_000) return 75;
  return 50;
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 45;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** The category's core position: what the farmer actually opens first. */
function coreAction(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('options'))
    return `Deposit $${capital} of USDC as margin on ${name} (${chain}) and open one small long and one small short of equal size, so the account trades without carrying market direction.`;
  if (c.includes('lend') || c.includes('collateral'))
    return `Supply $${capital} of USDC to ${name} on ${chain}, then borrow no more than 40% of its value in the same asset and re-supply it once, keeping the health factor above 1.8.`;
  if (c.includes('cdp') || c.includes('stable'))
    return `Deposit $${capital} of ETH or USDC as collateral in ${name} on ${chain} and mint its stablecoin against it at under 50% of the maximum loan-to-value, then hold the minted stablecoin.`;
  if (c.includes('dex') || c.includes('liquidity'))
    return `Add $${capital} of liquidity to ${name}'s busiest USDC pair on ${chain}; if the pool is concentrated, set a range about 10% either side of the current price and note it for rebalancing.`;
  if (c.includes('curator') || c.includes('allocator') || c.includes('yield'))
    return `Deposit $${capital} of USDC into ${name}'s flagship vault on ${chain} and keep the vault shares in the same wallet; do not route them through a second protocol.`;
  if (c.includes('restak') || c.includes('staking'))
    return `Stake $${capital} of the chain's staking asset through ${name} on ${chain} and keep the receipt token in the wallet untouched for the whole hold.`;
  if (c.includes('bridge') || c.includes('cross'))
    return `Bridge $${capital} of USDC from Ethereum to ${chain} through ${name}, then make one real transaction with the bridged funds in a ${chain} app so the trip is not a round trip.`;
  if (c.includes('prediction'))
    return `Fund the account with $${capital} on ${name} and take one position in each of three liquid markets, sized under $${Math.max(10, Math.round(capital / 5))} each, letting them settle rather than selling early.`;
  if (c.includes('rwa'))
    return `Complete ${name}'s onboarding on ${chain} if it asks for it, then mint $${capital} of its yield-bearing asset and hold it; RWA positions are counted by holding period more than by activity.`;
  if (c.includes('insurance'))
    return `Buy $${capital} of cover from ${name} on ${chain} against a lending position you actually hold, and keep the policy to expiry.`;
  if (c.includes('leveraged'))
    return `Open ${name}'s most conservative leveraged-farming position on ${chain} with $${capital} at the lowest leverage offered, and set its auto-rebalance on if it has one.`;
  if (c.includes('launchpad') || c.includes('ido'))
    return `Register the wallet on ${name} (${chain}), complete its participation steps and take part in one sale with up to $${capital}, keeping the allocation rather than flipping it on day one.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} through its own app and keep the position open; use the protocol's main product, not a test or faucet mode.`;
}

/** The category's weekly cadence: the repeat action that makes the wallet look like a user, not a drive-by. */
function weeklyAction(p: SnapshotProtocol, gas: number): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('perpetual') || c.includes('derivative'))
    return { text: `Trade about $500 of volume a week on ${name} in two or three sessions, closing each hedge the same day.`, cost: `about $${gas * 2} of gas and fees a week`, time: '20 minutes a week' };
  if (c.includes('dex') || c.includes('liquidity'))
    return { text: `Check the position weekly: claim any fees, and rebalance the range if the price has left it; add a small top-up swap so the wallet transacts most weeks.`, cost: `about $${gas * 2} of gas a week`, time: '10 minutes a week' };
  if (c.includes('bridge') || c.includes('cross'))
    return { text: `Bridge a small amount ($25 to $50) through ${name} once a week, alternating direction, and use the funds on the far side each time.`, cost: `about $${gas * 2} of bridge and gas fees a week`, time: '10 minutes a week' };
  if (c.includes('prediction'))
    return { text: `Take one new market position a week on ${name} and let earlier ones settle; three settled markets a month is a believable pattern.`, cost: 'the position sizes already funded', time: '10 minutes a week' };
  return { text: `Make one qualifying action each week on ${name}: a deposit, a borrow repayment and redraw, a swap or a vote, rotating so no two weeks are identical.`, cost: `about $${gas} of gas a week`, time: '10 minutes a week' };
}

/**
 * A protocol's farm plan: six steps, each an action with a cost and a time, derived from the protocol's
 * own record (category, chains, TVL, age) — the wallet first, the category's core position, its weekly
 * cadence, the hold, the claim-safety check and the log. Never a hand-written list of names.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const gas = gasUsd(p);
  const weekly = weeklyAction(p, gas);
  const multi = p.chains.length > 1 ? ` It also runs on ${p.chains[1]}, so repeat the core position there at half size if gas allows.` : '';
  return [
    {
      text: `Use a fresh wallet that holds only the funds you plan to farm with, fund it from an exchange rather than from your main wallet, and keep its seed phrase offline.`,
      cost: 'under $3 for the first funding transaction',
      time: '10 minutes',
    },
    {
      text: coreAction(p, capital, chain) + multi,
      cost: `$${capital} of capital and about $${gas * 2} of gas`,
      time: '20 minutes to set up',
    },
    {
      text: weekly.text,
      cost: weekly.cost,
      time: weekly.time,
    },
    {
      text: `Hold the core position for at least ${hold} days without a full withdrawal, so the activity spans more than one eligibility snapshot; partial top-ups are fine, emptying the wallet is not.`,
      cost: `the $${capital} stays in the position for the hold`,
      time: `${hold} days`,
    },
    {
      text: `Before claiming anything, open ${p.name}'s own app or announcements and follow only the claim link published there; a claim that asks for a fee, an approval of all tokens or a seed phrase is a scam.`,
      cost: 'nothing to check, and never pay to claim',
      time: '10 minutes',
    },
    {
      text: `Keep a farm log: the wallet address, the dates, the amounts and the transaction hashes for ${p.name}, so you can prove the history, repeat the position or unwind it cleanly.`,
      cost: 'nothing but the log',
      time: '5 minutes a week',
    },
  ];
}

/** The live-token protocols, by market cap, for the dashboard's Live token view. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));
}

/** A board row's compact form for data.js. */
export function radarRow(row: BoardRow, watchlist: Set<string>): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    mcap_usd: row.mcap_usd,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    multiple: row.model.multiple,
    multiple_source: row.model.multiple_source,
    peer_count: row.model.peer_count,
    growth_multiplier: row.model.growth_multiplier,
    maturity_multiplier: row.model.maturity_multiplier,
    watchlist: watchlist.has(row.slug),
    farm_steps: row.farm_steps,
  };
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const table = peerTable(snapshot);
  const board = buildBoard(snapshot, model);
  const live = liveRows(snapshot);
  const watchlist = new Set(snapshot.watchlist);
  const early = board.filter((r) => !watchlist.has(r.slug)).length;
  const categories: CategoryStat[] = [...table.byCategory.entries()]
    .map(([category, v]) => ({ category, peers: v.n, multiple: round4(v.median) }))
    .sort((a, b) => b.peers - a.peers || (a.category < b.category ? -1 : 1));
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    global_multiple: round4(table.global),
    tokenised_peers: table.peers,
    categories,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    rows: board.map((r) => radarRow(r, watchlist)),
    live,
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, one shared implied value, and farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
