import { STATUS_META } from './constants';
import { paymentLabel, paymentsOn } from './payments';
import { DEFAULT_SALE_PRICES, type SalePrices } from './types';
import { orderValueOf } from './pricing';
import { expectedCostOf, parseMoney, type ExpectedLine, type JobMoney } from './factory/money';
import { healMarks, healPayments, type PaidMark, type PaidMarks, orderDay, type PoolPayment } from './factory/pool';

export { orderDay };
import type { FactoryRates, Order } from './types';

/**
 * The Finances tab (Keenan, 2026-12-04). KEENAN ONLY — money rule, CLAUDE.md.
 *
 * One long list, one line an order: what the customer is invoiced (before
 * tax and portal fees — the order's value), what they've paid, what the
 * factory charges, what's been paid to the factory, and what's left each way.
 * Every order that has gone to the factory is on it, plus the OLD ORDERS
 * Keenan adds by hand — jobs from before the dashboard, kept here so the
 * books and what he owes the factory are complete.
 *
 * Two currencies, never mixed in one sum: the customer side is CAD (dollars
 * on the order, cents here), the factory side is USD cents. Profit is CAD and
 * needs the exchange rate from Settings.
 */

/** An order from before the dashboard, typed in on the Finances tab. Totals only — no sheet, no steps. */
export interface LedgerOrder {
  id: string;
  teamName: string;
  /** The day it counts for (YYYY-MM-DD) — decides which year it's in. */
  date: string;
  note: string;
  /** CAD cents. */
  invoiceTotal: number;
  customerPaid: number;
  /** USD cents. */
  factoryCost: number;
  factoryPaid: number;
  createdAt: string;
  updatedAt: string;
  /** Put aside, never deleted. */
  archivedAt: string | null;
}

export interface FinanceLedger {
  orders: LedgerOrder[];
  /** Every payment sent to the factory — one pot, laid against the jobs oldest first (lib/factory/pool.ts). */
  payments: PoolPayment[];
  /** Orders ticked paid / not paid to the factory by hand (pool.ts). */
  marks: PaidMarks;
}

const cents = (v: unknown): number => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 100_000_000 ? v : 0);
const str = (v: unknown, max: number) => (typeof v === 'string' ? v : '').replace(/\s+/g, ' ').trim().slice(0, max);
const isDay = (v: unknown): v is string => typeof v === 'string' && /^(19|20)\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(v);

/** Whatever is stored, made whole: rows written before a field existed, or a damaged row, never break the page. */
export function healLedger(raw: unknown): FinanceLedger {
  const list = (raw as { orders?: unknown } | null)?.orders;
  // The payments ride in the same stored row: healed here too, so saving an old order can never drop them.
  const payments = healPayments(raw);
  const marks = healMarks(raw);
  if (!Array.isArray(list)) return { orders: [], payments, marks };
  return {
    payments,
    marks,
    orders: list
      .filter((o): o is Record<string, unknown> => Boolean(o) && typeof o === 'object' && typeof (o as { id?: unknown }).id === 'string')
      .map((o) => ({
        id: o.id as string,
        teamName: str(o.teamName, 120) || 'Untitled order',
        date: isDay(o.date) ? o.date : '',
        note: str(o.note, 300),
        invoiceTotal: cents(o.invoiceTotal),
        customerPaid: cents(o.customerPaid),
        factoryCost: cents(o.factoryCost),
        factoryPaid: cents(o.factoryPaid),
        createdAt: typeof o.createdAt === 'string' ? o.createdAt : '',
        updatedAt: typeof o.updatedAt === 'string' ? o.updatedAt : '',
        archivedAt: typeof o.archivedAt === 'string' ? o.archivedAt : null,
      })),
  };
}

export type LedgerInput = { teamName: string; date: string; note: string; invoiceTotal: string; customerPaid: string; factoryCost: string; factoryPaid: string };

