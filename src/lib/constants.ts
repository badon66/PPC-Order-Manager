import type { AssetRole, Captaincy, CaptainPatchStyle, CallOutcome, JerseyTier, JerseyType, LacesStyle, LastRedone, LeadPriority, LookingAt, NameStyle, Order, OrderMode, OrderStatus, PantShellType, ScriptKind, ShoulderCut, SockType, SupplierPriority } from './types';
import picklists from './sales/picklists.json';

/* ------------------------------------------------------------------ *
 * Status
 * ------------------------------------------------------------------ */

export const STATUS_META: Record<
  OrderStatus,
  { label: string; emoji: string; className: string; order: number }
> = {
  incomplete:          { label: 'Incomplete',          emoji: '⚠️', order: 0, className: 'border-red-500/60 text-red-300 bg-red-500/10' },
  draft:               { label: 'Draft',               emoji: '📝', order: 1, className: 'border-sky-500/60 text-sky-300 bg-sky-500/10' },
  design_talk:         { label: 'Design Talk',         emoji: '💬', order: 2, className: 'border-cyan-400/60 text-cyan-200 bg-cyan-500/10' },
  finalizing_details:  { label: 'Finalizing Details',  emoji: '📋', order: 3, className: 'border-teal-400/60 text-teal-200 bg-teal-500/10' },
  waiting_for_deposit: { label: 'Waiting for Initial Deposit', emoji: '💵', order: 4, className: 'border-lime-400/60 text-lime-200 bg-lime-500/10' },
  waiting_for_approval:{ label: 'Waiting for Approval', emoji: '✍️', order: 5, className: 'border-orange-400/60 text-orange-200 bg-orange-500/10' },
  waiting_for_production_deposit: { label: 'Pre-Production Deposit', emoji: '💳', order: 6, className: 'border-fuchsia-400/60 text-fuchsia-200 bg-fuchsia-500/10' },
  in_production:       { label: 'In Production',       emoji: '🟡', order: 7, className: 'border-ppc-gold/60 text-ppc-gold bg-ppc-gold/10' },
  waiting_for_final_approval: { label: 'Waiting for Final Approval', emoji: '📸', order: 8, className: 'border-violet-400/60 text-violet-200 bg-violet-500/10' },
  waiting_for_payment: { label: 'Final Payment Due',   emoji: '💰', order: 9, className: 'border-amber-500/60 text-amber-200 bg-amber-500/10' },
  shipped:             { label: 'Shipped',             emoji: '📦', order: 10, className: 'border-indigo-400/60 text-indigo-300 bg-indigo-500/10' },
  completed:           { label: 'Completed',           emoji: '🟢', order: 11, className: 'border-emerald-500/60 text-emerald-300 bg-emerald-500/10' },
};

export const STATUS_OPTIONS = (Object.keys(STATUS_META) as OrderStatus[]).sort(
  (a, b) => STATUS_META[a].order - STATUS_META[b].order,
);

/* ------------------------------------------------------------------ *
 * Work buckets
 *
 * Twelve statuses is the right amount of detail on one order and far too much to
 * think in when you're looking at all of them. Three buckets is how the work
 * actually divides:
 *
 *   unfinalized — not a job yet. A quote half typed in, an order started and
 *                 abandoned. Real, but nothing is owed to anyone.
 *   active      — a live job. Money or a deadline is attached and it is
 *                 Keenan's problem until it isn't.
 *   completed   — done. Kept for reference, not for managing.
 *
 * The order list shows ACTIVE by default for that reason. Defined here rather
 * than inline on a page so the list and the production queue can't develop
 * different opinions about what counts as live — which is exactly what
 * happened when `waiting_for_approval` was added and the queue's hardcoded set
 * wasn't updated, quietly hiding every order awaiting a signature.
 * ------------------------------------------------------------------ */

export const UNFINALIZED_STATUSES: OrderStatus[] = ['incomplete', 'draft'];

export const ACTIVE_STATUSES: OrderStatus[] = [
  'design_talk',
  'finalizing_details',
  'waiting_for_deposit',
  'waiting_for_approval',
  'waiting_for_production_deposit',
  'in_production',
  'waiting_for_final_approval',
  'waiting_for_payment',
  'shipped',
];

