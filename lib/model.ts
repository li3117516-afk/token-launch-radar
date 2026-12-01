// Launch Radar model: the sealed snapshot in, a ranked board of pre-token protocols out.
//
// The idea in one paragraph. The snapshot itself contains the market's own answer to "what is a
// dollar of TVL worth as a token?": every protocol whose token already trades carries both a TVL
// and a market cap. For each category, this model takes the median market-cap-per-TVL of the
// tokenised protocols in that category and applies it to the pre-token protocols of the same
// category, then adjusts for the protocol's own seven-day momentum, for how long it has run
// without a token (a longer record is a more credible launch), and for how widely it is deployed
// across chains. Nothing is priced from a list of names: the same arithmetic scores every row,
// and every factor a row carries is printed on its detail view so a reader can check it.
//
//   implied = TVL x peerMultiple(category) x momentum x maturity x breadth
//
// peerMultiple  median(mcap / tvl) over the category's live-token protocols in this snapshot,
//               categories with fewer than MIN_PEERS live peers fall back to the global median;
//               the result is clamped to [MULTIPLE_MIN, MULTIPLE_MAX] so one thin category
//               cannot price a board row at an absurd figure.
// momentum      change_7d clamped to [-50, +100] percent, mapped by 1 + 0.75 x pct / 100 and
//               clamped to [0.6, 1.75]: a hot week lifts a value, never doubles it.
// maturity      0.75 + 0.5 x min(age_days, 1460) / 1460, so a four-year record earns x1.25 and a
//               brand-new listing x0.75; an unknown listing date is scored at the board's median
//               known age, and the row says so.
// breadth       1 + 0.03 per chain beyond the first, capped at eight extra chains (x1.24):
//               a protocol live on nine chains has more surface for a launch than a single-chain one.

/** One protocol record, exactly the ten fields the sealed snapshot carries. */
export interface Protocol {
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

/** The sealed snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

/** The model's fixed constants, printed on the dashboard's model page. */
export const TUNING = {
  min_peers: 4,
  multiple_min: 0.05,
  multiple_max: 3,
  momentum_weight: 0.75,
  momentum_pct_floor: -50,
  momentum_pct_cap: 100,
  momentum_min: 0.6,
  momentum_max: 1.75,
  maturity_base: 0.75,
  maturity_span: 0.5,
  maturity_days: 1460,
  breadth_per_chain: 0.03,
  breadth_extra_chains: 8,
  live_rows: 24,
} as const;

export const MODEL_VERSION = 'peer-multiple-2';

/** Thrown when the snapshot is not the shape this model can score. */
export class SnapshotError extends Error {}

const DAY = 86_400_000;
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const round4 = (v: number): number => Math.round(v * 10_000) / 10_000;

/** Whole days between the day DefiLlama began tracking a protocol and the snapshot's day. */
export function ageInDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const end = Date.parse(`${asOf}T00:00:00Z`);
  const start = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(end) || !Number.isFinite(start)) return null;
  return Math.max(0, Math.floor((end - start) / DAY));
}

/** A protocol records no token when all three token fields are null. */
export const recordsNoToken = (p: Protocol): boolean => p.mcap_usd === null && p.gecko_id === null && p.symbol === null;

/** A protocol whose token already trades: the market prices it, the model does not. */
const hasLiveToken = (p: Protocol): boolean => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0;

/** DefiLlama's version marker: a name ending in a release is a pool of another protocol. */
const VERSIONED_NAME = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Rankable on the board: records no token, is not an exchange itself, is not a versioned pool. */
export function isRankable(p: Protocol): boolean {
  return recordsNoToken(p) && p.category !== 'CEX' && !VERSIONED_NAME.test(p.name);
}

/** The median of a non-empty list of numbers. */
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** What one category's live-token protocols say a dollar of TVL is worth as a token. */
export interface PeerMultiple {
  multiple: number;
  peers: number;
  fallback: boolean;
}

