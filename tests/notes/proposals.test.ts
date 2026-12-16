import { test } from 'node:test';
import assert from 'node:assert/strict';
import { logEntry, publicViewOf, factoryViewOf, pageNoteEntry } from '@/lib/data/logic';
import { applyChanges, cleanChange, cleanProposal, sectionForTitle, viewChange } from '@/lib/note-proposals';
import { cleanNoteInput, isOpenNote, noteForSheet, openNoteCounts, pageNotesOf } from '@/lib/page-notes';
import { noteContextOf } from '@/lib/note-ai';
import { blankOrder, blankRosterEntry } from '@/lib/order-utils';
import type { Order, RosterEntry } from '@/lib/types';

function setup(): { o: Order; roster: RosterEntry[] } {
  const o = blankOrder();
  o.captainCQuantity = 0;
  o.id = 'o1';
  o.teamName = 'Riverbend Rockets';
  o.orderValue = 7391;
  o.contactEmail = 'coach-secret@example.com';
  o.shippingStreet = '99 Hidden Lane';
  o.lacesStyle = 'none';
  o.dimpledShoulders = false;
  const a = { ...blankRosterEntry('o1', 0, { jerseys: true, socks: true, pantShells: false }), id: 'r1', number: '67', playerNameAsPrinted: 'CHONKLAY', jerseySize: 'Senior Large' };
  const b = { ...blankRosterEntry('o1', 1, { jerseys: true, socks: true, pantShells: false }), id: 'r2', number: '9', playerNameAsPrinted: 'SMITH', jerseySize: 'Senior XL' };
  return { o, roster: [a, b] };
}
const ids = new Set(['r1', 'r2']);

test('only allowed fields, real rows and values those fields can hold survive', () => {
  assert.deepEqual(cleanChange({ kind: 'roster', rowId: 'r1', field: 'playerNameAsPrinted', to: ' CHONKOLAY ' }, ids), { kind: 'roster', rowId: 'r1', field: 'playerNameAsPrinted', to: 'CHONKOLAY' });
  // A size as people write it lands on the stored one; one not on our list is refused.
  assert.equal(cleanChange({ kind: 'roster', rowId: 'r1', field: 'jerseySize', to: 'xl' }, ids)?.to, 'Senior XL');
  assert.equal(cleanChange({ kind: 'roster', rowId: 'r1', field: 'jerseySize', to: 'Huge' }, ids), null);
  assert.equal(cleanChange({ kind: 'roster', rowId: 'nope', field: 'number', to: '12' }, ids), null);
  assert.equal(cleanChange({ kind: 'roster', rowId: 'r1', field: 'number', to: '123' }, ids), null);
  assert.equal(cleanChange({ kind: 'roster', rowId: 'r1', field: 'isGoalie', to: 'true' }, ids), null);
  assert.deepEqual(cleanChange({ kind: 'field', field: 'lacesStyle', to: 'hanging' }, ids), { kind: 'field', field: 'lacesStyle', to: 'hanging' });
  assert.equal(cleanChange({ kind: 'field', field: 'lacesStyle', to: 'velcro' }, ids), null);
  assert.equal(cleanChange({ kind: 'field', field: 'dimpledShoulders', to: 'yes' }, ids), null);
  // Money, status, dates, tokens, quantities, the sign-off, the sheet lines themselves: never.
  for (const f of ['orderValue', 'paymentsReceived', 'datePaid', 'status', 'estimatedFinishDate', 'shareToken', 'rosterToken', 'factoryToken', 'sets', 'approvalRecord', 'approvedBy', 'approvedNotes', 'sentToFactoryAt', 'completedAt', 'trackingCode', 'specialNotes', 'factoryNotes', '__proto__', 'constructor']) {
    assert.equal(cleanChange({ kind: 'field', field: f, to: '1' }, ids), null, f);
  }
  assert.equal(cleanChange({ kind: 'delete', field: 'teamName', to: '' }, ids), null);
});