/** Everything that isn't finished — what the production queue schedules. */
export const OPEN_STATUSES: OrderStatus[] = [...UNFINALIZED_STATUSES, ...ACTIVE_STATUSES];

/**
 * Is the job still being finished?
 *
 * A finish date is a promise about when the jerseys will be done. Once the
 * box has shipped the promise has been kept or missed and either way it is
 * over — a shipped order three weeks past its estimate is not "late", it's
 * shipped. So lateness (red bars, the queue's Overdue list) applies only
 * before Shipped, and from Shipped on the card shows the day it went out.
 */
export function awaitingFinish(s: OrderStatus): boolean {
  return STATUS_META[s].order < STATUS_META.shipped.order;
}

export type StatusBucket = 'unfinalized' | 'active' | 'completed';

export function statusBucket(s: OrderStatus): StatusBucket {
  if (UNFINALIZED_STATUSES.includes(s)) return 'unfinalized';
  if (ACTIVE_STATUSES.includes(s)) return 'active';
  return 'completed';
}

/* ------------------------------------------------------------------ *
 * Order mode
 * ------------------------------------------------------------------ */

export const ORDER_MODE_META: Record<OrderMode, { label: string; blurb: string }> = {
  single_set:    { label: 'Single Set',    blurb: 'One uniform design for all games' },
  home_away_set: { label: 'Home/Away Set', blurb: 'Separate home and away uniforms (2 sets)' },
  multiple_sets: { label: 'Multiple Sets', blurb: 'Custom number of uniform sets' },
};

/* ------------------------------------------------------------------ *
 * Build types
 * ------------------------------------------------------------------ */

export const JERSEY_TYPE_LABELS: Record<JerseyType, string> = {
  sublimated: 'Sublimated',
  reversible_sublimated: 'Reversible Sublimated',
  embroidered: 'Embroidered',
};

export const SOCK_TYPE_LABELS: Record<SockType, string> = {
  sublimated: 'Sublimated',
  reversible_sublimated: 'Reversible Sublimated',
  embroidered: 'Embroidered',
};

export const PANT_SHELL_TYPE_LABELS: Record<PantShellType, string> = {
  sublimated: 'Sublimated',
  embroidered: 'Embroidered',
};

export const LACES_LABELS: Record<LacesStyle, string> = {
  none: 'None',
  hanging: 'Hanging Laces',
  straight: 'Straight Laces',
  x_laces: 'X Laces',
};

export const SHOULDER_CUT_LABELS: Record<ShoulderCut, string> = {
  rounded: 'Rounded',
  straight: 'Straight',
};

export const NAME_STYLE_LABELS: Record<NameStyle, string> = {
  free_standing_letters: 'Free Standing Letters',
  name_bars: 'Name Bars',
  none: 'No Letters',
};

/**
 * Which letter goes on a player's jersey.
 *
 * Written out in full everywhere it's read — a lone "C" in a roster column is
 * only obvious to someone who already knows what they're looking at, and the
 * people reading these lists are often a parent checking their kid's row.
 */
export function captaincyLabel(v: Captaincy | undefined | null): string {
  return v === 'C' ? 'Captain' : v === 'A' ? 'Alternate' : 'None';
}

export const CAPTAIN_PATCH_STYLE_META: Record<CaptainPatchStyle, { label: string; blurb: string }> = {
  standard_matching: {
    label: 'Standard Matching',
    blurb: "C's and A's will match the number color and design style",
  },
  custom_design: {
    label: 'Custom Design',
    blurb: 'Upload custom C and A designs (different from numbers)',
  },
};

/* ------------------------------------------------------------------ *
 * Add-on toggles — single source of truth, so the form and the read-only
 * view can never drift out of sync.
 * ------------------------------------------------------------------ */

/**
 * The add-ons offered in the Add-Ons section.
 *
 * `jerseyTypes` limits an option to certain builds. Two are mutually exclusive
 * by construction:
 *   Stitched-On Sublimated Logos — sublimated builds only
 *   Twill Border Numbers         — embroidered builds only
 *
 * Pant Logo and Pant Number are NOT here. They live in their own Pants section
 * that only appears when the order actually includes pant shells, because
 * offering them on a jersey-only order is just noise.
 *
 * Front Crest was dropped — it isn't an option Keenan sells as an add-on.
 */
