import type { CaptainPlacement, Order, RosterEntry, SubmittedCaptainPatches } from './types';

/**
 * Captain patches: where they go, how many, and who wears them.
 *
 * Keenan, 2026-12-16. A new order starts with patches ON at the standard
 * 1 C and 3 A's. Two things are then asked — on his order form and on the
 * team's form — and either side can answer:
 *   PLACEMENT  'attached' = sewn on the jerseys of the players who wear them;
 *              'loose'    = sent loose in the box;
 *              null       = not answered yet.
 *   HOW MANY   C's and A's (per set on a home/away order: the away set's
 *              patches are their own design — see captainCounts).
 * WHO, when attached: the roster's own Captain / Alternate marks
 * (`RosterEntry.captaincy`) — picked from the roster on either form, so the
 * factory reads it on the roster row. Until there is a roster the names can
 * be typed (`captainWearerC` / `captainWearerA`).
 *
 * Pure: the forms, the sheets and the acceptance of a team's answer all read
 * these.
 */

export const STANDARD_CAPTAIN_C = 1;
export const STANDARD_CAPTAIN_A = 3;
export const MAX_CAPTAIN_PATCHES = 20;
export const CAPTAIN_NOTE_MAX = 500;

export const CAPTAIN_PLACEMENT_META: Record<CaptainPlacement, { label: string; blurb: string }> = {
  attached: { label: 'Attached to the jerseys', blurb: 'Sewn on the jerseys of the players who wear them.' },
  loose: { label: 'Loose in the box', blurb: 'Sent with the order, not sewn on. The team puts them on.' },
};

export const isCaptainPlacement = (v: unknown): v is CaptainPlacement => v === 'attached' || v === 'loose';

const count = (v: unknown): number => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.max(0, Math.min(MAX_CAPTAIN_PATCHES, n)) : 0;
};

/** What a team's form sent, made safe — or undefined when they answered nothing. */
export function cleanCaptainAnswer(raw: unknown): SubmittedCaptainPatches | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  if (!isCaptainPlacement(r.placement)) return undefined;
  return {
    placement: r.placement,
    c: count(r.c),
    a: count(r.a),
    notes: (typeof r.notes === 'string' ? r.notes : '').replace(/\s+/g, ' ').trim().slice(0, CAPTAIN_NOTE_MAX),
  };
}

/** What accepting a team's answer puts on the order. Their count is per set, so home and away both take it. */
export function captainPatchOf(
  order: Pick<Order, 'captainPatchNotes'>,
  answer: SubmittedCaptainPatches,
  now: string,
): Partial<Order> {
  const line = answer.notes ? `From the team: ${answer.notes}` : '';
  const notes = order.captainPatchNotes ?? '';
  return {
    hasCaptainPatches: true,
    captainPatchPlacement: answer.placement,
    captainCQuantity: answer.c,
    captainAQuantity: answer.a,
    captainAwayCQuantity: answer.c,
    captainAwayAQuantity: answer.a,
    captainPatchAnsweredAt: now,
    // Added once: sending the same note again doesn't repeat it.
    ...(line && !notes.includes(line) ? { captainPatchNotes: [notes, line].filter(Boolean).join('\n') } : {}),
  };
}

type Row = Pick<RosterEntry, 'id' | 'playerNameAsPrinted' | 'number' | 'captaincy' | 'sockOnly'>;

/** "#9 SMITH" — one roster row as a choice. */
export function wearerLabel(r: Pick<RosterEntry, 'playerNameAsPrinted' | 'number'>): string {
  return [r.number ? `#${r.number}` : '', r.playerNameAsPrinted].filter(Boolean).join(' ') || '(no name or number yet)';
}

/** Who wears what, off the roster: row ids, in roster order. */
export function wearersOf(roster: ReadonlyArray<Row>): { c: string[]; a: string[] } {
  return {
    c: roster.filter((r) => !r.sockOnly && r.captaincy === 'C').map((r) => r.id),
    a: roster.filter((r) => !r.sockOnly && r.captaincy === 'A').map((r) => r.id),
  };
}

/**
 * Put `rowId` in slot `index` of a letter's wearers ('' empties the slot).
 * Whoever held that slot loses the letter; the player picked takes it —
 * moving off any other letter they had. Returns id → new captaincy for the
 * rows that change, and nothing else.
 */
export function assignWearer(
  roster: ReadonlyArray<Row>,
  letter: 'C' | 'A',
  index: number,
  rowId: string,
): Map<string, '' | 'C' | 'A'> {
  const out = new Map<string, '' | 'C' | 'A'>();
  const current = wearersOf(roster)[letter === 'C' ? 'c' : 'a'];
  const was = current[index];
  if (was === rowId) return out;
  if (was) out.set(was, '');
  if (rowId && roster.some((r) => r.id === rowId && !r.sockOnly)) out.set(rowId, letter);
  return out;
}

/** The words for a sheet: "Attached to the jerseys — C: #9 SMITH · A: #4 ORR, #7 ESPOSITO". */
export function wearersLine(
  order: Pick<Order, 'captainPatchPlacement' | 'captainWearerC' | 'captainWearerA'>,
  roster: ReadonlyArray<Row>,
): string {
  if (order.captainPatchPlacement !== 'attached') return '';
  const w = wearersOf(roster);
  const byId = new Map(roster.map((r) => [r.id, r]));
  const names = (ids: string[], typed: string) => (ids.length ? ids.map((id) => wearerLabel(byId.get(id)!)).join(', ') : (typed ?? '').trim());
  const c = names(w.c, order.captainWearerC);
  const a = names(w.a, order.captainWearerA);
  return [c ? `C: ${c}` : '', a ? `A: ${a}` : ''].filter(Boolean).join(' · ');
}