/** What the form sent, checked. A blank amount is zero; anything that isn't an amount is refused, never guessed. */
export function cleanLedgerInput(raw: Partial<Record<keyof LedgerInput, unknown>>):
  | { ok: true; value: Pick<LedgerOrder, 'teamName' | 'date' | 'note' | 'invoiceTotal' | 'customerPaid' | 'factoryCost' | 'factoryPaid'> }
  | { ok: false; error: string } {
  const teamName = str(raw.teamName, 120);
  if (!teamName) return { ok: false, error: 'Give the order a name (the team).' };
  if (!isDay(raw.date)) return { ok: false, error: 'Pick the date of the order.' };
  const amount = (v: unknown, label: string): number | string => {
    const s = String(v ?? '').trim();
    if (!s) return 0;
    const c = parseMoney(s);
    return c === null ? `${label} must be an amount like 1250 or 1250.50, or left blank.` : c;
  };
  const out = { teamName, date: raw.date, note: str(raw.note, 300), invoiceTotal: 0, customerPaid: 0, factoryCost: 0, factoryPaid: 0 };
  for (const [key, label] of [['invoiceTotal', 'Invoice total'], ['customerPaid', 'Customer paid'], ['factoryCost', 'Factory cost'], ['factoryPaid', 'Paid to factory']] as const) {
    const v = amount(raw[key], label);
    if (typeof v === 'string') return { ok: false, error: v };
    out[key] = v;
  }
  return { ok: true, value: out };
}

/* ------------------------------------------------------------------ *
 * One line of the list
 * ------------------------------------------------------------------ */

export interface FinanceRow {
  /** 'order' = on the dashboard; 'ledger' = an old order typed in here. */
  kind: 'order' | 'ledger';
  id: string;
  teamName: string;
  ref: string;
  /** YYYY-MM-DD, '' when unknown. */
  date: string;
  statusLabel: string;
  note: string;

  /** CAD cents. null = no price on the order yet. */
  invoice: number | null;
  /** CAD cents. null = not known (nothing typed, and the ticks don't say "paid in full"). */
  customerPaid: number | null;
  /** Where `customerPaid` came from: typed here, read from the payment ticks, or not known. */
  paidSource: 'typed' | 'ticks' | 'unknown';
  /** What the ticks say, for the line under an unknown amount: "Deposit in". */
  paidHint: string;
  /** invoice − paid, when both are known. Never below 0. */
  customerOwes: number | null;

  /** USD cents. null = no cost entered. */
  factoryCost: number | null;
  factoryShipping: number;
  factoryPaid: number;
  /** cost + shipping − paid. Negative = paid ahead. */
  factoryOwed: number;
  /** Due now under the half / full rule (dashboard orders); the whole balance for an old order. */
  factoryDueNow: number;

  /** CAD cents: invoice − factory total × rate. null without a price, a cost or a rate. */
  profit: number | null;

  /** What the job should cost at the standard rates (Settings). null for an old order: it has no build to price. */
  standard: StandardPrice | null;
  /** Who the factory cost in force came from. */
  costFrom: 'factory' | 'powerplay' | null;
  /** The last cost the factory itself entered, kept when Powerplay set its own over it. */
  factorySaid: number | null;
  /** Powerplay's cost stands as a dispute the factory hasn't answered. */
  disputed: boolean;
  /** Keenan checked the price and kept the cost as it stands. */
  kept: boolean;
  /** Ticked paid / not paid to the factory by hand; null = the money entered decides. */
  paidMark: PaidMark | null;
  /** The three customer payments, as ticked (or worked out, until he ticks). null for an old order. */
  payments: { initialDeposit: boolean; productionDeposit: boolean; finalPayment: boolean } | null;
}

export interface StandardPrice {
  lines: ExpectedLine[];
  /** USD cents, over the items that have a rate. */
  cents: number;
  /** Items with no rate set, left out of `cents`. */
  unpriced: string[];
  /** Every item on the order has a rate, and there's something to price: `cents` is the whole job. */
  complete: boolean;
  /** factory cost − standard (extra shipping aside). null with no cost. */
  diff: number | null;
}

export function standardPriceOf(o: Parameters<typeof expectedCostOf>[0], rates: FactoryRates, cost: number | null): StandardPrice {
  const x = expectedCostOf(o, rates);
  const complete = x.unpriced.length === 0 && x.cents > 0;
  return { lines: x.lines, cents: x.cents, unpriced: x.unpriced, complete, diff: cost === null ? null : cost - x.cents };
}

const toCents = (dollars: number) => Math.round(dollars * 100);