/*
 * Two kinds of add-on live in this one list: how the jersey is BUILT (vents,
 * elbows, twill) and Powerplay's BRANDING on it (the back label, the
 * rubberized crest, the size tag). `group: 'branding'` marks the second kind
 * so the form, the sheets and the order page can show them apart — the tier
 * presets still own both, which is why they're one list.
 *
 * `hint` is the sentence that explains an option whose name doesn't.
 */
export const ADDON_TOGGLES = [
  { key: 'dimpledShoulders',        label: 'Dimpled Shoulders' },
  { key: 'rubberizedPpcCrest',      label: 'Rubberized PPC Crest', group: 'branding' as const },
  { key: 'printedSizingTag',        label: 'Printed Size Tag', group: 'branding' as const },
  { key: 'ppcBackBranding',         label: 'Back PPC Label', group: 'branding' as const },
  { key: 'underarmVents',           label: 'Underarm Vents' },
  { key: 'reinforcedElbows',        label: 'Reinforced Elbows' },
  { key: 'twillBorderNumbers',      label: 'Double Twill Outlines',
    jerseyTypes: ['embroidered'] as JerseyType[],
    hint: 'The outline on the numbers is cut from twill as well — twill on twill, then embroidered onto the jersey — rather than an embroidered outline, which can come out thin. Standard on the Pro build; optional on Elite.' },
  { key: 'stitchedSublimatedLogos', label: 'Stitched-On Sublimated Logos',
    jerseyTypes: ['sublimated', 'reversible_sublimated'] as JerseyType[] },
  { key: 'stopSignPatch',           label: 'Stop Sign Patch' },
  { key: 'armNumbers',              label: 'Arm Numbers' },
] as const;

export type AddonToggle = (typeof ADDON_TOGGLES)[number];

export function addonHint(a: AddonToggle): string | undefined {
  return (a as { hint?: string }).hint;
}

function isBranding(a: AddonToggle): boolean {
  return (a as { group?: string }).group === 'branding';
}

/**
 * Add-ons that apply to the chosen jersey type(s) — build and branding both.
 * Several types when the sets are built differently: an option for any of
 * them is offered (twill outlines for the embroidered home set, stitched-on
 * logos for the sublimated away set).
 */
export function addonsForJerseyType(jerseyType: JerseyType | null | Array<JerseyType | null>) {
  const types = (Array.isArray(jerseyType) ? jerseyType : [jerseyType]).filter((t): t is JerseyType => Boolean(t));
  return ADDON_TOGGLES.filter((a) => {
    const limit = (a as { jerseyTypes?: JerseyType[] }).jerseyTypes;
    if (!limit) return true;
    return types.some((t) => limit.includes(t));
  });
}

/** The build add-ons for the chosen jersey type(s): everything above except the branding. */
export function buildAddonsForJerseyType(jerseyType: JerseyType | null | Array<JerseyType | null>) {
  return addonsForJerseyType(jerseyType).filter((a) => !isBranding(a));
}

/** Powerplay's branding on the jersey. Not tied to a jersey type. */
export const BRANDING_ADDONS = ADDON_TOGGLES.filter(isBranding);

/** Pant options — shown only when the order includes pant shells. */
export const PANT_TOGGLES = [
  { key: 'pantLogo',   label: 'Pant Logo' },
  { key: 'pantNumber', label: 'Pant Number' },
] as const;

/** Photographs of each lace style, shown on the picker. */
export const LACES_IMAGES: Record<LacesStyle, string> = {
  none: '/laces/none.png',
  hanging: '/laces/hanging.png',
  straight: '/laces/straight.png',
  x_laces: '/laces/x_laces.png',
};

