import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { cleanLedgerInput, financeCsv, healLedger, inYear, orderDay, rowOfLedger, rowOfOrder, sortRows, totalsOf, yearsOf, type LedgerOrder } from '@/lib/finance';
import { jobMoneyOf } from '@/lib/factory/money';
import { describeChange, POWERPLAY_COST } from '@/lib/factory/changes';
import { factoryViewOf, logEntry, publicViewOf } from '@/lib/data/logic';
import { blankOrder } from '@/lib/order-utils';
import type { ChangeLogEntry, Order } from '@/lib/types';

let clock = Date.parse('2026-11-20T10:00:00.000Z');
const e = (action: ChangeLogEntry['action'], extra: Partial<ChangeLogEntry> = {}): ChangeLogEntry => {
  clock += 60_000;
  return { ...logEntry({ orderId: 'o1', action, summary: '', actorEmail: '', actorName: 'x', ...extra }), at: new Date(clock).toISOString() };
};

function order(over: Partial<Order> = {}): Order {
  const o = blankOrder();
  Object.assign(o, { id: 'o1', teamName: 'Riverbend Rockets', invoiceNumber: 'PPC1801', status: 'in_production', sentToFactoryAt: '2026-11-10', orderValue: 4000, paymentsReceived: ['initial_deposit'] }, over);
  return o;
}
const ledger = (over: Partial<LedgerOrder> = {}): LedgerOrder => ({ id: 'l1', teamName: 'Old Timers', date: '2025-03-04', note: '', invoiceTotal: 250000, customerPaid: 250000, factoryCost: 90000, factoryPaid: 40000, createdAt: '', updatedAt: '', archivedAt: null, ...over });

test('an order line: invoice, what the customer paid (typed, from the ticks, or not known), factory side, profit', () => {
  const money = jobMoneyOf([e('factory_cost', { toValue: '100000' }), e('factory_shipping', { toValue: '5000' }), e('factory_payment', { field: 'pay_aaaaaaaa', toValue: '30000' })], false);
  // Deposit ticked, nothing typed: the amount is NOT known — a deposit isn't a fixed sum.
  let r = rowOfOrder(order(), money, 1.4);
  assert.deepEqual([r.invoice, r.customerPaid, r.paidSource, r.paidHint, r.customerOwes], [400000, null, 'unknown', 'Deposit in', null]);
  assert.deepEqual([r.factoryCost, r.factoryShipping, r.factoryPaid, r.factoryOwed, r.factoryDueNow], [100000, 5000, 30000, 75000, 22500]);
  // 4000 CAD − 1050 USD × 1.4 = 2530
  assert.equal(r.profit, 253000);
  assert.deepEqual([r.date, r.statusLabel, r.ref], ['2026-11-10', 'In Production', 'PPC1801']);
  // Typed: that's the number.
  r = rowOfOrder(order({ customerPaid: 1500.5 }), money, 1.4);
  assert.deepEqual([r.customerPaid, r.paidSource, r.customerOwes], [150050, 'typed', 249950]);
  // Typed zero is an answer, not "not entered".
  r = rowOfOrder(order({ customerPaid: 0 }), money, null);
  assert.deepEqual([r.customerPaid, r.paidSource, r.customerOwes, r.profit], [0, 'typed', 400000, null]);
  // Ticked paid in full: the invoice total.
  r = rowOfOrder(order({ paymentsReceived: ['initial_deposit', 'production_deposit', 'final_payment'] }), money, 1.4);
  assert.deepEqual([r.customerPaid, r.paidSource, r.customerOwes], [400000, 'ticks', 0]);
  // Overpaid never shows as a negative debt.
  assert.equal(rowOfOrder(order({ customerPaid: 4100 }), money, 1.4).customerOwes, 0);
  // No factory cost yet: nothing owed, no profit.
  r = rowOfOrder(order(), jobMoneyOf([], false), 1.4);
  assert.deepEqual([r.factoryCost, r.factoryOwed, r.profit], [null, 0, null]);
});

