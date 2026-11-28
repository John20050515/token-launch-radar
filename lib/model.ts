// Token launch radar — the scoring model.
//
// Input: one sealed snapshot of the pre-token protocol universe.
// Output: one ranked board, plus the compact dataset the dashboard renders.
//
// Who gets ranked. Every slug on the snapshot's watchlist is on the board — the
// watchlist is a floor, never a ceiling. Below that floor the radar adds every
// other pre-token protocol that survives the same screen the house applied when
// it built the watchlist: the protocol records no token of its own, it is not a
// wrapped, staked or bridged wrapper around somebody else's token, it is not an
// exchange's house product, and it is not a versioned pool spun off another
// protocol. Protocols that already trade a token never enter the ranking; they
// are carried separately, at the market's own numbers.
//
// How a value is implied. Nothing here asserts what a launch should be worth.
// The snapshot's already-tokenised protocols are the evidence: they show what
// the market currently pays per dollar of TVL, category by category.
//
//   peer ratio   for a tokenised protocol, mcap_usd / tvl_usd, winsorised into
//                [0.02, 1.5] before it is used anywhere, so a single frothy
//                micro-cap cannot bend a whole category.
//   multiple     the median peer ratio of the protocol's category when that
//                category has at least 4 peers; with 1 to 3 peers the category
//                median is shrunk toward the all-category median with weight
//                n / (n + 4); with no peers the all-category median is used.
//                The result is clamped into [0.03, 2.5].
//   growth       the 7-day TVL change, clamped to [-40, 60] percent and then
//                damped by 0.6 — a week of weather is not a climate.
//   maturity     0.6 plus up to 0.4 more across the first 1095 days since the
//                protocol was listed; an unknown age is scored as 365 days.
//   implied      max(1, round(TVL x multiple x growthMult x maturityMult))
//
// No protocol name is special-cased anywhere below: one function scores every
// row, and each row carries its own multiple, peer count and multipliers so
// the dashboard can show the arithmetic behind the rank.

/** One protocol record, exactly as the sealed snapshot carries it. */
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

/** The sealed snapshot document itself. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** Every tunable constant of the model, stated once so the dashboard can quote them. */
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

/** The model's name; the dashboard prints it next to the board. */
export const MODEL_VERSION = 'radar-2-peer';

/** How many already-live protocols the dashboard's Live view lists, largest first. */
export const LIVE_ROWS = 24;

/** A single step of a farm plan: the move, its price tag, its clock. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** A ranked board row, in full: the protocol, its implied value, and the model run that produced it. */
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

/** The compact per-row shape the dashboard consumes. */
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

/** A protocol whose token already trades: shown at market value, never model value. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** One line of the dashboard's calibration panel: a category, its peer count, its multiple. */
export interface CategoryStat {
  category: string;
  peers: number;
  multiple: number;
}

/** The dashboard's whole payload: board, live set, calibration, and the model behind them. */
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

/** Raised when a snapshot is not shaped like anything this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const MS_PER_DAY = 86_400_000;

/** Clamp `value` into the closed interval [lo, hi]. */
function clampTo(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

/** `value` when it is a finite number, otherwise `fallback`. */
function asFinite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/**
 * Whole days between the listing date and the snapshot date, never negative.
 * Null when the protocol carries no usable listing date.
 */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const end = Date.parse(`${asOf}T00:00:00Z`);
  const start = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(end) || !Number.isFinite(start)) return null;
  const days = Math.floor((end - start) / MS_PER_DAY);
  return days < 0 ? 0 : days;
}

/** Round to four decimal places — the precision the board publishes multipliers at. */
function round4(n: number): number {
  return Math.round(n * 1e4) / 1e4;
}

/** The middle of a list of numbers; the mean of the two middles when the count is even. */
function medianOf(xs: number[]): number {
  const ordered = [...xs].sort((x, y) => x - y);
  const half = Math.floor(ordered.length / 2);
  if (ordered.length % 2 === 1) return ordered[half]!;
  return (ordered[half - 1]! + ordered[half]!) / 2;
}