test('a proposal is cleaned whole: junk dropped, duplicates dropped, text capped, unknown section filed under notes', () => {
  const p = cleanProposal({
    summary: 'x'.repeat(900),
    instruction: { section: 'nowhere', text: '  Numbers and letters in cream.  ' },
    changes: [
      { kind: 'roster', rowId: 'r1', field: 'playerNameAsPrinted', to: 'CHONKOLAY' },
      { kind: 'roster', rowId: 'r1', field: 'playerNameAsPrinted', to: 'OTHER' },
      { kind: 'field', field: 'orderValue', to: '1' },
      'garbage', null,
    ],
    question: 42,
    by: 'ai-pretending',
  }, ids, 'ai');
  assert.equal(p.summary.length, 300);
  assert.deepEqual(p.instruction, { section: 'notes', text: 'Numbers and letters in cream.' });
  assert.deepEqual(p.changes, [{ kind: 'roster', rowId: 'r1', field: 'playerNameAsPrinted', to: 'CHONKOLAY' }]);
  assert.equal(p.question, '');
  assert.equal(p.by, 'ai');
  assert.deepEqual(cleanProposal(null, ids, 'keenan'), { summary: '', instruction: null, changes: [], question: '', by: 'keenan' });
  assert.equal(cleanProposal({ instruction: { section: 'roster', text: '   ' } }, ids, 'ai').instruction, null);
});

test('approving applies exactly the change, records before and after, and skips what is already true or gone', () => {
  const { o, roster } = setup();
  const changes = [
    { kind: 'roster' as const, rowId: 'r1', field: 'playerNameAsPrinted' as const, to: 'CHONKOLAY' },
    { kind: 'roster' as const, rowId: 'r2', field: 'jerseySize' as const, to: 'Senior XL' }, // already
    { kind: 'roster' as const, rowId: 'gone', field: 'number' as const, to: '4' },
    { kind: 'field' as const, field: 'lacesStyle' as const, to: 'hanging' },
    { kind: 'field' as const, field: 'dimpledShoulders' as const, to: 'true' },
    { kind: 'field' as const, field: 'captainCQuantity' as const, to: '2' },
  ];
  assert.deepEqual(viewChange(changes[0], o, roster), { label: 'Roster #67 CHONKLAY — Name', from: 'CHONKLAY', to: 'CHONKOLAY', same: false, missing: false });
  assert.equal(viewChange(changes[1], o, roster).same, true);
  assert.equal(viewChange(changes[2], o, roster).missing, true);
  const r = applyChanges(changes, o, roster);
  assert.deepEqual(r.patch, { lacesStyle: 'hanging', dimpledShoulders: true, captainCQuantity: 2 });
  assert.equal(r.roster?.find((x) => x.id === 'r1')?.playerNameAsPrinted, 'CHONKOLAY');
  // Every other row and every other field of the changed row is untouched.
  assert.deepEqual(r.roster?.find((x) => x.id === 'r2'), roster[1]);
  assert.deepEqual({ ...r.roster!.find((x) => x.id === 'r1')!, playerNameAsPrinted: 'CHONKLAY' }, roster[0]);
  assert.deepEqual(r.applied.map((a) => `${a.label}: ${a.from} → ${a.to}`), [
    'Roster #67 CHONKLAY — Name: CHONKLAY → CHONKOLAY', 'Laces: none → hanging', 'Dimpled shoulders: Off → On', "Captain C's: 0 → 2",
  ]);
  // The originals were not mutated, and nothing to do means no roster write.
  assert.equal(roster[0].playerNameAsPrinted, 'CHONKLAY');
  assert.equal(applyChanges([changes[1]], o, roster).roster, null);
});

