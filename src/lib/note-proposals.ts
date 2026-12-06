import {
  CAPTAIN_PATCH_STYLES, COMMENT_SECTIONS, JERSEY_TYPES, LACES_STYLES, NAME_STYLES, PANT_SHELL_TYPES, SHOULDER_CUTS, SOCK_TYPES,
  type CommentSection, type Order, type RosterEntry,
} from './types';
import { JERSEY_SIZES, PANT_SHELL_SIZES, SOCK_SIZES, sizeLabel } from './constants';

/**
 * What to DO about a note pinned on a sheet (Keenan, 2026-12-02).
 *
 * A note from the team or the factory gets a PROPOSAL — written by the AI
 * (lib/note-ai.ts), or by Keenan himself — with up to two parts:
 *   instruction  the note rewritten as one clear line for the sheets, and the
 *                section it belongs in. Approved, it shows on the customer's
 *                sheet and the factory's, at the top of that section.
 *   changes      direct fixes to the order: a roster row's name / number /
 *                size, or one of the order's own fields.
 * NOTHING IS APPLIED UNTIL KEENAN APPROVES, and the proposal is checked HERE,
 * by code, both when it's stored and again at approval — the AI's word is
 * never taken for what a field is, what it may hold, or which row it means.
 *
 * What a proposal may touch is the ALLOWLIST below. Money, status, dates,
 * tokens, quantities and the sign-off are not on it and can't be proposed
 * into: a note asking for those becomes a written instruction for Keenan.
 */

type FieldDef =
  | { label: string; type: 'text'; max: number }
  | { label: string; type: 'flag' }
  | { label: string; type: 'count' }
  | { label: string; type: 'choice'; choices: readonly string[] };

const text = (label: string, max = 300): FieldDef => ({ label, type: 'text', max });
const flag = (label: string): FieldDef => ({ label, type: 'flag' });

/** Order fields a note may propose a change to. */
export const PROPOSABLE_FIELDS: Partial<Record<keyof Order, FieldDef>> = {
  teamName: text('Team name', 120),
  contactFirstName: text('Contact first name', 80),
  contactLastName: text('Contact last name', 80),
  contactEmail: text('Contact email', 160),
  contactPhone: text('Contact phone', 40),
  shippingStreet: text('Street address', 160),
  shippingSecondary: text('Unit / suite', 80),
  shippingCity: text('City', 80),
  shippingProvince: text('Province / state', 60),
  shippingPostal: text('Postal code', 20),
  deliveryConcern: text('Delivery notes', 600),
  numberDetails: text('Number details', 1000),
  jerseyType: { label: 'Jersey type', type: 'choice', choices: JERSEY_TYPES },
  sockType: { label: 'Sock type', type: 'choice', choices: SOCK_TYPES },
  pantShellType: { label: 'Pant shell type', type: 'choice', choices: PANT_SHELL_TYPES },
  lacesStyle: { label: 'Laces', type: 'choice', choices: LACES_STYLES },
  shoulderCut: { label: 'Shoulder cut', type: 'choice', choices: SHOULDER_CUTS },
  nameStyle: { label: 'Name style', type: 'choice', choices: NAME_STYLES },
  captainPatchStyle: { label: 'Captain patch style', type: 'choice', choices: CAPTAIN_PATCH_STYLES },
  dimpledShoulders: flag('Dimpled shoulders'),
  reinforcedElbows: flag('Reinforced elbows'),
  underarmVents: flag('Underarm vents'),
  frontCrest: flag('Front crest'),
  armNumbers: flag('Arm numbers'),
  twillBorderNumbers: flag('Double twill outlines'),
  stitchedSublimatedLogos: flag('Stitched-on logos'),
  stitchedShoulderTrim: flag('Stitch-on shoulder trim'),
  multiPanelSocks: flag('Pro cut multi-panel socks'),
  stopSignPatch: flag('Stop sign patch'),
  printedSizingTag: flag('Printed size tag'),
  ppcBackBranding: flag('Powerplay back branding'),
  rubberizedPpcCrest: flag('Rubberized Powerplay crest'),
  pantLogo: flag('Pant logo'),
  pantNumber: flag('Pant number'),
  goaliePantReversedLogos: flag('Goalie pant reversed logos'),
  hasCaptainPatches: flag('Captain patches'),
  hasShoulderLogos: flag('Shoulder logos'),
  shoulderLogosSame: flag('Same logo on both shoulders'),
  captainCQuantity: { label: "Captain C's", type: 'count' },
  captainAQuantity: { label: "Alternate A's", type: 'count' },
  captainAwayCQuantity: { label: "Away captain C's", type: 'count' },
  captainAwayAQuantity: { label: "Away alternate A's", type: 'count' },
};

type RosterField = 'playerNameAsPrinted' | 'number' | 'jerseySize' | 'sockSize' | 'pantShellSize' | 'notes';