/** The calibration distilled from the snapshot's tokenised protocols. */
export interface PeerTable {
  global: number;
  peers: number;
  byCategory: Map<string, { median: number; n: number }>;
}

// Peer ratios enter every median only after winsorising into this band.
const PEER_RATIO_MIN = 0.02;
const PEER_RATIO_MAX = 1.5;

/**
 * Build the peer table: for every protocol that already trades a token, take
 * market cap over TVL, winsorise it, and keep the medians — per category and
 * across the whole snapshot.
 */
export function peerTable(snapshot: Snapshot): PeerTable {
  const allRatios: number[] = [];
  const perCategory = new Map<string, number[]>();
  for (const proto of snapshot.protocols) {
    if (proto.mcap_usd === null || proto.mcap_usd <= 0 || proto.tvl_usd <= 0) continue;
    const rawRatio = proto.mcap_usd / proto.tvl_usd;
    if (!Number.isFinite(rawRatio) || rawRatio <= 0) continue;
    const ratio = clampTo(rawRatio, PEER_RATIO_MIN, PEER_RATIO_MAX);
    allRatios.push(ratio);
    if (proto.category !== null) {
      const bucket = perCategory.get(proto.category) ?? [];
      bucket.push(ratio);
      perCategory.set(proto.category, bucket);
    }
  }
  const medians = new Map<string, { median: number; n: number }>();
  for (const [category, bucket] of perCategory) {
    medians.set(category, { median: medianOf(bucket), n: bucket.length });
  }
  const global = allRatios.length > 0 ? medianOf(allRatios) : 0.2;
  return { global, peers: allRatios.length, byCategory: medians };
}

/** The multiple a single protocol is scored with, and which evidence produced it. */
export function multipleFor(
  p: SnapshotProtocol,
  table: PeerTable,
  model: ModelConstants = MODEL,
): { multiple: number; source: 'category' | 'shrunk' | 'global'; peers: number } {
  const cat = p.category !== null ? table.byCategory.get(p.category) : undefined;
  let chosen: number;
  let source: 'category' | 'shrunk' | 'global';
  let peers = 0;
  if (cat !== undefined && cat.n >= model.category_min_peers) {
    chosen = cat.median;
    source = 'category';
    peers = cat.n;
  } else if (cat !== undefined && cat.n >= 1) {
    const weight = cat.n / (cat.n + model.shrink_k);
    chosen = weight * cat.median + (1 - weight) * table.global;
    source = 'shrunk';
    peers = cat.n;
  } else {
    chosen = table.global;
    source = 'global';
  }
  return { multiple: clampTo(chosen, model.multiple_floor, model.multiple_cap), source, peers };
}

/** Score one protocol: its implied value and every ingredient that went into it. */
export function impliedValue(
  protocol: SnapshotProtocol,
  asOf: string,
  table: PeerTable,
  model: ModelConstants = MODEL,
): { implied: number; multiple: number; source: 'category' | 'shrunk' | 'global'; peers: number; growthPct: number; growthMult: number; maturityMult: number; age: number | null } {
  const age = ageDays(asOf, protocol.listed_at);
  const growthPct = clampTo(asFinite(protocol.change_7d, 0), model.growth_floor, model.growth_cap);
  const growthMult = 1 + (growthPct / 100) * model.growth_weight;
  const effectiveAge = age ?? model.unknown_age_days;
  const maturityMult =
    model.maturity_floor +
    (clampTo(effectiveAge, 0, model.maturity_days) / model.maturity_days) * model.maturity_range;
  const scored = multipleFor(protocol, table, model);
  const baseValue = protocol.tvl_usd * scored.multiple;
  const implied = Math.max(1, Math.round(baseValue * growthMult * maturityMult));
  return {
    implied,
    multiple: scored.multiple,
    source: scored.source,
    peers: scored.peers,
    growthPct,
    growthMult,
    maturityMult,
    age,
  };
}

// The screen. DefiLlama's convention is that a name trailing a release marker
// is a pool belonging to another protocol, not a protocol of its own.
const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