export function profitCents(invoice: number | null, factoryTotalUsd: number | null, usdToCad: number | null): number | null {
  if (invoice === null || factoryTotalUsd === null || usdToCad === null) return null;
  return invoice - Math.round(factoryTotalUsd * usdToCad);
}

/* `kept`: Keenan checked the price and kept the factory's cost as it stands. */
export function rowOfOrder(o: Order, money: JobMoney, usdToCad: number | null, rates?: FactoryRates, paidMark: PaidMark | null = null, prices: SalePrices = DEFAULT_SALE_PRICES): FinanceRow {
  // `prices`: the saved price list (the loader always passes it; the default is the standard list, for tests).
  const value = orderValueOf(o, prices);
  const invoice = value === null ? null : toCents(value);
  const state = paymentsOn(o);
  let customerPaid: number | null = null;
  let paidSource: FinanceRow['paidSource'] = 'unknown';
  if (o.customerPaid !== null && o.customerPaid !== undefined) {
    customerPaid = toCents(o.customerPaid);
    paidSource = 'typed';
  } else if (state.finalPayment && invoice !== null) {
    // Ticked (or known) paid in full: that IS an amount. A deposit tick is not — deposits vary.
    customerPaid = invoice;
    paidSource = 'ticks';
  }
  return {
    kind: 'order',
    id: o.id,
    teamName: o.teamName || 'Untitled order',
    ref: o.invoiceNumber ?? '',
    date: orderDay(o),
    statusLabel: STATUS_META[o.status].label,
    note: '',
    invoice,
    customerPaid,
    paidSource,
    paidHint: paymentLabel(state),
    customerOwes: invoice !== null && customerPaid !== null ? Math.max(0, invoice - customerPaid) : null,
    factoryCost: money.cost,
    factoryShipping: money.shipping,
    factoryPaid: money.paid,
    factoryOwed: money.balance,
    factoryDueNow: money.dueNow,
    profit: profitCents(invoice, money.cost === null ? null : money.total, usdToCad),
    standard: rates ? standardPriceOf(o, rates, money.cost) : null,
    costFrom: money.costFrom,
    factorySaid: money.factorySaid,
    disputed: money.disputed,
    kept: money.kept,
    paidMark,
    payments: { initialDeposit: state.initialDeposit, productionDeposit: state.productionDeposit, finalPayment: state.finalPayment },
  };
}

/** `potShare`: what the pot of factory payments puts on this old order (pool.ts). */
export function rowOfLedger(l: LedgerOrder, usdToCad: number | null, potShare = 0, paidMark: PaidMark | null = null): FinanceRow {
  const paid = l.factoryPaid + Math.max(0, potShare);
  const owed = l.factoryCost - paid;
  return {
    kind: 'ledger',
    id: l.id,
    teamName: l.teamName,
    ref: '',
    date: l.date,
    statusLabel: 'Old order',
    note: l.note,
    invoice: l.invoiceTotal > 0 ? l.invoiceTotal : null,
    customerPaid: l.customerPaid,
    paidSource: 'typed',
    paidHint: '',
    customerOwes: l.invoiceTotal > 0 ? Math.max(0, l.invoiceTotal - l.customerPaid) : null,
    factoryCost: l.factoryCost > 0 ? l.factoryCost : null,
    factoryShipping: 0,
    factoryPaid: paid,
    factoryOwed: owed,
    // An old order is finished: whatever is left is due.
    factoryDueNow: Math.max(0, owed),
    profit: profitCents(l.invoiceTotal > 0 ? l.invoiceTotal : null, l.factoryCost > 0 ? l.factoryCost : null, usdToCad),
    standard: null,
    costFrom: l.factoryCost > 0 ? 'powerplay' : null,
    factorySaid: null,
    disputed: false,
    kept: false,
    paidMark,
    payments: null,
  };
}

export interface FinanceTotals {
  orders: number;
  /** CAD cents. */
  invoiced: number;
  collected: number;
  customersOwe: number;
  /** USD cents. */
  factoryCost: number;
  factoryPaid: number;
  factoryOwed: number;
  factoryDueNow: number;
  /** CAD cents, over the orders where it can be worked out. */
  profit: number;
  profitOrders: number;
  /** What's missing, so a total is never mistaken for complete. */
  noInvoice: number;
  noCost: number;
  paidUnknown: number;
}