/* ------------------------------------------------------------------ *
 * Build tier presets
 *
 * Picking a tier ticks that tier's features and unticks the other
 * tier-controlled ones, so the result is always a known build. Add-ons that
 * aren't part of any tier (front crest, arm numbers, stop sign patch, pant
 * logo/number) are order-by-order choices and are never touched by a preset.
 *
 * Which tiers are offered follows the jersey type — sublimated gets the
 * sublimated ladder, embroidered gets the embroidered one.
 * ------------------------------------------------------------------ */

export type AddonKey =
  | (typeof ADDON_TOGGLES)[number]['key']
  | (typeof PANT_TOGGLES)[number]['key'];

/**
 * The jersey-construction add-ons — what a set built differently can have
 * its own of. Not the Powerplay branding (order-wide), not the pants.
 */
export const BUILD_ADDON_KEYS = ADDON_TOGGLES.filter((a) => !isBranding(a)).map((a) => a.key) as AddonKey[];

/** Just the build add-ons out of a tier preset's toggle changes. */
export function buildPartOf(patch: Partial<Record<AddonKey, boolean>>): Record<string, boolean> {
  return Object.fromEntries(BUILD_ADDON_KEYS.filter((k) => k in patch).map((k) => [k, Boolean(patch[k])]));
}

export interface TierDef {
  id: JerseyTier;
  label: string;
  blurb: string;
  /** Jersey types this tier can be used with. */
  jerseyTypes: JerseyType[];
  addons: AddonKey[];
  /**
   * Add-ons this tier turns ON that the other tiers leave alone. Hybrid's
   * stitched-on logos: an add-on on any other sublimated build, so picking
   * Lite or Premier must not untick one somebody added.
   */
  alsoOn?: AddonKey[];
}

const LITE_BASE: AddonKey[] = [
  'dimpledShoulders',
  'rubberizedPpcCrest',
  'printedSizingTag',
  'ppcBackBranding',
];

export const TIER_DEFS: TierDef[] = [
  {
    id: 'lite',
    label: 'Lite',
    blurb: 'Entry sublimated build.',
    jerseyTypes: ['sublimated'],
    addons: [...LITE_BASE],
  },
  {
    id: 'premier',
    label: 'Premier',
    // Stitched-on logos are NOT part of Premier: an add-on at $20 a jersey on
    // any sublimated build (Keenan, 2026-10-15). Ticking Premier used to tick
    // them too, which put $20 a jersey on every Premier order.
    blurb: 'Lite plus vents and reinforced elbows. Stitched-on logos are an add-on.',
    jerseyTypes: ['sublimated'],
    addons: [...LITE_BASE, 'underarmVents', 'reinforcedElbows'],
  },
  {
    id: 'hybrid',
    label: 'Hybrid',
    // Everything Premier has, plus the stitched-on logos (Keenan, 2026-10-20).
    blurb: 'Premier with stitched-on logos.',
    jerseyTypes: ['sublimated'],
    addons: [...LITE_BASE, 'underarmVents', 'reinforcedElbows'],
    alsoOn: ['stitchedSublimatedLogos'],
  },
  {
    id: 'elite',
    label: 'Elite',
    blurb: 'The embroidered equivalent of Lite.',
    jerseyTypes: ['embroidered'],
    addons: [...LITE_BASE],
  },
  {
    id: 'pro',
    label: 'Pro',
    blurb: 'Elite plus vents, reinforced elbows and double twill outlines on the numbers.',
    jerseyTypes: ['embroidered'],
    addons: [...LITE_BASE, 'underarmVents', 'reinforcedElbows', 'twillBorderNumbers'],
  },
  {
    id: 'reversible',
    label: 'Reversible',
    blurb: 'Reversible sublimated build. Back PPC label is the stitched-on version; no printed size tag.',
    jerseyTypes: ['reversible_sublimated'],
    addons: ['dimpledShoulders', 'rubberizedPpcCrest', 'ppcBackBranding', 'reinforcedElbows'],
  },
];

/** Every add-on a preset controls. Anything outside this set is left alone. */
export const TIER_CONTROLLED_ADDONS: AddonKey[] = [
  ...new Set(TIER_DEFS.flatMap((t) => t.addons)),
];

export function tiersForJerseyType(jerseyType: JerseyType | null): TierDef[] {
  if (!jerseyType) return [];
  return TIER_DEFS.filter((t) => t.jerseyTypes.includes(jerseyType));
}

