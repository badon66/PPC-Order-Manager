import { test } from 'node:test';
import assert from 'node:assert/strict';
import { logEntry, publicViewOf, factoryViewOf } from '@/lib/data/logic';
import { cleanExtraEmails, isEmail, pickRecipients, recipientOf, recipientsOf } from '@/lib/data/customer-updates-logic';
import { jobCardOf, remindersFor } from '@/lib/factory/board';
import { canShip, finalPhotosOf, finalPhotosPublicOf, photoProgressOf, photoSlotsOf, shipBlockedReason } from '@/lib/final-photos';
import { blankOrder } from '@/lib/order-utils';
import type { ChangeLogEntry, Order, OrderAsset } from '@/lib/types';

let clock = Date.parse('2026-12-10T10:00:00.000Z');
const e = (action: ChangeLogEntry['action'], extra: Partial<ChangeLogEntry> = {}): ChangeLogEntry => {
  clock += 60_000;
  return { ...logEntry({ orderId: 'o1', action, summary: '', actorEmail: '', actorName: 'Michael', ...extra }), at: new Date(clock).toISOString() };
};
const set = (label: string, over: Record<string, number> = {}) => ({ ...blankOrder().sets[0], label, playerJerseys: 16, goalieJerseys: 1, sockPairs: 17, pantShells: 0, ...over });
function homeAway(): Order {
  const o = blankOrder();
  Object.assign(o, { id: 'o1', teamName: 'Riverbend Rockets', status: 'in_production', sentToFactoryAt: '2026-11-10', orderMode: 'home_away_set', orderValue: 7391, shareToken: 'tok' });
  o.sets = [set('Home Set', { pantShells: 17 }), set('Away Set')];
  return o;
}
const photo = (key: string, id = `a-${key}`): OrderAsset => ({ id, orderId: 'o1', role: 'finished_photo', slot: 100, fileUrl: `artwork/${id}.jpg`, fileName: 'p.jpg', displayName: key, notes: '', groupId: key });

test('the photos an order asks for: each set’s jersey front and back, its socks, its pant shells — only what it has', () => {
  // Keenan's own example: home jersey, home socks, home pant shells, away jersey, away socks.
  assert.deepEqual(photoSlotsOf(homeAway()).map((s) => s.label), [
    'Home jersey — front', 'Home jersey — back', 'Home socks', 'Home pant shells', 'Away jersey — front', 'Away jersey — back', 'Away socks',
  ]);
  assert.deepEqual(photoSlotsOf(homeAway()).map((s) => s.key), ['0:jersey_front', '0:jersey_back', '0:socks', '0:shells', '1:jersey_front', '1:jersey_back', '1:socks']);
  // One set: no set name. Jerseys only: nothing else is asked for.
  const one = blankOrder();
  one.sets = [set('Single Set', { sockPairs: 0 })];
  assert.deepEqual(photoSlotsOf(one).map((s) => s.label), ['Jersey — front', 'Jersey — back']);
  // Socks-only set, and spares count as having the garment.
  one.sets = [set('Single Set', { playerJerseys: 0, goalieJerseys: 0, sockPairs: 0, extraSockPairs: 4 })];
  assert.deepEqual(photoSlotsOf(one).map((s) => s.label), ['Socks']);
  assert.deepEqual(photoSlotsOf({ sets: [] }), []);
});