/** Peer multiples for every category, derived from the snapshot's own live-token protocols. */
export function peerMultiples(snapshot: Snapshot): { byCategory: Map<string, PeerMultiple>; global: PeerMultiple } {
  const ratiosByCategory = new Map<string, number[]>();
  const allRatios: number[] = [];
  for (const p of snapshot.protocols) {
    if (!hasLiveToken(p)) continue;
    const ratio = p.mcap_usd! / p.tvl_usd;
    if (!Number.isFinite(ratio) || ratio <= 0) continue;
    allRatios.push(ratio);
    const key = p.category ?? 'Uncategorised';
    const list = ratiosByCategory.get(key);
    if (list === undefined) ratiosByCategory.set(key, [ratio]);
    else list.push(ratio);
  }
  const globalRaw = allRatios.length > 0 ? median(allRatios) : 1;
  const global: PeerMultiple = {
    multiple: round4(clamp(globalRaw, TUNING.multiple_min, TUNING.multiple_max)),
    peers: allRatios.length,
    fallback: false,
  };
  const byCategory = new Map<string, PeerMultiple>();
  for (const [category, ratios] of ratiosByCategory) {
    if (ratios.length >= TUNING.min_peers) {
      byCategory.set(category, {
        multiple: round4(clamp(median(ratios), TUNING.multiple_min, TUNING.multiple_max)),
        peers: ratios.length,
        fallback: false,
      });
    } else {
      byCategory.set(category, { multiple: global.multiple, peers: ratios.length, fallback: true });
    }
  }
  return { byCategory, global };
}

/** The peer multiple one protocol is priced with, and how many live peers stand behind it. */
function multipleFor(p: Protocol, peers: { byCategory: Map<string, PeerMultiple>; global: PeerMultiple }): PeerMultiple {
  return peers.byCategory.get(p.category ?? 'Uncategorised') ?? { multiple: peers.global.multiple, peers: 0, fallback: true };
}

/** The four factors of one protocol's implied value, each printed on its detail view. */
export interface Factors {
  peer_multiple: number;
  peer_count: number;
  peer_fallback: boolean;
  momentum_pct: number;
  momentum: number;
  maturity: number;
  breadth: number;
  age_days: number | null;
  age_assumed: boolean;
}

/** Score one protocol: its implied value and the factors that produced it. */
export function scoreProtocol(p: Protocol, asOf: string, peers: { byCategory: Map<string, PeerMultiple>; global: PeerMultiple }, medianAge: number): { implied: number; factors: Factors } {
  const peer = multipleFor(p, peers);
  const rawChange = typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : 0;
  const pct = clamp(rawChange, TUNING.momentum_pct_floor, TUNING.momentum_pct_cap);
  const momentum = clamp(1 + (pct / 100) * TUNING.momentum_weight, TUNING.momentum_min, TUNING.momentum_max);
  const age = ageInDays(asOf, p.listed_at);
  const ageUsed = age ?? medianAge;
  const maturity = TUNING.maturity_base + (clamp(ageUsed, 0, TUNING.maturity_days) / TUNING.maturity_days) * TUNING.maturity_span;
  const breadth = 1 + TUNING.breadth_per_chain * Math.min(Math.max(p.chains.length - 1, 0), TUNING.breadth_extra_chains);
  const implied = Math.max(1, Math.round(p.tvl_usd * peer.multiple * momentum * maturity * breadth));
  return {
    implied,
    factors: {
      peer_multiple: peer.multiple,
      peer_count: peer.peers,
      peer_fallback: peer.fallback,
      momentum_pct: round4(pct),
      momentum: round4(momentum),
      maturity: round4(maturity),
      breadth: round4(breadth),
      age_days: age,
      age_assumed: age === null,
    },
  };
}

/** A 0-100 readiness score for display only: size, record length and momentum, log-scaled. */
function readiness(implied: number, ageUsed: number, momentum: number): number {
  const size = clamp(Math.log10(Math.max(implied, 1)) / 9, 0, 1); // $1B of implied value reads full
  const record = clamp(ageUsed / TUNING.maturity_days, 0, 1);
  const heat = clamp((momentum - TUNING.momentum_min) / (TUNING.momentum_max - TUNING.momentum_min), 0, 1);
  return Math.round(100 * (0.5 * size + 0.3 * record + 0.2 * heat));
}

// ---------------------------------------------------------------------------
// Farm plans. One playbook per category family, parameterised by the protocol's
// own record: its chains set the gas bill, its TVL tier sets the position size,
// its age sets the qualifying window. Every step carries a cost and a time.
// ---------------------------------------------------------------------------

