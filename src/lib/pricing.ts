import { type JerseyTier, type Order, type PantShellType, type SalePrices, type SockType } from './types';
import { buildsDiffer, captainCounts, computeTotals, perSetShellTypes, perSetSockTypes, setBuilds } from './order-utils';

/**
 * Pricing. KEENAN ONLY — see the money rule in CLAUDE.md.
 *
 * THE PRICES LIVE IN SETTINGS (`AppSettings.salePrices`, Keenan 2026-12-17),
 * starting from the 2 October 2026 price list (`DEFAULT_SALE_PRICES`). This
 * file is the RULES — which price applies to what — and holds no number.
 * Every caller passes the saved prices (`settings.salePrices`).
 *
 * Every order from Design Talk on is priced AUTOMATICALLY from what's on it:
 * tier × jersey count, socks, shells, the add-ons the order sheet already
 * records, the under-8 surcharge and the team bundle. `orderValue` on the
 * order is a manual OVERRIDE, null by default — set it and that number wins;
 * clear it and the list price comes back. Everything that shows a value
 * (board, card, money panel, order sheet) goes through `orderValueOf`, so
 * there is one answer.
 */

/** Which price a tier / sock type / shell type reads. */
const JERSEY_PRICE_KEY: Record<JerseyTier, keyof SalePrices> = {
  lite: 'jerseyLite',
  premier: 'jerseyPremier',
  // Hybrid = Premier + stitched-on logos. The logos are priced by their own
  // line below (as on any sublimated build), so this is the jersey alone.
  hybrid: 'jerseyHybrid',
  reversible: 'jerseyReversible',
  elite: 'jerseyElite',
  pro: 'jerseyPro',
};
const SOCK_PRICE_KEY: Record<Exclude<SockType, null>, keyof SalePrices> = {
  sublimated: 'sockSublimated',
  reversible_sublimated: 'sockReversible',
  embroidered: 'sockEmbroidered',
};
const SHELL_PRICE_KEY: Record<Exclude<PantShellType, null>, keyof SalePrices> = {
  sublimated: 'shellSublimated',
  embroidered: 'shellEmbroidered',
};

/** One captain set is 1 C + 3 A, stitched — what `captainSet` is the price of. */
export const CAPTAIN_SET_C = 1;
export const CAPTAIN_SET_A = 3;

/** The price list's boxes on the Settings page, in the order they're shown. */
export const SALE_PRICE_GROUPS: Array<{ title: string; hint?: string; fields: Array<{ key: keyof SalePrices; label: string; unit?: string }> }> = [
  {
    title: 'Jerseys · each',
    fields: [
      { key: 'jerseyLite', label: 'Lite' },
      { key: 'jerseyPremier', label: 'Premier' },
      { key: 'jerseyHybrid', label: 'Hybrid (jersey only)' },
      { key: 'jerseyReversible', label: 'Reversible' },
      { key: 'jerseyElite', label: 'Elite' },
      { key: 'jerseyPro', label: 'Pro' },
    ],
    hint: 'Hybrid is the jersey on its own: its stitched-on logos are added by the "Stitched logos" price below.',
  },
  {
    title: 'Socks · a pair',
    fields: [
      { key: 'sockSublimated', label: 'Sublimated' },
      { key: 'sockReversible', label: 'Reversible' },
      { key: 'sockEmbroidered', label: 'Embroidered' },
      { key: 'sockMultiPanelExtra', label: 'Pro cut multi-panel, extra' },
    ],
  },
  {
    title: 'Pant shells · each',
    fields: [
      { key: 'shellSublimated', label: 'Sublimated' },
      { key: 'shellEmbroidered', label: 'Embroidered' },
    ],
  },
  {
    title: 'Add-ons',
    fields: [
      { key: 'stitchedLogos', label: 'Stitched logos on sublimated, per jersey' },
      { key: 'roundedShouldersElite', label: 'Rounded shoulders on Elite, per jersey' },
      { key: 'captainSet', label: "Captain patches, per set (1 C + 3 A)" },
    ],
  },
  {
    title: 'Bundle and small orders',
    fields: [
      { key: 'bundleSaving', label: 'Bundle saving, per player' },
      { key: 'bundleMinPlayers', label: 'Bundle starts at this many players', unit: 'players' },
      { key: 'smallOrderUnder', label: 'Small order: fewer jerseys than', unit: 'jerseys' },
      { key: 'smallOrderExtraPercent', label: 'Small order: each jersey costs this much more', unit: '%' },
    ],
    hint: 'The bundle is for players who get a jersey, socks and pant shells.',
  },
];