/** Roster-row fields a note may propose a change to. Sizes must be ones on our lists. */
export const ROSTER_FIELDS: Record<RosterField, { label: string; max: number; choices?: readonly string[] }> = {
  playerNameAsPrinted: { label: 'Name', max: 40 },
  number: { label: 'Number', max: 3 },
  jerseySize: { label: 'Jersey size', max: 40, choices: JERSEY_SIZES },
  sockSize: { label: 'Sock size', max: 40, choices: SOCK_SIZES },
  pantShellSize: { label: 'Pant shell size', max: 40, choices: PANT_SHELL_SIZES },
  notes: { label: 'Row note', max: 300 },
};

export type ProposedChange =
  | { kind: 'roster'; rowId: string; field: RosterField; to: string }
  | { kind: 'field'; field: keyof Order; to: string };

export interface NoteProposal {
  /** One sentence: what the note is asking for, as the proposer read it. */
  summary: string;
  /** The line for the sheets, and where it goes. null = nothing to write down (a pure fix). */
  instruction: { section: CommentSection; text: string } | null;
  changes: ProposedChange[];
  /** Something the proposer couldn't settle from the note. '' when nothing. */
  question: string;
  by: 'ai' | 'keenan';
}

export const INSTRUCTION_MAX = 600;
export const MAX_CHANGES = 12;

const clip = (v: unknown, max: number) => (typeof v === 'string' ? v : '').replace(/[ \t]+/g, ' ').trim().slice(0, max);
const own = (o: object, k: unknown): k is string => typeof k === 'string' && Object.prototype.hasOwnProperty.call(o, k);
const isSection = (v: unknown): v is CommentSection => own(COMMENT_SECTIONS, v);

/** A size as someone might write it ("XL", "senior xl", "Sr Large") → the one on our list, or null. */
function onList(value: string, choices: readonly string[]): string | null {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const want = norm(value);
  if (!want) return '';
  return choices.find((c) => norm(c) === want) ?? choices.find((c) => norm(sizeLabel(c)) === want) ?? null;
}

/** One proposed change made safe, or null when it isn't one we allow. */
export function cleanChange(raw: unknown, rosterIds: ReadonlySet<string>): ProposedChange | null {
  const r = (raw ?? {}) as Record<string, unknown>;
  if (r.kind === 'roster') {
    // Own keys only: "constructor" and "__proto__" are on every object and are not fields.
    const def = own(ROSTER_FIELDS, r.field) ? ROSTER_FIELDS[r.field as RosterField] : undefined;
    if (!def || typeof r.rowId !== 'string' || !rosterIds.has(r.rowId)) return null;
    let to = clip(r.to, def.max);
    if (def.choices) {
      const match = onList(to, def.choices);
      if (match === null) return null;
      to = match;
    }
    if (r.field === 'number' && to && !/^\d{1,2}$/.test(to)) return null;
    return { kind: 'roster', rowId: r.rowId, field: r.field as RosterField, to };
  }
  if (r.kind === 'field') {
    const field = r.field as keyof Order;
    const def = own(PROPOSABLE_FIELDS, field) ? PROPOSABLE_FIELDS[field] : undefined;
    if (!def) return null;
    const to = clip(r.to, def.type === 'text' ? def.max : 40);
    if (def.type === 'flag' && to !== 'true' && to !== 'false') return null;
    if (def.type === 'count' && !/^\d{1,2}$/.test(to)) return null;
    if (def.type === 'choice' && !def.choices.includes(to)) return null;
    return { kind: 'field', field, to };
  }
  return null;
}

/** A proposal from anywhere (the AI, the browser) made safe to store or apply. */
export function cleanProposal(raw: unknown, rosterIds: ReadonlySet<string>, by: NoteProposal['by']): NoteProposal {
  const r = (raw ?? {}) as Record<string, unknown>;
  const ins = (r.instruction ?? null) as Record<string, unknown> | null;
  const insText = ins ? (typeof ins.text === 'string' ? ins.text.trim().slice(0, INSTRUCTION_MAX) : '') : '';
  const seen = new Set<string>();
  const changes: ProposedChange[] = [];
  for (const c of Array.isArray(r.changes) ? r.changes.slice(0, 40) : []) {
    const clean = cleanChange(c, rosterIds);
    if (!clean) continue;
    const key = clean.kind === 'roster' ? `r:${clean.rowId}:${clean.field}` : `f:${String(clean.field)}`;
    if (seen.has(key) || changes.length >= MAX_CHANGES) continue;
    seen.add(key);
    changes.push(clean);
  }
  return {
    summary: clip(r.summary, 300),
    instruction: insText ? { section: isSection(ins?.section) ? ins.section : 'notes', text: insText } : null,
    changes,
    question: clip(r.question, 400),
    by,
  };
}

