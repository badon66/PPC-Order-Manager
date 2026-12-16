import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assignWearer, captainPatchOf, cleanCaptainAnswer, wearersLine, wearersOf } from '@/lib/captain-patches';
import { cleanSubmission } from '@/lib/data/submission-logic';
import { factoryViewOf, planAcceptance, publicViewOf, healOrder } from '@/lib/data/logic';
import { blankOrder, blankRosterEntry } from '@/lib/order-utils';
import type { ClientRosterSubmission, Order, RosterEntry } from '@/lib/types';

const row = (i: number, over: Partial<RosterEntry> = {}): RosterEntry =>
  Object.assign(blankRosterEntry('o1', i), { id: `r${i}`, playerNameAsPrinted: `P${i}`, number: String(i + 2) }, over);

test('a new order starts with captain patches on at 1 C and 3 A; an old order is left as it was', () => {
  const o = blankOrder();
  assert.deepEqual([o.hasCaptainPatches, o.captainCQuantity, o.captainAQuantity, o.captainAwayCQuantity, o.captainAwayAQuantity, o.captainPatchPlacement], [true, 1, 3, 1, 3, null]);
  assert.equal(o.innerCollar, 'none');
  // A stored order from before these fields: healed to "off / not answered", never switched on.
  const old = healOrder({ ...blankOrder(), hasCaptainPatches: false, captainCQuantity: 0, captainAQuantity: 0, captainPatchPlacement: undefined, innerCollar: undefined } as unknown as Order);
  assert.deepEqual([old.hasCaptainPatches, old.captainCQuantity, old.captainPatchPlacement, old.innerCollar], [false, 0, null, 'none']);
});

test('picking a wearer is the roster mark: one box, one player, and the old holder loses the letter', () => {
  const roster = [row(0, { captaincy: 'C' }), row(1), row(2, { captaincy: 'A' }), row(3, { sockOnly: true })];
  assert.deepEqual(wearersOf(roster), { c: ['r0'], a: ['r2'] });
  // Swap the captain.
  assert.deepEqual([...assignWearer(roster, 'C', 0, 'r1')], [['r0', ''], ['r1', 'C']]);
  // A second alternate, in the next box.
  assert.deepEqual([...assignWearer(roster, 'A', 1, 'r1')], [['r1', 'A']]);
  // The captain becomes an alternate: one change, off the C by taking the A.
  assert.deepEqual([...assignWearer(roster, 'A', 1, 'r0')], [['r0', 'A']]);
  // Emptying a box, picking the same player again, and a socks-only row.
  assert.deepEqual([...assignWearer(roster, 'C', 0, '')], [['r0', '']]);
  assert.equal(assignWearer(roster, 'C', 0, 'r0').size, 0);
  assert.equal(assignWearer(roster, 'A', 1, 'r3').size, 0);
});

test('the sheets say where the patches go and who wears them; typed names only until the roster says', () => {
  const o = { ...blankOrder(), captainPatchPlacement: 'attached' as const, captainWearerC: 'Smith', captainWearerA: 'Orr, Hull' };
  assert.equal(wearersLine(o, []), 'C: Smith · A: Orr, Hull');
  const roster = [row(0, { captaincy: 'C', playerNameAsPrinted: 'SMITH', number: '9' }), row(1, { captaincy: 'A', playerNameAsPrinted: 'ORR', number: '4' })];
  assert.equal(wearersLine(o, roster), 'C: #9 SMITH · A: #4 ORR');
  assert.equal(wearersLine({ ...o, captainPatchPlacement: 'loose' }, roster), '');
  for (const view of [publicViewOf(o, roster, []), factoryViewOf(o, roster, [])]) {
    assert.deepEqual([view.captainPatchPlacement, view.captainWearers], ['attached', 'C: #9 SMITH · A: #4 ORR']);
  }
  // Patches off: nothing about them leaves.
  const off = publicViewOf({ ...o, hasCaptainPatches: false }, roster, []);
  assert.deepEqual([off.captainPatchPlacement, off.captainWearers], [null, '']);
});

