import type { ChangeLogEntry, Order } from '@/lib/types';
import { timestampDay } from '@/lib/dates';
import { jobMoneyOf, MAX_CENTS } from './money';

/**
 * Money sent to the factory is ONE POT (Keenan, 2026-12-05).
 *
 * He doesn't wire a payment per order: he sends a chunk, and it comes off
 * what he owes. So a payment is not pinned to a job. Every payment goes into
 * the pot, and the pot is laid against the jobs OLDEST FIRST, each filled to
 * its full cost before the next gets a cent — worked out fresh every time a
 * page is read, never stored. Enter a cost later, or correct one, and the
 * same money re-settles by itself. Whatever the pot holds beyond every cost
 * is "paid ahead".
 *
 * WHAT COUNTS AS A JOB HERE: every order the factory has, and the old orders
 * Keenan typed on the Finances tab (they're debts to the factory too, and the
 * oldest ones). The factory's own pages read this file for each job's share
 * and the list of payments — it reads an old order's DATE, COST and nothing
 * else: never its name, its customer price or what the customer paid.
 *
 * Stored in `app_settings` row `finance-ledger`, beside those old orders
 * (`payments`). Payments recorded per job before this existed
 * (`factory_payment` history entries) still count, on the job they were
 * recorded against, ahead of the pot.
 */

export interface PoolPayment {
  id: string;
  /** USD cents. */
  cents: number;
  /** The day it was sent (YYYY-MM-DD) — so payments made before this page existed can be entered. */
  date: string;
  note: string;
  createdAt: string;
  /** Taken back off (entered by mistake). Kept, never deleted. */
  voidedAt: string | null;
}

const isDay = (v: unknown): v is string => typeof v === 'string' && /^(19|20)\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(v);
const cents = (v: unknown): number => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= MAX_CENTS ? v : 0);

/** The payments in a stored ledger, made whole. A damaged entry is dropped, never guessed at. */
export function healPayments(raw: unknown): PoolPayment[] {
  const list = (raw as { payments?: unknown } | null)?.payments;
  if (!Array.isArray(list)) return [];
  return list
    .filter((p): p is Record<string, unknown> => Boolean(p) && typeof p === 'object' && typeof (p as { id?: unknown }).id === 'string' && cents((p as { cents?: unknown }).cents) > 0)
    .map((p) => ({
      id: p.id as string,
      cents: cents(p.cents),
      date: isDay(p.date) ? p.date : '',
      note: (typeof p.note === 'string' ? p.note : '').slice(0, 120),
      createdAt: typeof p.createdAt === 'string' ? p.createdAt : '',
      voidedAt: typeof p.voidedAt === 'string' ? p.voidedAt : null,
    }));
}

/**
 * PAID MARKS (Keenan, 2026-12-11): he ticks an order paid, or not paid, by
 * hand, and that is the answer for that order whatever the pot would do.
 *   'paid'    the order is paid in full. Its cost comes out of the pot first.
 *   'unpaid'  the pot skips it, however old it is.
 *   no mark   the pot decides, oldest first, with whatever the marks left.
 * Stored beside the payments (`marks` in the same row), keyed like a PoolJob.
 */
export type PaidMark = 'paid' | 'unpaid';
export type PaidMarks = Record<string, { state: PaidMark; at: string }>;
const MARK_KEY = /^(old:)?[A-Za-z0-9_-]{1,80}$/;

export function healMarks(raw: unknown): PaidMarks {
  const marks = (raw as { marks?: unknown } | null)?.marks;
  const out: PaidMarks = {};
  if (!marks || typeof marks !== 'object' || Array.isArray(marks)) return out;
  for (const key of Object.keys(marks)) {
    const m = (marks as Record<string, unknown>)[key] as { state?: unknown; at?: unknown } | null;
    if (!MARK_KEY.test(key) || !m || (m.state !== 'paid' && m.state !== 'unpaid')) continue;
    out[key] = { state: m.state, at: typeof m.at === 'string' ? m.at : '' };
  }
  return out;
}
export const isMarkKey = (key: unknown): key is string => typeof key === 'string' && MARK_KEY.test(key);

export const livePayments = (list: PoolPayment[]) => list.filter((p) => !p.voidedAt);
export const potOf = (list: PoolPayment[]) => livePayments(list).reduce((n, p) => n + p.cents, 0);