/** Rough gas for one transaction on a chain, in dollars, from the chain's family. */
function gasFor(chain: string): { label: string; usd: number } {
  const c = chain.toLowerCase();
  if (c === 'ethereum') return { label: 'about $12 of Ethereum gas', usd: 12 };
  if (c === 'solana') return { label: 'under $0.10 of Solana fees', usd: 1 };
  if (c === 'bitcoin' || c === 'btc') return { label: 'about $3 of Bitcoin fees', usd: 3 };
  if (['arbitrum', 'base', 'optimism', 'zksync era', 'linea', 'scroll', 'mantle', 'blast', 'mode', 'taiko'].includes(c)) {
    return { label: 'about $1 of gas on ' + chain, usd: 1 };
  }
  if (['bsc', 'polygon', 'avalanche', 'gnosis', 'fantom', 'sonic', 'berachain', 'monad', 'hyperliquid l1'].includes(c)) {
    return { label: 'about $0.50 of gas on ' + chain, usd: 1 };
  }
  return { label: 'a few dollars of gas on ' + chain, usd: 3 };
}

/** The position size a farm plan works with, from the protocol's own TVL tier. */
function positionFor(tvl: number): number {
  if (tvl >= 1_000_000_000) return 500;
  if (tvl >= 250_000_000) return 250;
  if (tvl >= 50_000_000) return 100;
  if (tvl >= 10_000_000) return 50;
  return 25;
}