// Categories the house screen excludes outright: wrappers around a token that
// already trades, and centralised exchanges.
const EXCLUDED_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);

// A name that calls itself wrapped or staked is a product of some other asset.
const WRAPPER_WORD = /\b(wrapped|staked|staking)\b/i;

// A name opening with an exchange's name is that exchange's own product.
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

/** True when the protocol records no token at all: no market cap, no gecko id, no symbol. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/**
 * True when the board may rank the protocol: pre-token, and clear of the house
 * screen — no excluded category, no wrapper wording, no exchange prefix, no
 * version suffix. The watchlist was built with this screen; the radar below
 * the floor applies it unchanged.
 */
export function isRankable(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  if (WRAPPER_WORD.test(p.name)) return false;
  if (EXCHANGE_PREFIX.test(p.name)) return false;
  if (VERSION_SUFFIX.test(p.name)) return false;
  return true;
}

/** Index a protocol list by slug. */
function indexBySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  const index = new Map<string, SnapshotProtocol>();
  for (const p of protocols) index.set(p.slug, p);
  return index;
}

/** Assemble the ranked board: watchlist floor first, then every other rankable protocol, strongest first. */
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const table = peerTable(snapshot);
  const index = indexBySlug(snapshot.protocols);
  const picked = new Map<string, SnapshotProtocol>();
  // Floor first: each watchlist slug the snapshot still carries joins the board
  // unconditionally — coverage of the watchlist is a promise, not a by-product.
  for (const slug of snapshot.watchlist) {
    const proto = index.get(slug);
    if (proto !== undefined) picked.set(slug, proto);
  }
  // Then the early radar proper: any remaining rankable pre-token protocol, at
  // whatever TVL the snapshot records. The screen decides; size does not.
  for (const proto of snapshot.protocols) {
    if (!picked.has(proto.slug) && isRankable(proto)) picked.set(proto.slug, proto);
  }

  const scored = [...picked.values()].map((proto) => ({ proto, ...impliedValue(proto, snapshot.as_of, table, model) }));
  scored.sort((a, b) => {
    if (b.implied !== a.implied) return b.implied - a.implied;
    return a.proto.slug < b.proto.slug ? -1 : a.proto.slug > b.proto.slug ? 1 : 0;
  });
  return scored.map((entry, i) => ({
    rank: i + 1,
    slug: entry.proto.slug,
    name: entry.proto.name,
    category: entry.proto.category,
    chains: entry.proto.chains,
    tvl_usd: entry.proto.tvl_usd,
    change_7d: entry.proto.change_7d,
    mcap_usd: entry.proto.mcap_usd,
    listed_at: entry.proto.listed_at,
    gecko_id: entry.proto.gecko_id,
    symbol: entry.proto.symbol,
    token_status: 'pre-token',
    age_days: entry.age,
    implied_value_usd: entry.implied,
    model: {
      multiple: round4(entry.multiple),
      multiple_source: entry.source,
      peer_count: entry.peers,
      growth_pct: entry.growthPct,
      growth_multiplier: round4(entry.growthMult),
      maturity_multiplier: round4(entry.maturityMult),
      age_days: entry.age,
    },
    farm_steps: farmSteps(entry.proto, entry.age).map(stepText),
  }));
}

/** Flatten a farm step to one published string, held inside the gate's 20..600 character band. */
export function stepText(step: FarmStep): string {
  let text = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (text.length > 600) text = `${text.slice(0, 596)}...`;
  if (text.length < 20) text = `${text} Hold the position and check the protocol's own page.`;
  return text;
}