/** `potLeft`: money sent to the factory beyond every cost on record — paid ahead (all-years view only). */
export function totalsOf(rows: FinanceRow[], potLeft = 0): FinanceTotals {
  const t: FinanceTotals = {
    orders: rows.length, invoiced: 0, collected: 0, customersOwe: 0, factoryCost: 0, factoryPaid: 0, factoryOwed: 0, factoryDueNow: 0,
    profit: 0, profitOrders: 0, noInvoice: 0, noCost: 0, paidUnknown: 0,
  };
  let credit = Math.max(0, potLeft);
  for (const r of rows) {
    if (r.invoice === null) t.noInvoice += 1;
    else t.invoiced += r.invoice;
    if (r.customerPaid === null) t.paidUnknown += 1;
    else t.collected += r.customerPaid;
    t.customersOwe += r.customerOwes ?? 0;
    if (r.factoryCost === null) t.noCost += 1;
    else t.factoryCost += r.factoryCost + r.factoryShipping;
    t.factoryPaid += r.factoryPaid;
    if (r.factoryOwed >= 0) t.factoryOwed += r.factoryOwed;
    else credit += -r.factoryOwed;
    t.factoryDueNow += r.factoryDueNow;
    if (r.profit !== null) {
      t.profit += r.profit;
      t.profitOrders += 1;
    }
  }
  // Money paid ahead on one job comes off what's owed overall — same as the factory balance page.
  t.factoryPaid += Math.max(0, potLeft);
  t.factoryOwed = Math.max(0, t.factoryOwed - credit);
  t.factoryDueNow = Math.max(0, t.factoryDueNow - credit);
  return t;
}

/** The years the list covers, newest first. */
export function yearsOf(rows: FinanceRow[]): string[] {
  return [...new Set(rows.map((r) => r.date.slice(0, 4)).filter(Boolean))].sort().reverse();
}

export function inYear(rows: FinanceRow[], year: string): FinanceRow[] {
  return year === 'all' ? rows : rows.filter((r) => r.date.startsWith(year));
}

export type FinanceSort = 'newest' | 'oldest' | 'team' | 'owed_factory' | 'customer_owes' | 'invoice' | 'profit';

export function sortRows(rows: FinanceRow[], sort: FinanceSort): FinanceRow[] {
  const by: Record<FinanceSort, (a: FinanceRow, b: FinanceRow) => number> = {
    newest: (a, b) => (b.date || '0').localeCompare(a.date || '0'),
    oldest: (a, b) => (a.date || '9').localeCompare(b.date || '9'),
    team: (a, b) => a.teamName.localeCompare(b.teamName),
    owed_factory: (a, b) => b.factoryOwed - a.factoryOwed,
    customer_owes: (a, b) => (b.customerOwes ?? -1) - (a.customerOwes ?? -1),
    invoice: (a, b) => (b.invoice ?? -1) - (a.invoice ?? -1),
    profit: (a, b) => (b.profit ?? -Infinity) - (a.profit ?? -Infinity),
  };
  return [...rows].sort((a, b) => by[sort](a, b) || a.teamName.localeCompare(b.teamName));
}

const csvCell = (v: string | number) => {
  // A cell that starts like a formula is text, not a formula, when a spreadsheet opens this.
  const s = String(v);
  const safe = /^[=+\-@\t\r]/.test(s) && typeof v === 'string' ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
const dollars = (c: number | null) => (c === null ? '' : (c / 100).toFixed(2));

/** The list as a spreadsheet, for the accountant. */
export function financeCsv(rows: FinanceRow[]): string {
  const head = ['Order', 'Invoice #', 'Date', 'Status', 'Invoice total (CAD)', 'Customer paid (CAD)', 'Customer owes (CAD)', 'Factory cost (USD)', 'Extra shipping (USD)', 'Paid to factory (USD)', 'Owed to factory (USD)', 'Profit (CAD)', 'Note'];
  const lines = rows.map((r) => [
    r.teamName, r.ref, r.date, r.statusLabel, dollars(r.invoice), dollars(r.customerPaid), dollars(r.customerOwes),
    dollars(r.factoryCost), r.factoryShipping ? dollars(r.factoryShipping) : '', dollars(r.factoryPaid), dollars(r.factoryOwed), dollars(r.profit), r.note,
  ]);
  return [head, ...lines].map((l) => l.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