/** The qualifying window a plan holds for, from the protocol's age. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 45;
  if (age < 180) return 60;
  if (age < 540) return 45;
  return 30;
}

interface Playbook {
  open: (name: string, chain: string, usd: number) => string;
  deepen: (name: string, chain: string, usd: number) => string;
  weekly: string;
}

/** Category playbooks: the concrete first position and the follow-up action for each family. */
const PLAYBOOKS: { match: (category: string) => boolean; book: Playbook }[] = [
  {
    match: (c) => c.includes('lend') || c.includes('cdp') || c.includes('collateral'),
    book: {
      open: (n, ch, $) => `Supply $${$} of USDC to ${n} on ${ch} from the farm wallet, choosing the market with the deepest liquidity.`,
      deepen: (n, ch, $) => `Borrow about 30% against the position (roughly $${Math.round($ * 0.3)}) and re-supply it once, keeping the health factor above 1.6 so a normal price swing cannot liquidate you.`,
      weekly: 'Repay and re-borrow a small slice, or move the supply between two markets, so the wallet shows recurring borrowing activity rather than one parked deposit.',
    },
  },
  {
    match: (c) => c.includes('dex') || c.includes('amm') || c.includes('order book'),
    book: {
      open: (n, ch, $) => `Provide $${$} of liquidity to ${n}'s busiest stable or blue-chip pool on ${ch}, split evenly on both sides of the pair.`,
      deepen: (n, ch, $) => `Route your weekly swaps through ${n} itself instead of an aggregator, and stake the LP receipt if the app offers a gauge or locker for it.`,
      weekly: 'Make two or three real swaps through the app each week and re-centre the LP range if it drifts out, rather than adding and removing the whole position.',
    },
  },
  {
    match: (c) => c.includes('bridge') || c.includes('interoperability'),
    book: {
      open: (n, ch, $) => `Bridge $${$} of USDC from Ethereum to ${ch} through ${n}, then use the bridged funds in one app on the far side so the trip is not a round trip.`,
      deepen: (n, ch, $) => `Bridge a second, smaller amount to a different destination chain ${n} serves, so the wallet has real routes in more than one direction.`,
      weekly: 'Bridge one small transfer (about $25) each week in a varying direction, and keep the destination funds working instead of bridging straight back.',
    },
  },
  {
    match: (c) => c.includes('staking') || c.includes('restak'),
    book: {
      open: (n, ch, $) => `Stake $${$} of the chain's staking asset through ${n} on ${ch} and keep the liquid receipt token in the same wallet.`,
      deepen: (n, ch, $) => `Put the receipt token to work in one lending market or pool that ${n} integrates with, so the wallet shows both the stake and a second-order use.`,
      weekly: 'Add a small top-up stake (about $10) each week and claim or compound any rewards in the app, keeping the position visibly active.',
    },
  },
  {
    match: (c) => c.includes('perpetual') || c.includes('derivative') || c.includes('options'),
    book: {
      open: (n, ch, $) => `Deposit $${$} of USDC as margin on ${n} and open one small hedged position (long and short legs of similar size) so the account trades without directional risk.`,
      deepen: (n, ch, $) => `Close and reopen the hedge at a slightly different size, and try one limit order, so the account shows ordinary trading behaviour rather than a single deposit.`,
      weekly: 'Trade two or three small sessions a week (about 15 minutes each) and keep total fees paid modest: volume counts, liquidation does not help.',
    },
  },
  {
    match: (c) => c.includes('curator') || c.includes('allocator') || c.includes('vault'),
    book: {
      open: (n, ch, $) => `Deposit $${$} of USDC into a ${n} vault on ${ch}, choosing the vault with the longest track record rather than the highest advertised yield.`,
      deepen: (n, ch, $) => `Split a second deposit of about $${Math.round($ * 0.4)} into a different ${n} vault, so the wallet holds shares of more than one strategy.`,
      weekly: 'Check the vault share price once a week and make one small deposit or partial withdrawal a month, so the history reads as a saver, not a snapshot tourist.',
    },
  },
  {
    match: (c) => c.includes('rwa') || c.includes('real world'),
    book: {
      open: (n, ch, $) => `Complete ${n}'s onboarding or allowlist step if it asks for one, then mint $${$} of its yield-bearing asset on ${ch}.`,
      deepen: (n, ch, $) => `Hold the asset past one full distribution or interest period, and use ${n}'s own redemption quote once (without exiting) so the wallet is a known holder.`,
      weekly: 'No weekly trade is needed: log in weekly, read the asset report the app publishes, and add about $10 a month so the balance grows like a holder\'s.',
    },
  },
  {
    match: (c) => c.includes('yield') || c.includes('farm'),
    book: {
      open: (n, ch, $) => `Deposit $${$} of USDC into ${n}'s main vault or pool on ${ch} and keep the receipt in the farm wallet.`,
      deepen: (n, ch, $) => `Claim the first rewards inside ${n}'s app and restake them once, so the wallet shows the full deposit-claim-compound loop.`,
      weekly: 'Compound or claim once a week (about 10 minutes) and top up by about $10, keeping the position open across weekly snapshots.',
    },
  },
  {
    match: (c) => c.includes('stable') || c.includes('basis'),
    book: {
      open: (n, ch, $) => `Mint or deposit $${$} of the stable asset through ${n} on ${ch}, using the app's own mint page rather than a secondary market.`,
      deepen: (n, ch, $) => `Supply half the minted asset to a lending market ${n} points to, so the wallet both mints and uses the stablecoin.`,
      weekly: 'Mint or redeem a small amount (about $20) each week in alternating directions, keeping a core balance in place the whole time.',
    },
  },
  {
    match: (c) => c.includes('prediction'),
    book: {
      open: (n, ch, $) => `Fund $${$} on ${n} and take one position in its most liquid market, sized at about a fifth of the deposit.`,
      deepen: (n, ch, $) => `Take positions in two further markets in different categories, so the account reads as a participant rather than a one-market bet.`,
      weekly: 'Place one or two small positions a week and settle expired ones promptly; steady participation is what a points program can see.',
    },
  },
  {
    match: (c) => c.includes('insurance'),
    book: {
      open: (n, ch, $) => `Buy $${$} of cover from ${n} on ${ch} against a position you actually hold, for the longest term the premium allows.`,
      deepen: (n, ch, $) => `Stake a smaller amount (about $${Math.round($ * 0.3)}) into ${n}'s underwriting pool if it offers one, so the wallet is both a buyer and a backer.`,
      weekly: 'No weekly action is needed: review the cover monthly and renew before it lapses, so the wallet never shows a gap.',
    },
  },
];

/** The generic playbook for a category with no family of its own. */
const GENERIC_BOOK: Playbook = {
  open: (n, ch, $) => `Deposit $${$} of USDC into ${n} on ${ch} through its main app flow, and keep the position open.`,
  deepen: (n, ch, $) => `Use one more of ${n}'s core features with a small amount (about $${Math.round($ * 0.3)}), so the wallet shows the product used as intended, not just funded.`,
  weekly: 'Make one small qualifying action each week in the app (a deposit, a claim or a setting change), so the wallet is active in more than one weekly snapshot.',
};

/** One farm step as the gate reads it: the action, then its cost and its time. */
function step(action: string, cost: string, time: string): string {
  let s = `${action} Cost: ${cost}. Time: ${time}.`;
  if (s.length > 600) s = `${s.slice(0, 597)}...`;
  if (s.length < 20) s = `${s} Keep the position open.`;
  return s;
}