/** The chain a protocol leads with, or a neutral stand-in when it names none. */
function leadChain(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** Rough gas, in dollars, for one transaction on the protocol's lead chain. */
function gasCostUsd(p: SnapshotProtocol): number {
  const chain = leadChain(p);
  if (chain === 'Ethereum') return 9;
  if (chain === 'Bitcoin' || chain === 'BSC') return 2;
  return 1;
}

/** The capital a single farm position calls for, scaled to the protocol's own TVL. */
function positionCapital(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  if (p.tvl_usd >= 20_000_000) return 75;
  return 50;
}

/** The minimum hold, in days: younger protocols earn a longer qualifying window. */
function holdWindowDays(age: number | null): number {
  if (age === null) return 45;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** The opening move of a farm plan: the core position the protocol's category calls for. */
function openingMove(p: SnapshotProtocol, capital: number, chain: string): string {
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

/** The weekly rhythm of a farm plan: the repeat move that reads as a user, not a drive-by. */
function weeklyCadence(p: SnapshotProtocol, gas: number): { text: string; cost: string; time: string } {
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
 * A protocol's farm plan, six steps long. Every step is derived from the
 * protocol's own record — its category, chains, TVL and age: the wallet, the
 * opening position, the weekly cadence, the hold, the claim-safety check and
 * the log. Nothing is hand-written per protocol.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = leadChain(p);
  const capital = positionCapital(p);
  const hold = holdWindowDays(age);
  const gas = gasCostUsd(p);
  const weekly = weeklyCadence(p, gas);
  const secondChain = p.chains.length > 1 ? ` It also runs on ${p.chains[1]}, so repeat the core position there at half size if gas allows.` : '';
  return [
    {
      text: `Use a fresh wallet that holds only the funds you plan to farm with, fund it from an exchange rather than from your main wallet, and keep its seed phrase offline.`,
      cost: 'under $3 for the first funding transaction',
      time: '10 minutes',
    },
    {
      text: openingMove(p, capital, chain) + secondChain,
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

/** The already-live protocols for the dashboard's Live view: largest market cap first, CEX excluded. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  const live = snapshot.protocols.filter((p) => !isPreToken(p) && p.category !== 'CEX');
  live.sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd);
  return live.slice(0, LIVE_ROWS).map((p) => ({
    slug: p.slug,
    name: p.name,
    category: p.category,
    chains: p.chains,
    tvl_usd: p.tvl_usd,
    mcap_usd: p.mcap_usd,
    change_7d: p.change_7d,
  }));
}

/** Flatten a full board row into the dashboard's compact row, flagging watchlist membership. */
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

/** Run the whole model over a snapshot: the ranked board plus everything the dashboard renders. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const table = peerTable(snapshot);
  const board = buildBoard(snapshot, model);
  const live = liveRows(snapshot);
  const watchlist = new Set(snapshot.watchlist);
  const earlyCount = board.filter((r) => !watchlist.has(r.slug)).length;
  const categories: CategoryStat[] = [...table.byCategory.entries()]
    .map(([category, stat]) => ({ category, peers: stat.n, multiple: round4(stat.median) }))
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
    early_size: earlyCount,
    live_size: live.length,
    rows: board.map((r) => radarRow(r, watchlist)),
    live,
  };
  return { board, radar };
}

/** Parse a snapshot out of raw file text, refusing anything that is not the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const doc = raw as Record<string, unknown>;
  if (typeof doc.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(doc.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof doc.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof doc.floor_usd !== 'number' || !Number.isSafeInteger(doc.floor_usd) || doc.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(doc.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(doc.watchlist) || doc.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = doc.protocols.map((entry, i) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = entry as Record<string, unknown>;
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
    as_of: doc.as_of,
    source: doc.source,
    floor_usd: doc.floor_usd,
    protocols,
    watchlist: doc.watchlist as string[],
  };
}

/**
 * The reason a board is not one the gate will accept, or null when it is:
 * watchlist coverage, consecutive ranks, descending implied values, a board
 * that actually discriminates, and well-formed farm steps on every row.
 */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const boardSlugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !boardSlugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const row of board) {
    const steps = row.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${row.slug} has ${steps.length} farm steps`;
    for (const s of steps) if (s.length < 20 || s.length > 600) return `${row.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(row.implied_value_usd) || row.implied_value_usd <= 0) return `${row.slug} has implied value ${row.implied_value_usd}`;
  }
  return null;
}

/** The dashboard's dataset as a single script tag payload: no fetch, no network, just the data. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
