import { test } from 'node:test';
import assert from 'node:assert/strict';
import { logEntry } from '@/lib/data/logic';
import { healLedger, rowOfLedger, totalsOf, type LedgerOrder } from '@/lib/finance';
import { jobCardOf } from '@/lib/factory/board';
import { balanceTotals, jobMoneyOf } from '@/lib/factory/money';
import { healMarks, healPayments, oldKey, poolStateOf, potOf, sharePot } from '@/lib/factory/pool';
import { blankOrder } from '@/lib/order-utils';
import type { ChangeLogEntry, Order } from '@/lib/types';

let clock = Date.parse('2026-11-20T10:00:00.000Z');
const e = (orderId: string, action: ChangeLogEntry['action'], extra: Partial<ChangeLogEntry> = {}): ChangeLogEntry => {
  clock += 60_000;
  return { ...logEntry({ orderId, action, summary: '', actorEmail: '', actorName: 'x', ...extra }), at: new Date(clock).toISOString() };
};
const order = (id: string, sent: string, status: Order['status'] = 'in_production'): Order => Object.assign(blankOrder(), { id, teamName: id, status, sentToFactoryAt: sent });
const pay = (id: string, cents: number, over: Record<string, unknown> = {}) => ({ id, cents, date: '2026-12-01', note: '', createdAt: '2026-12-01T00:00:00.000Z', voidedAt: null, ...over });
const old = (over: Partial<LedgerOrder> = {}): LedgerOrder => ({ id: 'l1', teamName: 'Old Timers', date: '2025-03-04', note: '', invoiceTotal: 250000, customerPaid: 0, factoryCost: 90000, factoryPaid: 0, createdAt: '', updatedAt: '', archivedAt: null, ...over });

test('the pot pays the oldest job in full, then the next; what is left over is paid ahead', () => {
  const jobs = [
    { key: 'c', date: '2026-11-01', need: 30000 },
    { key: 'a', date: '2026-09-01', need: 100000 },
    { key: 'b', date: '2026-10-01', need: 60000 },
    { key: 'nodate', date: '', need: 5000 },
    { key: 'nocost', date: '2026-08-01', need: 0 },
  ];
  assert.deepEqual([...sharePot(jobs, 0).shares], []);
  // Not enough for the oldest: all of it goes there.
  assert.deepEqual([...sharePot(jobs, 40000).shares], [['a', 40000]]);
  // Oldest filled, the rest on the next oldest — never spread across them.
  assert.deepEqual([...sharePot(jobs, 130000).shares], [['a', 100000], ['b', 30000]]);
  // A job with nothing to pay is skipped; one with no date comes last.
  let r = sharePot(jobs, 195000);
  assert.deepEqual([...r.shares], [['a', 100000], ['b', 60000], ['c', 30000], ['nodate', 5000]]);
  assert.equal(r.left, 0);
  r = sharePot(jobs, 250000);
  assert.equal(r.left, 55000);
  // Every cent sent is either on a job or left over — never more, never less.
  for (const pot of [1, 99999, 100001, 194999, 195000, 195001, 1_000_000]) {
    const x = sharePot(jobs, pot);
    assert.equal([...x.shares.values()].reduce((n, c) => n + c, 0) + x.left, pot);
    for (const [k, c] of x.shares) assert.ok(c <= jobs.find((j) => j.key === k)!.need);
  }
  // Same day: a fixed order, so two reads can never disagree.
  const tie = [{ key: 'z', date: '2026-01-01', need: 100 }, { key: 'y', date: '2026-01-01', need: 100 }];
  assert.deepEqual([...sharePot(tie, 150).shares], [['y', 100], ['z', 50]]);
});