export function tierById(id: JerseyTier | null): TierDef | undefined {
  return id ? TIER_DEFS.find((t) => t.id === id) : undefined;
}

/**
 * The tier-controlled add-ons that decide WHICH tier a build is: everything
 * but Powerplay's own branding. A tier still ticks the crest, size tag and
 * back label as its standard, but taking one off (or adding one) is a
 * branding change, not a different build — it never makes a Premier
 * "modified" (Keenan, 2026-10-20).
 */
export const TIER_DEFINING_ADDONS: AddonKey[] = TIER_CONTROLLED_ADDONS.filter(
  (key) => !BRANDING_ADDONS.some((b) => b.key === key),
);

/** Does the order's current toggles match this tier? Branding doesn't count. */
export function matchesTier(order: Pick<Order, AddonKey>, tier: TierDef): boolean {
  return (
    TIER_DEFINING_ADDONS.every((key) => Boolean(order[key]) === tier.addons.includes(key)) &&
    (tier.alsoOn ?? []).every((key) => Boolean(order[key]))
  );
}

/** The toggle changes a tier implies. Non-tier add-ons are absent from this. */
export function tierPatch(tier: TierDef): Record<AddonKey, boolean> {
  return {
    ...Object.fromEntries(TIER_CONTROLLED_ADDONS.map((key) => [key, tier.addons.includes(key)])),
    ...Object.fromEntries((tier.alsoOn ?? []).map((key) => [key, true])),
  } as Record<AddonKey, boolean>;
}

/* ------------------------------------------------------------------ *
 * Sizes
 *
 * BUG THIS FIXES: all three size fields were free text in the old app, on both
 * the admin roster and the client-facing form. Live data already contained
 * "Goalie XL" and "Sock Only" sitting in the jersey-size column, and that goes
 * straight to the manufacturer.
 *
 * Editable in one place. Goalie cut is a separate flag on the roster row, not a
 * size string, and sock-only is its own flag too.
 * ------------------------------------------------------------------ */

/*
 * The real size ranges, as ordered from the manufacturer.
 *
 * Jersey sizes split by position, because a goalie cut is a different garment
 * and not a bigger version of the same one. The row's `isGoalie` flag picks
 * the list — see jerseySizesFor(). Before this, both shared one generic
 * S/M/L/XL list, which is how "Goalie XL" ended up typed into the size column
 * of live orders as free text.
 *
 * Order matters: these render in dropdowns in exactly this sequence, smallest
 * first, so don't sort them alphabetically.
 */

export const PLAYER_JERSEY_SIZES: readonly string[] = [
  'Youth S/M',
  'Youth L/XL',
  'Senior Small',
  'Senior Medium',
  'Senior Large',
  'Senior XL',
  'Senior XXL',
  'Senior XXXL',
];

export const GOALIE_JERSEY_SIZES: readonly string[] = [
  'Junior Goalie',
  'Goalie S/M',
  'Goalie L',
  'Goalie XL',
  'Goalie 2XL',
  'Goalie 3XL',
];

/**
 * A size as people read it: no "Senior" in front (Keenan, 2026-10-23 and
 * 2026-11-09) — a plain size is a senior size, and only youth says so.
 * "Senior XL" → "XL", "Senior Goalie" → "Goalie"; "Youth S/M" stays.
 * DISPLAY ONLY: the stored value keeps "Senior XL" — the CSV, the import and
 * the size tables all read it — so use this wherever a size is shown, never
 * when one is saved.
 */
export function sizeLabel(v: string | null | undefined): string {
  const t = (v ?? '').replace(/^\s*Senior\s+(?=\S)/i, '').trim();
  // An old sock size was the bare age group. There's no letter to fall back on, so it reads "Adult" — never "Senior".
  return /^senior$/i.test(t) ? 'Adult' : t;
}

/**
 * The other way round: a size as someone reads or types it ("Large", "xl")
 * back to the one we store ("Senior Large"). Our own CSV comes back without
 * the "Senior" — this is what lets it round-trip. Anything that isn't one of
 * `sizes` either way is returned as typed.
 */