test('the day an order counts for', () => {
  assert.equal(orderDay(order()), '2026-11-10');
  assert.equal(orderDay(order({ sentToFactoryAt: null, productionStartDate: '2026-10-01' })), '2026-10-01');
  assert.equal(orderDay(order({ sentToFactoryAt: null, productionStartDate: null, completedAt: '2026-09-09' } as Partial<Order>)), '2026-09-09');
});

test('an old order typed in by hand: totals only, the rest of the cost is due', () => {
  const r = rowOfLedger(ledger(), 1.4);
  assert.deepEqual([r.kind, r.invoice, r.customerPaid, r.customerOwes, r.factoryCost, r.factoryPaid, r.factoryOwed, r.factoryDueNow], ['ledger', 250000, 250000, 0, 90000, 40000, 50000, 50000]);
  assert.equal(r.profit, 250000 - 126000);
  // Documentation only (no amounts): on the list, counted as missing, nothing owed.
  const bare = rowOfLedger(ledger({ invoiceTotal: 0, customerPaid: 0, factoryCost: 0, factoryPaid: 0 }), 1.4);
  assert.deepEqual([bare.invoice, bare.factoryCost, bare.factoryOwed, bare.profit], [null, null, 0, null]);
});

test('totals: each currency on its own, what is missing counted, paid-ahead taken off what is owed', () => {
  const a = rowOfOrder(order({ customerPaid: 1000 }), jobMoneyOf([e('factory_cost', { toValue: '100000' })], true), 1.4);
  const b = rowOfLedger(ledger(), 1.4);
  const c = rowOfOrder(order({ id: 'o3', orderValue: null, paymentsReceived: [] }), jobMoneyOf([e('factory_payment', { field: 'pay_bbbbbbbb', toValue: '20000' })], false), 1.4);
  // c has no price: blankOrder has no quantities, so nothing is calculated either.
  assert.equal(c.invoice, null);
  const t = totalsOf([a, b, c]);
  assert.deepEqual([t.orders, t.invoiced, t.collected, t.customersOwe], [3, 650000, 350000, 300000]);
  assert.deepEqual([t.factoryCost, t.factoryPaid], [190000, 60000]);
  // 1000 + 500 owed, less 200 paid ahead on the job with no cost yet.
  assert.deepEqual([t.factoryOwed, t.factoryDueNow], [130000, 130000]);
  assert.deepEqual([t.noInvoice, t.noCost, t.paidUnknown, t.profitOrders], [1, 1, 1, 2]);
  assert.equal(t.profit, a.profit! + b.profit!);
  assert.deepEqual(totalsOf([]), { orders: 0, invoiced: 0, collected: 0, customersOwe: 0, factoryCost: 0, factoryPaid: 0, factoryOwed: 0, factoryDueNow: 0, profit: 0, profitOrders: 0, noInvoice: 0, noCost: 0, paidUnknown: 0 });
});

test('years, sorting and the spreadsheet', () => {
  const a = rowOfOrder(order(), jobMoneyOf([], false), null);
  const b = rowOfLedger(ledger({ teamName: '=HYPERLINK("x")', note: 'has, a comma and "quotes"' }), null);
  assert.deepEqual(yearsOf([a, b]), ['2026', '2025']);
  assert.deepEqual(inYear([a, b], '2025').map((r) => r.id), ['l1']);
  assert.equal(inYear([a, b], 'all').length, 2);
  assert.deepEqual(sortRows([b, a], 'newest').map((r) => r.id), ['o1', 'l1']);
  assert.deepEqual(sortRows([a, b], 'oldest').map((r) => r.id), ['l1', 'o1']);
  assert.deepEqual(sortRows([a, b], 'owed_factory').map((r) => r.id), ['l1', 'o1']);
  const csv = financeCsv([a, b]).split('\r\n');
  assert.equal(csv[0].split(',').length, 13);
  assert.equal(csv[1], 'Riverbend Rockets,PPC1801,2026-11-10,In Production,4000.00,,,,,0.00,0.00,,');
  // A name that looks like a formula is made plain text; commas and quotes are quoted.
  assert.ok(csv[2].startsWith(`"'=HYPERLINK(""x"")",,2025-03-04,Old order,2500.00,2500.00,0.00,900.00,,400.00,500.00,,`));
  assert.ok(csv[2].endsWith('"has, a comma and ""quotes"""'));
});