/** A protocol's farm plan: six concrete steps with costs and times, from its own record. */
export function farmPlan(p: Protocol, age: number | null): string[] {
  const chain = p.chains.length > 0 ? p.chains[0]! : 'its main chain';
  const gas = gasFor(chain);
  const capital = positionFor(p.tvl_usd);
  const hold = holdDaysFor(age);
  const category = (p.category ?? '').toLowerCase();
  const book = (PLAYBOOKS.find((entry) => entry.match(category)) ?? { book: GENERIC_BOOK }).book;
  return [
    step(
      `Open a fresh wallet for ${p.name} alone, fund it from your main wallet, and keep its seed phrase offline; one wallet per protocol keeps a sybil screen from linking your farms.`,
      'no fee beyond the funding transfer',
      '10 minutes',
    ),
    step(book.open(p.name, chain, capital), `$${capital} of capital plus ${gas.label}`, '15 minutes to set up'),
    step(book.deepen(p.name, chain, capital), `about $${Math.max(2, Math.round(gas.usd / 2))} of gas, no new capital beyond the position`, '15 minutes'),
    step(book.weekly, `about $${Math.max(1, Math.round(gas.usd / 4))} of gas a week`, '10 minutes a week'),
    step(
      `Hold the position for at least ${hold} days, so the activity stands in several weekly snapshots rather than one; ${p.name} has run ${age === null ? 'for an unrecorded span' : `about ${Math.round(age / 30)} months`} without a token, and a launch rarely rewards a single week's visit.`,
      `the $${capital} stays in the position; expect normal market risk on it`,
      `${hold} days`,
    ),
    step(
      `Before withdrawing, check ${p.name}'s own site and verified channels for a points or rewards page, and claim only from a link the protocol itself publishes; never pay a third party to claim.`,
      'nothing to check; a claim fee charged by anyone else is a scam signal',
      '10 minutes, then 5 minutes a month in a farm log',
    ),
  ];
}

// ---------------------------------------------------------------------------
// The board and the dashboard's data.
// ---------------------------------------------------------------------------

/** One row of board.json. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  peer_multiple: number;
  momentum: number;
  maturity: number;
  breadth: number;
  farm_steps: string[];
}

/** One row as the dashboard reads it: the board row plus display extras. */
export interface DashRow extends BoardRow {
  watchlist: boolean;
  readiness: number;
  peer_count: number;
  peer_fallback: boolean;
  age_assumed: boolean;
}

/** A protocol whose token already trades, shown at the market's own value. */
export interface LiveRow {
  slug: string;
  name: string;
  symbol: string | null;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
  multiple: number;
  change_7d: number | null;
}