export function storedSize(v: string | null | undefined, sizes: readonly string[]): string {
  const typed = (v ?? '').trim();
  if (!typed || sizes.includes(typed)) return typed;
  const want = typed.toLowerCase();
  return sizes.find((s) => s.toLowerCase() === want) ?? sizes.find((s) => sizeLabel(s).toLowerCase() === want) ?? typed;
}

/** Which jersey sizes a given roster row can choose from. */
export function jerseySizesFor(isGoalie: boolean): readonly string[] {
  return isGoalie ? GOALIE_JERSEY_SIZES : PLAYER_JERSEY_SIZES;
}

/**
 * Both lists together.
 *
 * Only for code that has to recognise any valid size without knowing whose row
 * it is — CSV import, validation. Never use it to populate a dropdown; that
 * would offer a goalie cut to a forward.
 */
export const JERSEY_SIZES: readonly string[] = [...PLAYER_JERSEY_SIZES, ...GOALIE_JERSEY_SIZES];

export const SOCK_SIZES: readonly string[] = ['Small', 'Medium', 'Large', 'XL', 'XXL', 'XXXL'];

export const PANT_SHELL_SIZES: readonly string[] = [
  'Senior Small',
  'Senior Medium',
  'Senior Large',
  'Senior XL',
  'Senior XXL',
  'Senior Goalie',
];

/**
 * Where "check the sizing chart" sends a customer.
 *
 * The real page on the Shopify store. An earlier version of this line was a
 * guessed path that 404'd — if this ever needs changing, open it in a browser
 * first and paste what the address bar says.
 */
/**
 * The terms a customer agrees to when they sign off a proof.
 *
 * The "Policy and Information Page" — returns, terms of service and shipping
 * in one place. Verified live, and it's the page Keenan actually points
 * customers at; /policies/terms-of-service also exists but is the Shopify
 * default holding only part of it.
 */
export const TERMS_URL = 'https://www.powerplaycustoms.ca/pages/policy-page';

/**
 * The sentence the customer is agreeing to, stored verbatim on every approval.
 *
 * Written to match the actual policy rather than to sound reassuring: sign-off
 * locks the order, and once it is in production nothing can be changed at all.
 * Between those two points a change may be possible and is not promised —
 * saying "we'll try" would be a commitment nobody made.
 *
 * NOT LEGAL ADVICE. This is plain-language wording that matches what Keenan
 * told me the policy is; a lawyer should look at it before it carries weight.
 * If it changes, old approvals keep the sentence they were signed against —
 * see ApprovalRecord.statement.
 */
export const APPROVAL_STATEMENT =
  'I have checked this order and confirm the design, names, numbers, sizes and ' +
  'shipping details are correct. I understand that approving it finalises the ' +
  'order: any change after this point may not be possible, is not guaranteed, ' +
  'and once the order goes into production nothing can be changed at all.';

/**
 * The roster's own box at sign-off, ticked separately from the statement
 * above. The roster is where a wrong jersey comes from — a misspelt name, a
 * swapped number, a size for last season — so it gets its own deliberate yes.
 * Copied onto the record (ApprovalRecord.roster) like the statement is.
 */
export const ROSTER_VERIFICATION_STATEMENT =
  'I have checked the roster — every player, name, number and size — and it is what should be made.';

export const SIZING_CHART_URL = 'https://www.powerplaycustoms.ca/pages/hockey-size-chart';

/** Explicit escape hatch, so odd cases are visible rather than hidden in free text. */
export const SIZE_OTHER = 'Other';

/* ------------------------------------------------------------------ *
 * Production lead times
 *
 * Working days from the moment jerseys go into production, not from the order
 * being placed — design and sign-off sit in between and take however long the
 * team takes to reply.
 *
 * Ranges, because that's the honest shape of it. The estimated finish date
 * auto-fills with the LATE end: a customer told the early date and given the
 * late one is disappointed, while the reverse is a nice surprise. The full
 * range is shown next to the field so the early date isn't lost.
 * ------------------------------------------------------------------ */

export const LEAD_TIME_DAYS: Record<JerseyType, { min: number; max: number }> = {
  sublimated: { min: 12, max: 18 },
  reversible_sublimated: { min: 17, max: 23 },
  embroidered: { min: 22, max: 28 },
};