test('payments: only real ones count, a removed one is kept but not counted', () => {
  const p = healPayments({ payments: [pay('p1', 50000), pay('p2', 20000, { voidedAt: '2026-12-02T00:00:00.000Z' }), pay('bad', -5), pay('frac', 10.5), { cents: 100 }, null, 'x', pay('p3', 1, { date: 'soon' })] });
  assert.deepEqual(p.map((x) => x.id), ['p1', 'p2', 'p3']);
  assert.equal(p[2].date, '');
  assert.equal(potOf(p), 50001);
  assert.deepEqual(healPayments(null), []);
  // Saving an old order must never drop the payments stored beside it.
  const ledger = healLedger({ orders: [old()], payments: [pay('p1', 50000)] });
  assert.deepEqual([ledger.orders.length, ledger.payments.length, ledger.payments[0].cents], [1, 1, 50000]);
});

test('orders and old orders share one pot, oldest first — and it re-settles when a cost changes', () => {
  const orders = [order('o-new', '2026-11-10'), order('o-old', '2026-09-01', 'shipped')];
  const history = [e('o-new', 'factory_cost', { toValue: '60000' }), e('o-old', 'factory_cost', { toValue: '100000' })];
  const ledger = { orders: [old(), old({ id: 'arch', date: '2024-01-01', factoryCost: 999999, archivedAt: '2026-12-01T00:00:00.000Z' })], payments: [pay('p1', 150000), pay('p2', 50000)] };
  let s = poolStateOf(orders, history, ledger);
  // 2000 sent: the 2025 old order (900) first, then o-old (1000), then 100 on o-new. The archived old order takes nothing.
  assert.equal(s.pot, 200000);
  assert.deepEqual([s.shares.get(oldKey('l1')), s.shares.get('o-old'), s.shares.get('o-new'), s.shares.get(oldKey('arch')), s.left], [90000, 100000, 10000, undefined, 0]);
  // The cards carry it: paid and owed per job.
  const cardOld = jobCardOf(orders[1], [], history, s.shares.get('o-old'));
  const cardNew = jobCardOf(orders[0], [], history, s.shares.get('o-new'));
  assert.deepEqual([cardOld.money.paid, cardOld.money.balance, cardOld.money.dueNow], [100000, 0, 0]);
  // o-new is still being made: half of 600 is due, 100 is on it.
  assert.deepEqual([cardNew.money.paid, cardNew.money.balance, cardNew.money.dueNow], [10000, 50000, 20000]);
  assert.equal(rowOfLedger(old(), null, s.shares.get(oldKey('l1'))).factoryOwed, 0);

  // The factory raises the old job's cost by 300: the same money now covers less of the newer job.
  history.push(e('o-old', 'factory_cost', { toValue: '130000' }));
  s = poolStateOf(orders, history, ledger);
  assert.deepEqual([s.shares.get('o-old'), s.shares.get('o-new') ?? 0], [110000, 0]);
  // A payment recorded against one job the old way still counts there, ahead of the pot.
  history.push(e('o-new', 'factory_payment', { field: 'pay_legacy00', toValue: '25000' }));
  s = poolStateOf(orders, history, ledger);
  const c2 = jobCardOf(orders[0], [], history, s.shares.get('o-new') ?? 0);
  assert.deepEqual([c2.money.paid, c2.money.balance], [25000, 35000]);
  // A job with no cost yet takes nothing; when its cost arrives, the pot reaches it.
  const fresh = [...orders, order('o-nocost', '2026-08-01')];
  assert.equal(poolStateOf(fresh, history, ledger).shares.get('o-nocost'), undefined);
  // Typed as already paid on the old order: the pot only tops up the rest.
  const partly = { orders: [old({ factoryPaid: 80000 })], payments: [pay('p1', 50000)] };
  s = poolStateOf(orders, history, partly);
  assert.equal(s.shares.get(oldKey('l1')), 10000);
});