/** Everything data.js hands the page. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  formula: string;
  global_multiple: number;
  global_peers: number;
  category_multiples: { category: string; multiple: number; peers: number; fallback: boolean }[];
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  total_implied_usd: number;
  median_age_days: number;
  rows: DashRow[];
  live: LiveRow[];
}

/** Build the ranked board and the dashboard's data from one snapshot. */
export function buildEntry(snapshot: Snapshot): { board: BoardRow[]; data: RadarData } {
  const peers = peerMultiples(snapshot);
  const knownAges = snapshot.protocols
    .map((p) => ageInDays(snapshot.as_of, p.listed_at))
    .filter((a): a is number => a !== null)
    .sort((a, b) => a - b);
  const medianAge = knownAges.length > 0 ? knownAges[Math.floor(knownAges.length / 2)]! : 365;
  const watch = new Set(snapshot.watchlist);

  const chosen = new Map<string, Protocol>();
  for (const slug of snapshot.watchlist) {
    const p = snapshot.protocols.find((candidate) => candidate.slug === slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  // Below the floor the radar ranges freely over every rankable pre-token protocol: those are
  // the early finds. Above the floor it does not add any: a protocol that size which the house
  // rule left off the watchlist failed one of its product screens (a wrapped, staked or bridged
  // product of a token that already trades, a versioned pool, an exchange's own product), and
  // ranking it as a launch candidate would contradict the snapshot's own record.
  for (const p of snapshot.protocols) {
    if (!chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd) chosen.set(p.slug, p);
  }

  const scored = [...chosen.values()].map((p) => {
    const { implied, factors } = scoreProtocol(p, snapshot.as_of, peers, medianAge);
    return { p, implied, factors };
  });
  scored.sort((a, b) => b.implied - a.implied || b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : 1));

  const board: BoardRow[] = scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    listed_at: s.p.listed_at,
    age_days: s.factors.age_days,
    implied_value_usd: s.implied,
    peer_multiple: s.factors.peer_multiple,
    momentum: s.factors.momentum,
    maturity: s.factors.maturity,
    breadth: s.factors.breadth,
    farm_steps: farmPlan(s.p, s.factors.age_days),
  }));

  const rows: DashRow[] = board.map((row, i) => {
    const s = scored[i]!;
    return {
      ...row,
      watchlist: watch.has(row.slug),
      readiness: readiness(row.implied_value_usd, s.factors.age_days ?? medianAge, s.factors.momentum),
      peer_count: s.factors.peer_count,
      peer_fallback: s.factors.peer_fallback,
      age_assumed: s.factors.age_assumed,
    };
  });

  const live: LiveRow[] = snapshot.protocols
    .filter((p) => hasLiveToken(p) && p.category !== 'CEX')
    .sort((a, b) => b.mcap_usd! - a.mcap_usd! || (a.slug < b.slug ? -1 : 1))
    .slice(0, TUNING.live_rows)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      symbol: p.symbol,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd!,
      multiple: round4(p.mcap_usd! / p.tvl_usd),
      change_7d: p.change_7d,
    }));

  const categoryMultiples = [...peers.byCategory.entries()]
    .map(([category, peer]) => ({ category, multiple: peer.multiple, peers: peer.peers, fallback: peer.fallback }))
    .sort((a, b) => b.peers - a.peers || (a.category < b.category ? -1 : 1));

  const data: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    formula: 'implied value = TVL x category peer multiple (median mcap/TVL of live-token peers) x momentum (7d TVL change) x maturity (time without a token) x breadth (chains)',
    global_multiple: peers.global.multiple,
    global_peers: peers.global.peers,
    category_multiples: categoryMultiples,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: board.length - [...watch].filter((slug) => chosen.has(slug)).length,
    live_size: live.length,
    total_implied_usd: board.reduce((sum, row) => sum + row.implied_value_usd, 0),
    median_age_days: medianAge,
    rows,
    live,
  };
  return { board, data };
}

/** The first reason a board breaks the gate's shape, or null when it stands. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board holds ${board.length} rows, outside 100..4000`;
  const slugs = new Set<string>();
  let previous = Number.POSITIVE_INFINITY;
  let allSame = board.length > 1;
  for (let i = 0; i < board.length; i++) {
    const row = board[i]!;
    if (row.rank !== i + 1) return `row ${row.slug} carries rank ${row.rank} where ${i + 1} belongs`;
    if (slugs.has(row.slug)) return `slug ${row.slug} appears twice`;
    slugs.add(row.slug);
    if (row.implied_value_usd > previous) return `implied value rises at rank ${row.rank}`;
    if (row.implied_value_usd !== board[0]!.implied_value_usd) allSame = false;
    previous = row.implied_value_usd;
    if (!Number.isInteger(row.implied_value_usd) || row.implied_value_usd <= 0) return `row ${row.slug} has a bad implied value`;
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) return `row ${row.slug} has ${row.farm_steps.length} farm steps`;
    for (const s of row.farm_steps) {
      const trimmed = s.trim();
      if (trimmed.length < 20 || trimmed.length > 600) return `row ${row.slug} has a farm step of ${trimmed.length} characters`;
    }
  }
  if (allSame) return 'every row carries the same implied value: not a ranking';
  for (const slug of snapshot.watchlist) if (!slugs.has(slug)) return `watchlist slug ${slug} is missing from the board`;
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  for (const row of board) if (!known.has(row.slug)) return `row ${row.slug} is not a protocol of the snapshot`;
  return null;
}

/** Parse and validate the snapshot's outer shape. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not an object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || typeof o.source !== 'string' || typeof o.floor_usd !== 'number') {
    throw new SnapshotError('snapshot.json lacks as_of, source or floor_usd');
  }
  if (!Array.isArray(o.protocols) || !Array.isArray(o.watchlist)) throw new SnapshotError('snapshot.json lacks protocols or watchlist');
  return raw as Snapshot;
}

/** data.js: the dashboard's whole world, as one script that sets window.RADAR. */
export function dataScript(data: RadarData): string {
  return `window.RADAR = ${JSON.stringify(data)};\n`;
}