/* ------------------------------------------------------------------ *
 * Artwork slot limits
 * ------------------------------------------------------------------ */

/**
 * The roles that are a logo going somewhere specific on the jersey.
 *
 * These get the two-file treatment: a placement close-up plus the print-ready
 * artwork. Design and collar references are reference images — you look at
 * them, nobody prints them — so they stay a single file.
 */
export const LOGO_ROLES: readonly AssetRole[] = [
  'main_crest',
  'shoulder_logo_both',
  'shoulder_logo_left',
  'shoulder_logo_right',
  'additional_logo',
  'captain_c',
  'captain_a',
  'captain_extra',
  'pant_logo',
];

export function isLogoRole(role: AssetRole): boolean {
  return LOGO_ROLES.includes(role);
}

/* ------------------------------------------------------------------ *
 * Artwork file types
 * ------------------------------------------------------------------ */

/** Where a team is pointed when their logo isn't in a usable format. */
export const CONTACT_EMAIL = 'info@powerplaycustoms.ca';

/**
 * Vector formats a logo can arrive as, in the order worth listing them.
 *
 * Vector is the requirement, not resolution. "The higher the resolution, the
 * better it prints" invited exactly the wrong thing — people sent a big JPG
 * believing they'd solved it. Resolution isn't the axis that matters: a vector
 * file has no resolution, it redraws itself at any size.
 */
export const VECTOR_FORMATS = ['.AI', '.EPS', '.SVG', '.PDF'] as const;

/**
 * What the file picker offers for artwork.
 *
 * Deliberately wide. The picker hiding a file the team actually has is the
 * worst outcome here — they conclude it can't be sent and email a screenshot
 * instead. Every real vector format is listed, and the server's allow-list in
 * `lib/storage.ts` is what actually decides. Note .ai and .eps commonly arrive
 * with an empty or octet-stream MIME type, so extension matters more than type.
 */
export const ARTWORK_ACCEPT =
  'image/*,.svg,.pdf,.ai,.eps,.ps,.cdr,.sketch,.afdesign,.afphoto,.psd,.indd';

/** Artwork, plus the font files only Keenan's own form needs to take. */
export const ARTWORK_ACCEPT_WITH_FONTS = `${ARTWORK_ACCEPT},.ttf,.otf,.woff,.woff2`;

export const MAX_FILES_PER_REFERENCE_GROUP = 4;

/**
 * The design reference is one file, not four.
 *
 * It's the image the manufacturer actually builds from and the one everyone
 * points at in a conversation. Four slots invited four half-versions with no
 * indication which was current — the collar and crest groups are genuinely
 * multi-file, this one isn't.
 *
 * Existing orders imported from Base44 sometimes carry several. Those still
 * display; the limit only stops more being added.
 */
export const MAX_DESIGN_REFERENCE_FILES = 1;
export const MAX_FILES_PER_ADDITIONAL_LOGO = 2;

/* ------------------------------------------------------------------ *
 * CSV — must stay compatible with the old export, it's what goes to production.
 * ------------------------------------------------------------------ */

export const CSV_COLUMNS = [
  'Player Name',
  'Number',
  'Goalie',
  'Letter',
  'Jersey Size',
  'Sock Size',
  'Pant Size',
  'Jerseys',
  'Socks',
  'Home Jersey',
  'Away Jersey',
  'Home Socks',
  'Away Socks',
  'Notes',
] as const;

/* ------------------------------------------------------------------ */

export const BUSINESS_TIMEZONE = 'America/Edmonton';
export const DUE_SOON_WINDOW_DAYS = 7;

/* ------------------------------------------------------------------ *
 * Sales — call outcomes. Same shape as STATUS_META: one record, derived
 * lists, never a hand-written subset at a call site.
 * ------------------------------------------------------------------ */

export type OutcomeGroup = 'missed' | 'talked';

export const CALL_OUTCOME_META: Record<
  CallOutcome,
  { label: string; emoji: string; group: OutcomeGroup; className: string; order: number }