test('a note goes open → approved (first approval stands), and the sheet never gets the proposal', () => {
  const { o } = setup();
  const n = pageNoteEntry(o, 'team', { where: { key: 'roster:r1', label: 'Roster: #67 CHONKLAY', section: 'Player Roster', quote: 'CHONKLAY' }, text: 'correct spelling is CHONKOLAY' });
  const at = (iso: string, e: ReturnType<typeof logEntry>) => ({ ...e, at: iso });
  const base = { orderId: 'o1', summary: '', actorEmail: '', actorName: 'x', field: n.note!.id };
  const proposal = { summary: 'Fix the spelling', instruction: null, changes: [{ kind: 'roster', rowId: 'r1', field: 'playerNameAsPrinted', to: 'CHONKOLAY' }], question: '', by: 'ai' };
  const h = [
    { ...n, at: '2026-12-02T20:13:00.000Z' },
    at('2026-12-02T20:13:20.000Z', logEntry({ ...base, action: 'page_note_proposal', toValue: JSON.stringify(proposal) })),
  ];
  let note = pageNotesOf(h)[0];
  assert.equal(isOpenNote(note), true);
  assert.deepEqual(note.proposal, proposal);
  assert.deepEqual(openNoteCounts(h), { o1: 1 });
  assert.equal('proposal' in noteForSheet(note), false);
  assert.equal(JSON.stringify(noteForSheet(note)).includes('CHONKOLAY is'), false);

  const outcome = { instruction: null, applied: [{ label: 'Roster #67 CHONKLAY — Name', from: 'CHONKLAY', to: 'CHONKOLAY' }] };
  h.push(at('2026-12-02T21:00:00.000Z', logEntry({ ...base, action: 'page_note_approved', toValue: JSON.stringify(outcome) })));
  h.push(at('2026-12-02T22:00:00.000Z', logEntry({ ...base, action: 'page_note_approved', toValue: JSON.stringify({ instruction: null, applied: [] }) })));
  note = pageNotesOf(h)[0];
  assert.equal(note.approvedAt, '2026-12-02T21:00:00.000Z');
  assert.deepEqual(note.outcome, outcome);
  assert.equal(isOpenNote(note), false);
  assert.deepEqual(openNoteCounts(h), {});
  assert.deepEqual(noteForSheet(note), { id: note.id, from: 'team', where: note.where, text: note.text, at: note.at, archivedAt: null, approvedAt: '2026-12-02T21:00:00.000Z' });
  // A proposal with a broken payload is no proposal, not a crash.
  assert.equal(pageNotesOf([n, logEntry({ ...base, action: 'page_note_proposal', toValue: '{oops' })])[0].proposal, null);
});

test('an approved line shows on BOTH sheets in its section, beside any comment of Keenan’s', () => {
  const { o, roster } = setup();
  o.sectionComments = { artwork: { text: 'Internal only', audience: 'internal' }, numbers: { text: 'Factory eyes', audience: 'factory' } };
  o.approvedNotes = [{ id: 'a1', noteId: 'n1', section: 'numbers', text: 'All numbers and letters in cream to match the logo edging.', at: '2026-12-02T21:00:00.000Z' }];
  const pub = publicViewOf(o, roster, []).sectionComments;
  const fac = factoryViewOf(o, roster, []).sectionComments;
  assert.deepEqual(pub, [{ section: 'numbers', text: 'All numbers and letters in cream to match the logo edging.', noteId: 'n1' }]);
  assert.deepEqual(fac.map((c) => c.text), ['Factory eyes', 'All numbers and letters in cream to match the logo edging.']);
});

test('what the AI is shown: build and roster, never money, contact details or tokens', () => {
  const { o, roster } = setup();
  o.shareToken = 'SHARE-TOKEN-9911';
  const ctx = noteContextOf(o, roster);
  assert.ok(ctx.includes('id r1: #67 name "CHONKLAY"'));
  assert.ok(ctx.includes('lacesStyle'));
  for (const secret of ['7391', 'coach-secret@example.com', '99 Hidden Lane', 'SHARE-TOKEN-9911', 'orderValue']) assert.equal(ctx.includes(secret), false, secret);
});

test('a note pinned on any marked thing keeps its key, and a made-up key is dropped', () => {
  for (const key of ['stat:Total Jerseys', 'set:0', 'addon:dimpledShoulders', 'addon:1:off', 'branding:custom:abc-123', 'build:tier', 'totals:summary', 'numbers:photos', 'captain:notes', 'notes:order', 'roster:r1', 'asset:xyz', 'item:n1']) {
    assert.equal(cleanNoteInput({ text: 'hi', where: { key } })?.where.key, key);
  }
  assert.equal(cleanNoteInput({ text: 'hi', where: { key: 'script:alert(1)' } })?.where.key, '');
  assert.equal(sectionForTitle('Logos & Artwork'), 'artwork');
  assert.equal(sectionForTitle('Player Roster'), 'roster');
  assert.equal(sectionForTitle('Something else'), 'notes');
});