/* ------------------------------------------------------------------ *
 * Showing and applying
 * ------------------------------------------------------------------ */

export interface ChangeView {
  /** "Roster #67 CHONKLAY — Name", "Laces". */
  label: string;
  from: string;
  to: string;
  /** Already that value: nothing to do. */
  same: boolean;
  /** The row or field is gone since it was proposed. */
  missing: boolean;
}

const pretty = (v: string) => v.replace(/_/g, ' ');

function showField(def: FieldDef, v: unknown): string {
  if (def.type === 'flag') return v === true || v === 'true' ? 'On' : 'Off';
  const s = v === null || v === undefined ? '' : String(v);
  if (!s) return 'blank';
  return def.type === 'choice' ? pretty(s) : s;
}

const rowName = (r: RosterEntry) => `Roster #${r.number || '?'} ${r.playerNameAsPrinted || '(no name)'}`.trim();
const showRoster = (field: RosterField, v: string) => (!v ? 'blank' : ROSTER_FIELDS[field].choices ? sizeLabel(v) : v);

/** A change as Keenan reads it: what it's on, what it is now, what it would become. */
export function viewChange(c: ProposedChange, order: Order, roster: RosterEntry[]): ChangeView {
  if (c.kind === 'roster') {
    const row = roster.find((r) => r.id === c.rowId);
    const label = `${row ? rowName(row) : 'A roster row that is no longer there'} — ${ROSTER_FIELDS[c.field].label}`;
    if (!row) return { label, from: '', to: showRoster(c.field, c.to), same: false, missing: true };
    const now = String(row[c.field] ?? '');
    return { label, from: showRoster(c.field, now), to: showRoster(c.field, c.to), same: now === c.to, missing: false };
  }
  const def = own(PROPOSABLE_FIELDS, c.field) ? PROPOSABLE_FIELDS[c.field] : undefined;
  if (!def) return { label: String(c.field), from: '', to: c.to, same: false, missing: true };
  const now = order[c.field];
  const same = def.type === 'flag' ? Boolean(now) === (c.to === 'true') : String(now ?? '') === c.to;
  return { label: def.label, from: showField(def, now), to: showField(def, c.to), same, missing: false };
}

export interface AppliedChange {
  label: string;
  from: string;
  to: string;
}

/**
 * What approving these changes writes. Nothing here saves — it returns the
 * order patch, the roster (only when a row changed) and the list of what
 * actually changed, in words, for the approved record. A change that's
 * already true, or whose row is gone, is skipped.
 */
export function applyChanges(
  changes: ProposedChange[],
  order: Order,
  roster: RosterEntry[],
): { patch: Partial<Order>; roster: RosterEntry[] | null; applied: AppliedChange[] } {
  const patch: Record<string, unknown> = {};
  let rows = roster;
  let rosterChanged = false;
  const applied: AppliedChange[] = [];
  for (const c of changes) {
    const v = viewChange(c, order, rows);
    if (v.missing || v.same) continue;
    applied.push({ label: v.label, from: v.from, to: v.to });
    if (c.kind === 'roster') {
      rows = rows.map((r) => (r.id === c.rowId ? { ...r, [c.field]: c.to } : r));
      rosterChanged = true;
    } else {
      const def = PROPOSABLE_FIELDS[c.field]!;
      patch[c.field] = def.type === 'flag' ? c.to === 'true' : def.type === 'count' ? Number(c.to) : def.type === 'choice' && c.to === '' ? null : c.to;
    }
  }
  return { patch: patch as Partial<Order>, roster: rosterChanged ? rows : null, applied };
}

/** What happened when a note was approved — kept on the approval, shown in the Approved tab. */
export interface NoteOutcome {
  instruction: { section: CommentSection; text: string } | null;
  applied: AppliedChange[];
}

/** An approved note's line on the sheets. Lives on the order (`Order.approvedNotes`). */
export interface ApprovedNote {
  id: string;
  /** The note it came from. One line per note. */
  noteId: string;
  section: CommentSection;
  text: string;
  at: string;
}

const SECTION_BY_TITLE: Array<[RegExp, CommentSection]> = [
  [/total/i, 'totals'], [/build/i, 'build'], [/add-?ons/i, 'addons'], [/branding/i, 'branding'],
  [/roster/i, 'roster'], [/logo|artwork/i, 'artwork'], [/shipping|contact/i, 'contact'], [/pant/i, 'pants'], [/number/i, 'numbers'],
];

/** The form section a sheet section's title belongs to — where a note with no AI proposal would go. */
export function sectionForTitle(title: string): CommentSection {
  return SECTION_BY_TITLE.find(([re]) => re.test(title))?.[1] ?? 'notes';
}

export function parseJson<T>(v: string | null | undefined): T | null {
  if (!v) return null;
  try {
    return JSON.parse(v) as T;
  } catch {
    return null;
  }
}