test('Submit is allowed only when every photo is added or marked not needed, with at least one photo', () => {
  const o = homeAway();
  let state = finalPhotosOf([]);
  let p = photoProgressOf(o, [], state);
  assert.deepEqual([p.missing, p.photos, p.ready, p.open], [7, 0, false, true]);
  const six = ['0:jersey_front', '0:jersey_back', '0:socks', '0:shells', '1:jersey_front', '1:jersey_back'].map((k) => photo(k));
  p = photoProgressOf(o, six, state);
  assert.deepEqual([p.missing, p.ready], [1, false]);
  // One sock photo standing for both sets: the away socks marked not needed.
  const skip = e('final_photo_skip', { field: '1:socks', toValue: '1' });
  state = finalPhotosOf([skip]);
  p = photoProgressOf(o, six, state);
  assert.deepEqual([p.missing, p.photos, p.ready], [0, 6, true]);
  assert.equal(p.slots.find((s) => s.key === '1:socks')?.skipped, true);
  // Un-skipped again; and a photo in a slot beats a skip mark on it.
  assert.equal(photoProgressOf(o, six, finalPhotosOf([skip, e('final_photo_skip', { field: '1:socks', toValue: '' })])).ready, false);
  assert.equal(photoProgressOf(o, [...six, photo('1:socks')], state).slots.find((s) => s.key === '1:socks')?.skipped, false);
  // Everything "not needed" is not a submission.
  const allSkipped = finalPhotosOf(photoSlotsOf(o).map((s) => e('final_photo_skip', { field: s.key, toValue: '1' })));
  assert.equal(photoProgressOf(o, [], allSkipped).ready, false);
  // A photo that isn't in one of this order's slots (an old upload, another role) fills nothing.
  assert.equal(photoProgressOf(o, [{ ...photo('9:jersey_front') }, { ...photo('0:socks'), role: 'main_crest' }], finalPhotosOf([])).photos, 0);
});

test('shipping waits for the customer: approve opens it, a flag holds it, Keenan can release it, a re-send asks again', () => {
  const sub = e('final_photos_submitted', { toValue: '6' });
  let s = finalPhotosOf([]);
  assert.equal(canShip(s), false);
  assert.match(shipBlockedReason(s), /Submit photos first/);
  s = finalPhotosOf([sub]);
  assert.deepEqual([canShip(s), s.answer], [false, null]);
  assert.match(shipBlockedReason(s), /has not approved/);
  assert.equal(photoProgressOf(homeAway(), [], s).open, false, 'locked while the customer is looking');
  // An answer to some other submission, or a second answer, changes nothing.
  s = finalPhotosOf([sub, e('final_photos_approved', { field: 'not-this-one' })]);
  assert.equal(canShip(s), false);
  const ok = e('final_photos_approved', { field: sub.id });
  s = finalPhotosOf([sub, ok, e('final_photos_flagged', { field: sub.id, fromValue: 'too late' })]);
  assert.deepEqual([canShip(s), s.answer, shipBlockedReason(s)], [true, 'approved', '']);
  // Flagged: on hold, the note kept, and the photos can be replaced.
  const flag = e('final_photos_flagged', { field: sub.id, fromValue: 'Number should be white' });
  s = finalPhotosOf([sub, flag]);
  assert.deepEqual([canShip(s), s.answer, s.note], [false, 'flagged', 'Number should be white']);
  assert.match(shipBlockedReason(s), /flagged a problem/);
  assert.equal(photoProgressOf(homeAway(), [], s).open, true);
  // Sent again: the old answer no longer applies.
  const sub2 = e('final_photos_submitted', { toValue: '6' });
  s = finalPhotosOf([sub, flag, sub2]);
  assert.deepEqual([s.submission?.id, s.answer, s.note, canShip(s)], [sub2.id, null, '', false]);
  // Keenan's release — and taking it back.
  s = finalPhotosOf([sub, e('final_ship_released', { toValue: '1' })]);
  assert.equal(canShip(s), true);
  assert.equal(canShip(finalPhotosOf([sub, e('final_ship_released', { toValue: '1' }), e('final_ship_released', { toValue: '' })])), false);
});