export interface PriceLine {
  label: string;
  qty: number;
  unit: number;
  amount: number;
}

export interface Pricing {
  lines: PriceLine[];
  /** Sum of the lines, CAD before tax. */
  total: number;
  /** What this can't know about, in plain words. */
  caveats: string[];
}

type Priceable = Pick<
  Order,
  | 'jerseyTier' | 'jerseyType' | 'sockType' | 'pantShellType' | 'sets' | 'orderMode'
  | 'stitchedSublimatedLogos' | 'shoulderCut' | 'hasCaptainPatches' | 'captainCQuantity' | 'captainAQuantity'
  | 'captainAwayCQuantity' | 'captainAwayAQuantity'
  | 'multiPanelSocks'
>;

/** List price for the order as it stands. null when there's no tier to price from. */
export function listPrice(order: Priceable, prices: SalePrices): Pricing | null {
  if (!order.jerseyTier) return null;
  const t = computeTotals(order, []);
  const lines: PriceLine[] = [];
  const caveats: string[] = [];
  const jerseys = t.totalJerseys;
  /*
   * People, not garments (2026-11-12): a home/away order dresses one squad
   * twice, so it's the larger set; any other order's sets are different
   * people, so they add up. Same rule as playersDressed.
   */
  const people = (f: (s: (typeof order.sets)[number]) => number) =>
    order.orderMode === 'home_away_set'
      ? order.sets.reduce((m, s) => Math.max(m, f(s) || 0), 0)
      : order.sets.reduce((n, s) => n + (f(s) || 0), 0);
  const players = people((s) => (s.playerJerseys || 0) + (s.goalieJerseys || 0));

  const small = jerseys > 0 && jerseys < prices.smallOrderUnder;
  if (small) caveats.push(`Under ${prices.smallOrderUnder} jerseys: +${prices.smallOrderExtraPercent}% each, and shipping isn't free.`);
  const unitOf = (tier: JerseyTier) => {
    const base = prices[JERSEY_PRICE_KEY[tier]];
    return small ? Math.round(base * (1 + prices.smallOrderExtraPercent / 100)) : base;
  };

  /*
   * One build, one line, as always. Sets built differently (home embroidered,
   * away sublimated) are priced set by set at each set's own tier.
   */
  const builds = setBuilds(order);
  const perSet = order.sets.map((s, i) => ({
    build: builds[i],
    jerseys: (s.playerJerseys || 0) + (s.goalieJerseys || 0) + (s.extraJerseys || 0),
  }));
  const differ = buildsDiffer(order) && perSet.reduce((n, p) => n + p.jerseys, 0) === jerseys;
  const groups = differ
    ? perSet.filter((p) => p.jerseys > 0)
    : [{ build: { label: '', jerseyType: order.jerseyType, jerseyTier: order.jerseyTier, addons: { stitchedSublimatedLogos: Boolean(order.stitchedSublimatedLogos) } }, jerseys }];

  for (const g of groups) {
    if (g.jerseys <= 0) continue;
    const tier = g.build.jerseyTier;
    if (!tier) {
      caveats.push(`${g.build.label || 'A set'} has no build tier yet, so its ${g.jerseys} jerseys aren't priced.`);
      continue;
    }
    const unit = unitOf(tier);
    const label = differ ? `${tierLabel(tier)} jerseys (${g.build.label})` : `${tierLabel(tier)} jerseys`;
    lines.push({ label, qty: g.jerseys, unit, amount: g.jerseys * unit });
  }

  // Each set's own stitched-on logos when the sets are built differently.
  const sublimatedJerseys = groups
    .filter((g) => g.build.jerseyType !== 'embroidered' && g.build.addons.stitchedSublimatedLogos)
    .reduce((n, g) => n + g.jerseys, 0);
  if (sublimatedJerseys > 0) {
    lines.push({ label: 'Stitched twill logos (sublimated body)', qty: sublimatedJerseys, unit: prices.stitchedLogos, amount: sublimatedJerseys * prices.stitchedLogos });
  }
  const eliteJerseys = groups.filter((g) => g.build.jerseyTier === 'elite').reduce((n, g) => n + g.jerseys, 0);
  if (eliteJerseys > 0 && order.shoulderCut === 'rounded') {
    lines.push({ label: 'Rounded shoulders on Elite', qty: eliteJerseys, unit: prices.roundedShouldersElite, amount: eliteJerseys * prices.roundedShouldersElite });
  }
  if (order.hasCaptainPatches) {
    // Home and away are separate designs, so each is counted in its own sets.
    const sets = captainCounts(order).reduce(
      (n, k) => n + Math.max(Math.ceil(k.c / CAPTAIN_SET_C), Math.ceil(k.a / CAPTAIN_SET_A)),
      0,
    );
    if (sets > 0) lines.push({ label: "C's and A's, stitched (1 C + 3 A per set)", qty: sets, unit: prices.captainSet, amount: sets * prices.captainSet });
  }

  /*
   * Socks and shells: one line at the order's type, or — when the sets are
   * different builds with socks (shells) on more than one — a line per type,
   * each set's pairs at its own type.
   */
  const socks = t.totalSockPairs;
  const sockGroups: Array<{ type: SockType | null; qty: number }> = perSetSockTypes(order)
    ? builds.filter((b) => b.socks > 0).map((b) => ({ type: b.sockType, qty: b.socks }))
    : [{ type: order.sockType, qty: socks }];
  const sockTypesUsed = new Set(sockGroups.map((g) => g.type));
  for (const type of sockTypesUsed) {
    const qty = sockGroups.filter((g) => g.type === type).reduce((n, g) => n + g.qty, 0);
    if (qty <= 0 || !type) continue;
    const unit = prices[SOCK_PRICE_KEY[type]] + (order.multiPanelSocks ? prices.sockMultiPanelExtra : 0);
    const base = order.multiPanelSocks ? 'Socks, pro cut multi-panel' : 'Socks';
    lines.push({ label: sockTypesUsed.size > 1 ? `${base} (${type})` : base, qty, unit, amount: qty * unit });
  }
  const shells = t.totalPantShells;
  const shellGroups: Array<{ type: PantShellType | null; qty: number }> = perSetShellTypes(order)
    ? builds.filter((b) => b.shells > 0).map((b) => ({ type: b.pantShellType, qty: b.shells }))
    : [{ type: order.pantShellType, qty: shells }];
  const shellTypesUsed = new Set(shellGroups.map((g) => g.type));
  for (const type of shellTypesUsed) {
    const qty = shellGroups.filter((g) => g.type === type).reduce((n, g) => n + g.qty, 0);
    if (qty <= 0 || !type) continue;
    const unit = prices[SHELL_PRICE_KEY[type]];
    lines.push({ label: shellTypesUsed.size > 1 ? `Pant shells (${type})` : 'Pant shells', qty, unit, amount: qty * unit });
  }

  // The bundle is per player who gets the whole kit: 16 jerseys, 16 socks and
  // 1 pant shell is one full kit, not sixteen (it used to give $560 off).
  const kitted = Math.min(players, people((s) => s.sockPairs || 0), people((s) => s.pantShells || 0));
  if (jerseys > 0 && socks > 0 && shells > 0 && kitted >= prices.bundleMinPlayers) {
    lines.push({ label: 'Team bundle (jerseys + socks + shells)', qty: kitted, unit: -prices.bundleSaving, amount: -kitted * prices.bundleSaving });
  }

  caveats.push('Before GST and card fees. Sponsorship upgrades, vectorizing, extra graphics and samples are not included.');

  return { lines, total: lines.reduce((n, l) => n + l.amount, 0), caveats };
}

/**
 * The one number everything shows. Override if Keenan set one, list price if
 * not, null if there's nothing to price from.
 */
export function orderValueOf(order: Priceable & Pick<Order, 'orderValue'>, prices: SalePrices): number | null {
  if (order.orderValue !== null && order.orderValue !== undefined) return order.orderValue;
  return listPrice(order, prices)?.total ?? null;
}

export function isOverridden(order: Pick<Order, 'orderValue'>): boolean {
  return order.orderValue !== null && order.orderValue !== undefined;
}

function tierLabel(t: JerseyTier): string {
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** $1,234 — whole dollars. */
export function formatCad(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  return (n < 0 ? '-$' : '$') + Math.round(Math.abs(n)).toLocaleString('en-CA');
}