> = {
  no_answer:      { label: 'No Answer',            emoji: '📵', group: 'missed', order: 0,  className: 'border-line text-muted bg-surface-2' },
  voicemail:      { label: 'Left Voicemail',       emoji: '📼', group: 'missed', order: 1,  className: 'border-sky-500/60 text-sky-300 bg-sky-500/10' },
  bad_number:     { label: 'Bad Number',           emoji: '❌', group: 'missed', order: 2,  className: 'border-red-500/60 text-red-300 bg-red-500/10' },
  referred:       { label: 'Gatekeeper / Referred', emoji: '↪️', group: 'missed', order: 3,  className: 'border-violet-500/60 text-violet-300 bg-violet-500/10' },
  callback:       { label: 'Callback Requested',   emoji: '🔁', group: 'talked', order: 4,  className: 'border-amber-500/60 text-amber-300 bg-amber-500/10' },
  send_info:      { label: 'Send Info',            emoji: '📨', group: 'talked', order: 5,  className: 'border-sky-500/60 text-sky-300 bg-sky-500/10' },
  interested:     { label: 'Interested',           emoji: '🔥', group: 'talked', order: 6,  className: 'border-ppc-gold text-ppc-gold bg-ppc-gold/10' },
  meeting_booked: { label: 'Meeting Booked',       emoji: '📅', group: 'talked', order: 7,  className: 'border-emerald-500/60 text-emerald-300 bg-emerald-500/10' },
  not_now:        { label: 'Not Now',              emoji: '⏳', group: 'talked', order: 8,  className: 'border-amber-500/60 text-amber-300 bg-amber-500/10' },
  not_interested: { label: 'Not Interested',       emoji: '🚫', group: 'talked', order: 9,  className: 'border-line text-muted bg-surface-2' },
  do_not_call:    { label: 'Do Not Call',          emoji: '⛔', group: 'talked', order: 10, className: 'border-red-500/60 text-red-300 bg-red-500/10' },
};

export const CALL_OUTCOME_OPTIONS = (Object.keys(CALL_OUTCOME_META) as CallOutcome[]).sort(
  (a, b) => CALL_OUTCOME_META[a].order - CALL_OUTCOME_META[b].order,
);
export const MISSED_OUTCOMES = CALL_OUTCOME_OPTIONS.filter((o) => CALL_OUTCOME_META[o].group === 'missed');
export const TALKED_OUTCOMES = CALL_OUTCOME_OPTIONS.filter((o) => CALL_OUTCOME_META[o].group === 'talked');

/** Keyboard keys for the eleven outcomes, in CALL_OUTCOME_OPTIONS order. */
export const OUTCOME_HOTKEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '-'] as const;

/* Discovery answers, as shown on screen and in the CSV. */
export const LAST_REDONE_LABELS: Record<Exclude<LastRedone, ''>, string> = {
  under_1: 'Under 1 yr', '1_2': '1–2 yrs', '2_3': '2–3 yrs', '3_5': '3–5 yrs', '5_plus': '5+ yrs', never: "Never / don't know",
};
export const LOOKING_AT_LABELS: Record<Exclude<LookingAt, ''>, string> = {
  jersey_only: 'Jersey only', jerseys_socks: 'Jerseys + socks', full_set: 'Full set', replacement: 'Replacement jerseys',
};
export const SUPPLIER_PRIORITY_LABELS: Record<SupplierPriority, string> = {
  turnaround: 'Turnaround', durability: 'Durability', design_help: 'Design help', low_minimums: 'Low minimums', price: 'Price',
};

export const NOT_INTERESTED_REASONS: readonly string[] = picklists.notInterestedReason;

/** Queue sort: A first, blank last. */
export const PRIORITY_RANK: Record<LeadPriority, number> = { A: 0, B: 1, C: 2, '': 3 };

export const SALES_PICKLISTS = picklists;

/** The Script tab's Kind column ↔ ScriptKind. The importer reads these labels case-insensitively; the template writes them. */
export const SCRIPT_KIND_LABELS: Record<ScriptKind, string> = {
  read: 'Read',
  reminder: 'Reminder',
  question: 'Question',
  objection: 'Objection',
  jersey_manager: 'Jersey manager',
};