test('the inside collar reaches both sheets: a word with its colour, or a design', () => {
  const o = { ...blankOrder(), innerCollar: 'text' as const, innerCollarText: 'FAMILY FIRST', innerCollarColor: 'Gold', innerCollarNotes: 'block letters' };
  for (const view of [publicViewOf(o, [], []), factoryViewOf(o, [], [])]) {
    assert.deepEqual([view.innerCollar, view.innerCollarText, view.innerCollarColor, view.innerCollarNotes], ['text', 'FAMILY FIRST', 'Gold', 'block letters']);
  }
  // Switched to a design, or off: the old word doesn't linger on a sheet.
  assert.deepEqual([publicViewOf({ ...o, innerCollar: 'design' }, [], []).innerCollarText, publicViewOf({ ...o, innerCollar: 'none' }, [], []).innerCollarNotes], ['', '']);
});

test("the team's answer is cleaned, kept only when asked, and accepting it fills the order", () => {
  assert.equal(cleanCaptainAnswer({ placement: 'somewhere', c: 1, a: 3 }), undefined);
  assert.deepEqual(cleanCaptainAnswer({ placement: 'loose', c: '2', a: 999, notes: '  rotate   the C ', extra: 'x' }), { placement: 'loose', c: 2, a: 20, notes: 'rotate the C' });

  const sections = { roster: true, logos: false, inspiration: false, personalDetails: false };
  const payload = { players: [], logos: [], inspiration: [], confirmed: true, rosterAnswer: 'later' as const, captainPatches: { placement: 'attached', c: 1, a: 2, notes: '' } };
  const link = { sections, includesSocks: false, includesPantShells: false, extraJerseys: 0 };
  const asked = cleanSubmission({ ...link, captainPatches: true }, payload);
  assert.ok(asked.ok && asked.value.captainPatches?.placement === 'attached');
  // An order without patches never takes an answer, whatever is posted.
  const notAsked = cleanSubmission(link, payload);
  assert.ok(notAsked.ok && notAsked.value.captainPatches === undefined);

  const order = { ...blankOrder(), id: 'o1', orderMode: 'home_away_set' as const, captainPatchNotes: 'Keenan: gold border' };
  const sub = { id: 's1', orderId: 'o1', revision: 1, changes: [], sections, players: [{ playerNameAsPrinted: 'SMITH', number: '9', isGoalie: false, captaincy: 'C', sockOnly: false, jerseySize: 'Senior Large', sockSize: '', pantShellSize: '', notes: '' }], rosterFiles: [], extras: [], logos: [], inspiration: [], colours: '', captainPatches: { placement: 'attached', c: 1, a: 2, notes: 'C rotates' }, confirmed: true, submittedAt: '', acceptedAt: null } as unknown as ClientRosterSubmission;
  const plan = planAcceptance(sub, order, [], [], '2026-12-16T12:00:00.000Z');
  assert.deepEqual(
    [plan.orderPatch.captainPatchPlacement, plan.orderPatch.captainCQuantity, plan.orderPatch.captainAQuantity, plan.orderPatch.captainAwayCQuantity, plan.orderPatch.captainAwayAQuantity, plan.orderPatch.captainPatchAnsweredAt],
    ['attached', 1, 2, 1, 2, '2026-12-16T12:00:00.000Z'],
  );
  assert.equal(plan.orderPatch.captainPatchNotes, 'Keenan: gold border\nFrom the team: C rotates');
  assert.equal(plan.roster[0].captaincy, 'C');
  assert.match(plan.summary, /captain patches: attached to the jerseys, 1 C and 2 A/);
  // The same note sent again isn't added twice.
  assert.equal(captainPatchOf({ captainPatchNotes: 'From the team: C rotates' }, sub.captainPatches!, 'x').captainPatchNotes, undefined);
  // Patches switched off on the order since: the answer changes nothing.
  assert.equal(planAcceptance(sub, { ...order, hasCaptainPatches: false }, [], [], 'x').orderPatch.captainPatchPlacement, undefined);
});