test('what the old-order form sends is checked, never guessed', () => {
  const ok = cleanLedgerInput({ teamName: '  Lakeside  Leafs ', date: '2025-06-01', note: 'x', invoiceTotal: '$2,500', customerPaid: '', factoryCost: '900.5', factoryPaid: '0' });
  assert.deepEqual(ok, { ok: true, value: { teamName: 'Lakeside Leafs', date: '2025-06-01', note: 'x', invoiceTotal: 250000, customerPaid: 0, factoryCost: 90050, factoryPaid: 0 } });
  assert.equal(cleanLedgerInput({ teamName: '', date: '2025-06-01' }).ok, false);
  assert.equal(cleanLedgerInput({ teamName: 'A', date: '2025-13-01' }).ok, false);
  assert.equal(cleanLedgerInput({ teamName: 'A', date: 'yesterday' }).ok, false);
  assert.equal(cleanLedgerInput({ teamName: 'A', date: '2025-06-01', factoryCost: 'about 900' }).ok, false);
  assert.equal(cleanLedgerInput({ teamName: 'A', date: '2025-06-01', invoiceTotal: '-5' }).ok, false);
});

test('a damaged or old ledger row never breaks the page', () => {
  assert.deepEqual(healLedger(null), { orders: [], payments: [] });
  assert.deepEqual(healLedger({ orders: 'nope' }), { orders: [], payments: [] });
  const h = healLedger({ orders: [null, 7, { id: 'a', teamName: 'A', invoiceTotal: -5, factoryCost: 1.5, date: 'bad' }, { noId: true }] });
  assert.equal(h.orders.length, 1);
  assert.deepEqual([h.orders[0].invoiceTotal, h.orders[0].factoryCost, h.orders[0].date, h.orders[0].archivedAt, h.orders[0].customerPaid], [0, 0, '', null, 0]);
});

test('the factory is told when Powerplay types its cost — and never told its own entry back', () => {
  assert.equal(describeChange(e('factory_cost', { field: POWERPLAY_COST, fromValue: '', toValue: '120000', actorName: 'Keenan' })), 'Powerplay set your cost for this job: $1,200 USD');
  assert.equal(describeChange(e('factory_cost', { field: POWERPLAY_COST, fromValue: '100000', toValue: '120000' })), 'Powerplay set your cost for this job: $1,200 USD (was $1,000)');
  assert.equal(describeChange(e('factory_cost', { field: 'factoryCost', toValue: '120000' })), null);
  // Either way it is the cost, whoever typed last.
  const m = jobMoneyOf([e('factory_cost', { field: 'factoryCost', toValue: '100000' }), e('factory_cost', { field: POWERPLAY_COST, toValue: '120000' })], false);
  assert.equal(m.cost, 120000);
});

test('what the customer has paid is money: on neither sheet, and nothing public imports the finance code', () => {
  const o = order({ customerPaid: 7391.25, orderValue: 8642 });
  for (const view of [publicViewOf(o, [], []), factoryViewOf(o, [], [])]) {
    const json = JSON.stringify(view);
    assert.equal(/7391|8642|customerPaid/.test(json), false);
  }
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.tsx?$/.test(f)) files.push(p);
    }
  };
  for (const d of ['src/app/factory', 'src/app/api/factory', 'src/app/share', 'src/app/roster', 'src/app/api/public-upload', 'src/app/api/roster-read']) walk(d);
  assert.ok(files.length > 10);
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    for (const banned of ['lib/finance', 'finance-load', 'finance-table', 'app/finances', 'customerPaid', 'getFinanceLedger']) {
      assert.equal(src.includes(banned), false, `${f} must not touch ${banned}`);
    }
  }
});