test('more sent than every cost on record shows as paid ahead, in the totals on both sides', () => {
  const o = order('o1', '2026-10-01', 'shipped');
  const history = [e('o1', 'factory_cost', { toValue: '100000' })];
  const s = poolStateOf([o], history, { orders: [], payments: [pay('p1', 130000)] });
  assert.deepEqual([s.shares.get('o1'), s.left], [100000, 30000]);
  const money = jobCardOf(o, [], history, s.shares.get('o1')).money;
  const t = balanceTotals([money, jobMoneyOf([e('o2', 'factory_cost', { toValue: '50000' })], true)], s.left);
  // 500 owed on another job, less the 300 ahead.
  assert.deepEqual([t.outstanding, t.dueNow, t.credit, t.paid], [20000, 20000, 30000, 130000]);
  const ft = totalsOf([rowOfLedger(old({ factoryCost: 50000 }), null, 0)], 30000);
  assert.deepEqual([ft.factoryOwed, ft.factoryPaid], [20000, 30000]);
});

test('what the pot reads of an old order is its date and cost — a customer price never moves it', () => {
  const a = poolStateOf([], [], { orders: [old({ invoiceTotal: 1, customerPaid: 1 })], payments: [pay('p', 10000)] });
  const b = poolStateOf([], [], { orders: [old({ invoiceTotal: 99999900, customerPaid: 5000000, teamName: 'Someone Else', note: 'x' })], payments: [pay('p', 10000)] });
  assert.deepEqual([...a.shares], [...b.shares]);
  assert.equal(JSON.stringify([...b.shares, b.payments]).includes('Someone'), false);
});

test('orders ticked paid by hand are paid first; ticked not paid are passed by; the rest is oldest first', () => {
  const orders = [
    { id: 'a', sentToFactoryAt: '2026-01-10', productionStartDate: null, completedAt: null, createdAt: '2026-01-01T00:00:00Z' },
    { id: 'b', sentToFactoryAt: '2026-02-10', productionStartDate: null, completedAt: null, createdAt: '2026-02-01T00:00:00Z' },
    { id: 'c', sentToFactoryAt: '2026-03-10', productionStartDate: null, completedAt: null, createdAt: '2026-03-01T00:00:00Z' },
  ] as Parameters<typeof poolStateOf>[0];
  const cost = (orderId: string, cents: number, at: string) => ({ id: `h${orderId}`, orderId, action: 'factory_cost' as const, field: 'factoryCost', toValue: String(cents), summary: '', actorEmail: '', actorName: '', at });
  const history = [cost('a', 100000, '2026-01-11T00:00:00Z'), cost('b', 100000, '2026-02-11T00:00:00Z'), cost('c', 100000, '2026-03-11T00:00:00Z')];
  const pay = [{ id: 'pay_11111111', cents: 150000, date: '2026-04-01', note: '', createdAt: '', voidedAt: null }];

  // No ticks: oldest first.
  let s = poolStateOf(orders, history, { orders: [], payments: pay });
  assert.deepEqual([s.shares.get('a'), s.shares.get('b'), s.shares.get('c')], [100000, 50000, undefined]);
  // C ticked paid, A ticked not paid: C in full, A nothing, the rest to B.
  s = poolStateOf(orders, history, { orders: [], payments: pay, marks: { c: { state: 'paid', at: '' }, a: { state: 'unpaid', at: '' } } });
  assert.deepEqual([s.shares.get('a'), s.shares.get('b'), s.shares.get('c')], [undefined, 50000, 100000]);
  assert.deepEqual([s.markedPaid, s.short, s.left], [100000, 0, 0]);
  // Ticked more than was ever entered as sent: still paid (his word), and the gap is reported.
  s = poolStateOf(orders, history, { orders: [], payments: pay, marks: { a: { state: 'paid', at: '' }, b: { state: 'paid', at: '' } } });
  assert.deepEqual([s.shares.get('a'), s.shares.get('b'), s.shares.get('c'), s.short], [100000, 100000, undefined, 50000]);
  // A damaged or foreign mark is ignored; saving an old order keeps the marks.
  assert.deepEqual(healMarks({ marks: { a: { state: 'maybe' }, 'bad key!': { state: 'paid' }, b: { state: 'paid', at: 'x' } } }), { b: { state: 'paid', at: 'x' } });
  assert.deepEqual(healLedger({ orders: [], payments: pay, marks: { c: { state: 'paid', at: 't' } } }).marks, { c: { state: 'paid', at: 't' } });
});