export interface PoolJob {
  /** An order id, or `old:<id>` for an old order from the Finances tab. */
  key: string;
  /** The day it counts for (YYYY-MM-DD); '' sorts last. */
  date: string;
  /** What's still unpaid on it before the pot: cost + shipping − anything recorded against it directly. */
  need: number;
}

/**
 * Lay the pot against the jobs, oldest first. Each job is filled completely
 * before the next. Returns each job's share and what's left over.
 * A job with nothing to pay (no cost yet, or already covered) takes nothing.
 */
export function sharePot(jobs: PoolJob[], pot: number): { shares: Map<string, number>; left: number } {
  const order = [...jobs].sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999') || a.key.localeCompare(b.key));
  const shares = new Map<string, number>();
  let left = Math.max(0, Math.round(pot));
  for (const j of order) {
    if (left <= 0) break;
    const take = Math.min(left, Math.max(0, Math.round(j.need)));
    if (take > 0) {
      shares.set(j.key, take);
      left -= take;
    }
  }
  return { shares, left };
}

/** The day an order counts for: sent to the factory, else production start, else finished, else made. */
export function orderDay(o: Pick<Order, 'sentToFactoryAt' | 'productionStartDate' | 'completedAt' | 'createdAt'>): string {
  return o.sentToFactoryAt || o.productionStartDate || o.completedAt || (o.createdAt ? timestampDay(o.createdAt) : '');
}

export const oldKey = (id: string) => `old:${id}`;

/** An old order as the pot needs it: when, and how much is unpaid. Nothing else of it is read. */
function oldJobs(raw: unknown): PoolJob[] {
  const list = (raw as { orders?: unknown } | null)?.orders;
  if (!Array.isArray(list)) return [];
  return list
    .filter((o): o is Record<string, unknown> => Boolean(o) && typeof o === 'object' && typeof (o as { id?: unknown }).id === 'string' && !(o as { archivedAt?: unknown }).archivedAt)
    .map((o) => ({ key: oldKey(o.id as string), date: isDay(o.date) ? o.date : '', need: Math.max(0, cents(o.factoryCost) - cents(o.factoryPaid)) }));
}

export interface PoolState {
  /** Each job's share of the pot (order id, or `old:<id>`). */
  shares: Map<string, number>;
  /** In the pot beyond every cost: paid ahead. */
  left: number;
  pot: number;
  payments: PoolPayment[];
  /** The orders Keenan ticked paid / not paid himself. */
  marks: Map<string, PaidMark>;
  /** What the orders ticked paid add up to. */
  markedPaid: number;
  /** Ticked paid for more than has been entered as sent: the difference. 0 when the pot covers the ticks. */
  short: number;
}

/** Pure: the pot laid out, from the orders, their money history and the stored ledger. */
export function poolStateOf(
  orders: Array<Pick<Order, 'id' | 'sentToFactoryAt' | 'productionStartDate' | 'completedAt' | 'createdAt'>>,
  history: ChangeLogEntry[],
  rawLedger: unknown,
): PoolState {
  const payments = healPayments(rawLedger);
  const pot = potOf(payments);
  const jobs: PoolJob[] = orders.map((o) => {
    // `finished` only decides what's DUE, which the pot doesn't read.
    const m = jobMoneyOf(history.filter((h) => h.orderId === o.id), false);
    return { key: o.id, date: orderDay(o), need: Math.max(0, m.balance) };
  });
  const stored = healMarks(rawLedger);
  const marks = new Map<string, PaidMark>();
  const all = [...jobs, ...oldJobs(rawLedger)];
  for (const j of all) if (stored[j.key]) marks.set(j.key, stored[j.key].state);
  // Ticked paid: paid in full, out of the pot before anything else. Ticked not paid: the pot passes it by.
  const ticked = all.filter((j) => marks.get(j.key) === 'paid');
  const markedPaid = ticked.reduce((n, j) => n + Math.max(0, j.need), 0);
  const { shares, left } = sharePot(all.filter((j) => !marks.has(j.key)), Math.max(0, pot - markedPaid));
  for (const j of ticked) if (j.need > 0) shares.set(j.key, j.need);
  return { shares, left, pot, payments, marks, markedPaid, short: Math.max(0, markedPaid - pot) };
}