test('the customer sees the photos only once they are submitted, with no money and nothing of the factory', () => {
  const o = homeAway();
  const assets = [photo('0:jersey_front'), photo('0:jersey_back')];
  // Uploaded, not submitted: not on their sheet at all.
  let view = publicViewOf(o, [], assets, []);
  assert.equal(view.finalPhotos, null);
  assert.equal(view.assets.some((a) => a.role === 'finished_photo'), false);
  const sub = e('final_photos_submitted', { toValue: '2' });
  view = publicViewOf(o, [], assets, [sub]);
  assert.deepEqual(view.finalPhotos?.photos, [{ assetId: 'a-0:jersey_front', label: 'Home jersey — front' }, { assetId: 'a-0:jersey_back', label: 'Home jersey — back' }]);
  assert.deepEqual([view.finalPhotos?.submissionId, view.finalPhotos?.answer], [sub.id, null]);
  const json = JSON.stringify(view.finalPhotos);
  assert.equal(/7391|Michael|factory/i.test(json), false);
  // A finished photo Keenan uploaded himself the old way (no slot) still shows as before.
  assert.equal(publicViewOf(o, [], [{ ...photo('x'), groupId: undefined }], []).assets.length, 1);
  assert.equal(finalPhotosPublicOf(o, [], [sub]), null, 'submitted but every photo since removed: nothing to answer');
  // The factory's own view is unchanged by any of this.
  assert.equal('finalPhotos' in factoryViewOf(o, [], assets), false);
});

test('the job card: reminders for every step, the tracking number chased only when promised', () => {
  const o = homeAway();
  const texts = (h: ChangeLogEntry[], over: Partial<Order> = {}) => remindersFor(jobCardOf({ ...o, ...over }, [], h), '2026-12-10').map((r) => r.text);
  const step = (to: string) => e('factory_step', { toValue: to });
  assert.ok(texts([step('received')]).includes('Received — move it to Prepping when you start on it'));
  assert.ok(texts([step('prepping')]).includes('Prepping — move it to In production when it starts'));
  assert.ok(texts([step('in_production')]).includes('In production — move it to Almost finished when it is close'));
  assert.ok(texts([step('almost_finished')]).includes('Almost finished — when it is done, upload the finished photos and press Submit photos'));
  const sub = e('final_photos_submitted', { toValue: '6' });
  const done = [step('completed'), sub];
  assert.ok(texts(done, { status: 'waiting_for_final_approval' }).includes('Photos sent — waiting for the customer to approve them'));
  assert.ok(texts([...done, e('final_photos_flagged', { field: sub.id, fromValue: 'x' })], { status: 'waiting_for_final_approval' }).includes('The customer flagged a problem with the photos — wait for Powerplay'));
  const approved = [...done, e('final_photos_approved', { field: sub.id })];
  assert.ok(texts(approved, { status: 'waiting_for_final_approval' }).includes('Approved to ship — mark it Shipped with the tracking number'));
  const card = jobCardOf({ ...o, status: 'waiting_for_final_approval' }, [], approved);
  assert.deepEqual(card.finish, { submitted: true, answer: 'approved', canShip: true });
  assert.equal(JSON.stringify(card).includes('7391'), false);

  // Shipped with "I'll add it later": chased until the number is on the order — even once the job is off the open list.
  const later = [...approved, e('final_tracking_later', { toValue: '1' }), e('factory_step_requested', { toValue: 'shipped', fromValue: '' })];
  assert.equal(jobCardOf({ ...o, status: 'waiting_for_final_approval' }, [], later).trackingMissing, true);
  const shipReq = later[later.length - 1];
  const shipped = [...later, e('factory_step_approved', { field: shipReq.id, toValue: 'shipped' })];
  assert.deepEqual(texts(shipped, { status: 'shipped' }), ['Shipped — add the tracking number']);
  assert.deepEqual(texts(shipped, { status: 'shipped', trackingCode: '1Z999' }), []);
  // Given later: the mark is cleared.
  assert.equal(jobCardOf({ ...o, status: 'shipped' }, [], [...shipped, e('final_tracking_later', { toValue: '' })]).trackingMissing, false);
  // An order shipped long ago with no number, never promised: not chased.
  assert.equal(jobCardOf({ ...o, status: 'shipped' }, [], [step('shipped')]).trackingMissing, false);
});

