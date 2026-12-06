import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPendingSubmission, noteArchiveEntry, pageNoteEntry, pendingContactOf, submissionArchiveEntry } from '@/lib/data/logic';
import { noteForSheet, pageNotesOf } from '@/lib/page-notes';
import { listRosters, planArchiveRoster, planUseRoster } from '@/lib/roster-versions';
import { blankOrder } from '@/lib/order-utils';
import type { ClientRosterSubmission, RosterVersion } from '@/lib/types';

const actor = { email: 'k@x', name: 'Keenan' };

test('archiving a note records the time and whether the change was made or ignored; the sheet is told neither', () => {
  const o = blankOrder();
  o.id = 'o1';
  const n = { ...pageNoteEntry(o, 'team', { where: { key: '', label: '', section: 'Notes', quote: '' }, text: 'Please call me about sizes' }), at: '2026-12-03T10:00:00.000Z' };
  const id = n.note!.id;
  const arch = { ...noteArchiveEntry('o1', id, true, actor, 'done'), at: '2026-12-03T11:00:00.000Z' };
  let note = pageNotesOf([n, arch])[0];
  assert.deepEqual([note.archivedAt, note.archiveReason], ['2026-12-03T11:00:00.000Z', 'done']);
  assert.match(arch.summary, /change made/);
  assert.equal('archiveReason' in noteForSheet(note), false);
  // Brought back, then archived as ignored: the latest answer and time stand.
  const back = { ...noteArchiveEntry('o1', id, false, actor), at: '2026-12-03T12:00:00.000Z' };
  note = pageNotesOf([n, arch, back])[0];
  assert.deepEqual([note.archivedAt, note.archiveReason], [null, '']);
  const again = { ...noteArchiveEntry('o1', id, true, actor, 'ignored'), at: '2026-12-03T13:00:00.000Z' };
  note = pageNotesOf([n, arch, back, again])[0];
  assert.deepEqual([note.archivedAt, note.archiveReason], ['2026-12-03T13:00:00.000Z', 'ignored']);
  // An archive from before the question was asked, or a made-up reason, has none.
  assert.equal(pageNotesOf([n, { ...noteArchiveEntry('o1', id, true, actor), at: '2026-12-03T11:00:00.000Z' }])[0].archiveReason, '');
  assert.equal(pageNotesOf([n, { ...arch, toValue: 'deleted-forever' }])[0].archiveReason, '');
});

test('an archived submission is not pending, cannot stand as their latest details, and says so in the log', () => {
  const sub = (over: Partial<ClientRosterSubmission>) => ({ id: 's', orderId: 'o1', revision: 2, acceptedAt: null, sections: { personalDetails: true }, contact: { firstName: 'A' }, submittedAt: '2026-12-01T00:00:00.000Z', ...over }) as unknown as ClientRosterSubmission;
  assert.equal(isPendingSubmission(sub({})), true);
  assert.equal(isPendingSubmission(sub({ archivedAt: '2026-12-03T00:00:00.000Z' })), false);
  assert.equal(isPendingSubmission(sub({ declinedAt: '2026-12-03T00:00:00.000Z' })), false);
  assert.equal(isPendingSubmission(sub({ acceptedAt: '2026-12-03T00:00:00.000Z' })), false);
  // The newer one was put aside: the older, still-waiting one is what counts.
  const older = sub({ id: 'old', contact: { firstName: 'Older' } as never });
  const newerArchived = sub({ id: 'new', submittedAt: '2026-12-02T00:00:00.000Z', archivedAt: '2026-12-03T00:00:00.000Z', contact: { firstName: 'Newer' } as never });
  assert.equal((pendingContactOf([older, newerArchived]) as { firstName: string } | null)?.firstName, 'Older');
  assert.equal(pendingContactOf([newerArchived]), null);
  const e = submissionArchiveEntry(sub({}), true, actor);
  assert.deepEqual([e.action, e.field], ['submission_archived', 's']);
  assert.match(e.summary, /kept, not deleted/);
  assert.equal(submissionArchiveEntry(sub({}), false, actor).action, 'submission_restored');
});

test('a roster is archived, never deleted: rows untouched, the one in use refused, using it brings it back', () => {
  const v = (id: string, number: number): RosterVersion => ({ id, number, source: 'import', fileName: '', submissionId: '', createdAt: '2026-11-01T00:00:00.000Z', note: '' });
  const o = { rosters: [v('a', 1), v('b', 2)], activeRosterId: 'b', createdAt: '2026-11-01T00:00:00.000Z' };
  const rows = [{ rosterId: 'a' }, { rosterId: 'a' }, { rosterId: 'b' }];
  const inUse = planArchiveRoster(o, rows, 'b', '2026-12-03T10:00:00.000Z');
  assert.equal(inUse.ok, false);
  assert.equal(planArchiveRoster(o, rows, 'nope', '2026-12-03T10:00:00.000Z').ok, false);
  const plan = planArchiveRoster(o, rows, 'a', '2026-12-03T10:00:00.000Z');
  assert.ok(plan.ok);
  assert.deepEqual([plan.label, plan.rows], ['Roster 1', 2]);
  assert.deepEqual(plan.rosters.map((r) => [r.id, r.archivedAt ?? null]), [['a', '2026-12-03T10:00:00.000Z'], ['b', null]]);
  // Still listed, with its players, and still Roster 1.
  const after = { ...o, rosters: plan.rosters };
  const listed = listRosters(after, rows).find((r) => r.id === 'a')!;
  assert.deepEqual([listed.label, listed.rows, listed.archivedAt], ['Roster 1', 2, '2026-12-03T10:00:00.000Z']);
  // Bring back.
  const back = planArchiveRoster(after, rows, 'a', null);
  assert.ok(back.ok && !back.rosters[0].archivedAt);
  // Put in use straight from the archive: it is no longer archived.
  const use = planUseRoster(after, rows, 'a');
  assert.ok(use.ok && use.activeRosterId === 'a' && !use.rosters.find((r) => r.id === 'a')!.archivedAt);
  // The typed original (not yet on the order's list) can be archived too, once another is in use.
  const orig = planArchiveRoster({ rosters: [], activeRosterId: '', createdAt: 'x' }, [{ rosterId: '' }], 'original', '2026-12-03T10:00:00.000Z');
  assert.equal(orig.ok, false, 'the only roster is the one in use');
});