test('several addresses on one order: ticks choose among the linked ones, and only those', () => {
  const o = { contactEmail: ' coach@example.com ', extraEmails: ['treasurer@example.com', 'COACH@example.com', 'not an email', 'mj@example.com'] };
  assert.deepEqual(recipientsOf(o), ['coach@example.com', 'treasurer@example.com', 'mj@example.com']);
  assert.equal(recipientOf(o), 'coach@example.com, treasurer@example.com, mj@example.com');
  assert.deepEqual(pickRecipients(o), recipientsOf(o));
  assert.deepEqual(pickRecipients(o, ['MJ@example.com', 'stranger@evil.example']), ['mj@example.com']);
  assert.deepEqual(pickRecipients(o, []), []);
  assert.deepEqual(recipientsOf({ contactEmail: '' }), []);
  // Orders from before this had no list: unchanged.
  assert.equal(recipientOf({ contactEmail: 'one@example.com' }), 'one@example.com');
  assert.deepEqual(cleanExtraEmails(['a@b.co', 'a@b.co', 'coach@example.com', 'x', 5, 'c@d.org, e@f.org'], 'coach@example.com'), ['a@b.co']);
  assert.equal(cleanExtraEmails(Array.from({ length: 20 }, (_, i) => `p${i}@x.co`)).length, 8);
  for (const bad of ['', 'a@b', 'a b@c.co', 'a@b.co,c@d.co', '<a@b.co>', 'a@b.c']) assert.equal(isEmail(bad), false, bad);
  // Never on a sheet.
  const full = Object.assign(blankOrder(), { contactEmail: 'coach@example.com', extraEmails: ['treasurer-secret@example.com'], archivedAt: '2026-12-10T00:00:00.000Z' });
  assert.equal(JSON.stringify(publicViewOf(full, [], [])).includes('treasurer-secret'), false);
  assert.equal(JSON.stringify(factoryViewOf(full, [], [])).includes('treasurer-secret'), false);
});

test('a reversible jersey is two jerseys in one: four photo spots a set; every other build stays at two', () => {
  const set = (label: string, over: Record<string, unknown> = {}) => ({ label, playerJerseys: 15, goalieJerseys: 1, sockPairs: 0, pantShells: 0, extraJerseys: 0, extraSockPairs: 0, extraPantShells: 0, extrasNotes: '', notes: '', ...over });
  const jerseySpots = (o: Parameters<typeof photoSlotsOf>[0]) => photoSlotsOf(o).filter((s) => /jersey/i.test(s.label));
  // One set of reversibles: 4.
  const rev = { jerseyType: 'reversible_sublimated' as const, sets: [set('Single Set')] } as unknown as Order;
  assert.deepEqual(jerseySpots(rev).map((s) => s.label), ['Jersey, side 1 — front', 'Jersey, side 1 — back', 'Jersey, side 2 — front', 'Jersey, side 2 — back']);
  // Side 1 keeps the plain keys, so a photo already uploaded stays where it was.
  assert.deepEqual(jerseySpots(rev).map((s) => s.key), ['0:jersey_front', '0:jersey_back', '0:jersey2_front', '0:jersey2_back']);
  // Two sets of sublimated: 4 (two each). Two sets of reversible: 8.
  for (const [type, n] of [['sublimated', 4], ['embroidered', 4], ['reversible_sublimated', 8]] as const) {
    assert.equal(jerseySpots({ jerseyType: type, sets: [set('Home Set'), set('Away Set')] } as unknown as Order).length, n, type);
  }
  // Sets built differently: each set by its own type.
  const mixed = { jerseyType: 'sublimated' as const, sets: [set('Home Set'), set('Away Set', { jerseyType: 'reversible_sublimated' })] } as unknown as Order;
  assert.deepEqual(jerseySpots(mixed).map((s) => s.key), ['0:jersey_front', '0:jersey_back', '1:jersey_front', '1:jersey_back', '1:jersey2_front', '1:jersey2_back']);
  // Submit waits for all four.
  const two = [{ role: 'finished_photo' as const, groupId: '0:jersey_front' }, { role: 'finished_photo' as const, groupId: '0:jersey_back' }];
  assert.equal(photoProgressOf(rev, two, finalPhotosOf([])).ready, false);
  assert.equal(photoProgressOf(rev, [...two, { role: 'finished_photo' as const, groupId: '0:jersey2_front' }, { role: 'finished_photo' as const, groupId: '0:jersey2_back' }], finalPhotosOf([])).ready, true);
});
