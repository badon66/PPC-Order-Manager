'use server';

import { revalidatePath } from 'next/cache';
import { repo } from '@/lib/data';
import { logEntry } from '@/lib/data/logic';
import { currentActor, requireRole } from '@/lib/auth';
import { newId } from '@/lib/order-utils';
import { expectedCostOf, jobMoneyOf, MONEY_ACTIONS, parseMoney, DISPUTE_REASON_MAX, POWERPLAY_COST, POWERPLAY_DISPUTE, POWERPLAY_KEEP, usd } from '@/lib/factory/money';
import { isMarkKey } from '@/lib/factory/pool';
import { paymentsOn, withPayment } from '@/lib/payments';
import { isFactoryJob } from '@/lib/factory/steps';
import { cleanLedgerInput, healLedger, type LedgerInput } from '@/lib/finance';
import { isCalendarDate, today } from '@/lib/dates';
import { PAYMENT_KINDS, type Order, type PaymentKind } from '@/lib/types';

/**
 * What Keenan can change from the Finances tab. Admin only.
 *
 * On a dashboard order: the invoice total and what the customer has paid (two
 * fields on the order, saved through the normal `updateOrder`, so they're
 * logged), and the factory's cost (history entries, exactly like the ones the
 * factory writes — lib/factory/money.ts — marked as typed by Powerplay so the
 * factory is told). Payments to the factory go through `recordFactoryPayment`.
 *
 * An old order typed in here lives in the finance ledger, not the orders
 * table: it never appears on the board, the queue or the factory's dashboard.
 */

type Result = { ok: true } | { ok: false; error: string };

function refresh() {
  revalidatePath('/finances');
  revalidatePath('/balance');
}

/** '' → null (not set); otherwise dollars, to the cent. */
function dollarsOrNull(raw: string, label: string): { ok: true; value: number | null } | { ok: false; error: string } {
  const s = String(raw ?? '').trim();
  if (!s) return { ok: true, value: null };
  const cents = parseMoney(s);
  if (cents === null) return { ok: false, error: `${label} must be an amount like 1250 or 1250.50, or left blank.` };
  return { ok: true, value: cents / 100 };
}

/**
 * Save one order's line. Only the fields named in `changed` are touched, so a
 * box that wasn't edited can never overwrite what's stored.
 */
export async function saveFinanceOrder(
  orderId: string,
  changed: Partial<Record<'invoice' | 'customerPaid' | 'factoryCost' | 'factoryShipping', string>>,
): Promise<Result> {
  await requireRole('staff');
  const actor = await currentActor();
  const order = await repo.getOrderRow(String(orderId ?? ''));
  if (!order || order.deletedAt) return { ok: false, error: 'That order was not found. Reload the page.' };

  // Check everything before writing anything: one bad box saves nothing.
  const patch: Partial<Order> = {};
  if (changed.invoice !== undefined) {
    const v = dollarsOrNull(changed.invoice, 'Invoice total');
    if (!v.ok) return v;
    patch.orderValue = v.value;
  }
  if (changed.customerPaid !== undefined) {
    const v = dollarsOrNull(changed.customerPaid, 'Customer paid');
    if (!v.ok) return v;
    patch.customerPaid = v.value;
  }
  const entries = [];
  if (changed.factoryCost !== undefined || changed.factoryShipping !== undefined) {
    if (!isFactoryJob(order)) return { ok: false, error: 'This order has not gone to the factory, so it has no factory cost.' };
    const now = jobMoneyOf(await repo.historyByActions([order.id], MONEY_ACTIONS), false);
    if (changed.factoryCost !== undefined) {
      const cost = parseMoney(changed.factoryCost);
      if (cost === null || cost <= 0) return { ok: false, error: 'Factory cost must be an amount in US dollars, like 1250 or 1250.50.' };
      if (cost !== now.cost) {
        entries.push(logEntry({
          orderId: order.id, action: 'factory_cost', field: POWERPLAY_COST,
          fromValue: now.cost === null ? '' : String(now.cost), toValue: String(cost),
          summary: now.cost === null ? `Set the factory's cost: ${usd(cost)} USD` : `Changed the factory's cost: ${usd(now.cost)} → ${usd(cost)} USD`,
          actorEmail: actor.email, actorName: actor.name,
        }));
      }
    }
    if (changed.factoryShipping !== undefined) {
      const ship = changed.factoryShipping.trim() === '' ? 0 : parseMoney(changed.factoryShipping);
      if (ship === null) return { ok: false, error: 'Extra shipping must be an amount in US dollars, or left blank.' };
      if (ship !== now.shipping) {
        entries.push(logEntry({
          orderId: order.id, action: 'factory_shipping', field: POWERPLAY_COST,
          fromValue: String(now.shipping), toValue: String(ship),
          summary: ship > 0 ? `Set the factory's extra shipping: ${usd(ship)} USD` : "Removed the factory's extra shipping",
          actorEmail: actor.email, actorName: actor.name,
        }));
      }
    }
  }

  if (Object.keys(patch).length > 0) await repo.updateOrder(order.id, patch, actor);
  if (entries.length > 0) await repo.appendLog(entries);
  refresh();
  revalidatePath(`/orders/${order.id}`);
  revalidatePath('/orders');
  revalidatePath('/factory');
  revalidatePath(`/factory/jobs/${order.id}`);
  return { ok: true };
}

/** Add an old order (id null), or change one. */
export async function saveLedgerOrder(id: string | null, input: Partial<LedgerInput>): Promise<Result> {
  await requireRole('staff');
  const clean = cleanLedgerInput(input);
  if (!clean.ok) return clean;
  const ledger = healLedger(await repo.getFinanceLedger());
  const now = new Date().toISOString();
  if (id) {
    const row = ledger.orders.find((o) => o.id === id);
    if (!row) return { ok: false, error: 'That order was not found. Reload the page.' };
    Object.assign(row, clean.value, { updatedAt: now });
  } else {
    if (ledger.orders.length >= 2000) return { ok: false, error: 'The list of old orders is full.' };
    ledger.orders.push({ id: newId(), ...clean.value, createdAt: now, updatedAt: now, archivedAt: null });
  }
  await repo.saveFinanceLedger(ledger);
  refresh();
  return { ok: true };
}

/** Put an old order aside (or bring it back). Never deleted; it stops counting in the totals while archived. */
export async function setLedgerOrderArchived(id: string, archived: boolean): Promise<Result> {
  await requireRole('staff');
  const ledger = healLedger(await repo.getFinanceLedger());
  const row = ledger.orders.find((o) => o.id === id);
  if (!row) return { ok: false, error: 'That order was not found. Reload the page.' };
  row.archivedAt = archived ? new Date().toISOString() : null;
  await repo.saveFinanceLedger(ledger);
  refresh();
  return { ok: true };
}

/**
 * "I sent the factory money" — a chunk, not tied to an order. It goes into
 * the one pot and comes off the oldest order first (lib/factory/pool.ts).
 * `paymentId` is made in the browser when the form opens, and a payment with
 * that id is stored once: a double press or a retry can't pay twice. Any
 * amount is accepted — more than is owed simply shows as paid ahead.
 */
export async function recordPoolPayment(
  paymentId: string,
  amountRaw: string,
  dateRaw: string,
  noteRaw = '',
  /** Lines ticked on the list: marked paid with this payment (order ids, or `old:<id>`). */
  paidKeys: string[] = [],
): Promise<{ ok: true; summary: string } | { ok: false; error: string }> {
  await requireRole('staff');
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(String(paymentId ?? ''))) return { ok: false, error: 'Reload the page and try again.' };
  const cents = parseMoney(amountRaw);
  if (cents === null || cents <= 0) return { ok: false, error: 'Enter the amount in US dollars, like 1500 or 1500.50.' };
  const date = String(dateRaw ?? '').trim() || today();
  if (!isCalendarDate(date) || !/^20\d\d-/.test(date) || date > today()) return { ok: false, error: 'Pick the day you sent it (today or earlier).' };
  const note = String(noteRaw ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);

  const ledger = healLedger(await repo.getFinanceLedger());
  if (ledger.payments.some((p) => p.id === paymentId)) return { ok: true, summary: 'Already recorded.' };
  if (ledger.payments.length >= 5000) return { ok: false, error: 'The list of payments is full.' };
  const at = new Date().toISOString();
  ledger.payments.push({ id: paymentId, cents, date, note, createdAt: at, voidedAt: null });
  const keys = (Array.isArray(paidKeys) ? paidKeys : []).filter(isMarkKey).slice(0, 500);
  for (const key of keys) ledger.marks[key] = { state: 'paid', at };
  await repo.saveFinanceLedger(ledger);
  refresh();
  revalidatePath('/orders');
  revalidatePath('/factory');
  return {
    ok: true,
    summary: keys.length
      ? `Recorded ${usd(cents)} USD and ticked ${keys.length} order${keys.length === 1 ? '' : 's'} paid.`
      : `Recorded ${usd(cents)} USD. It comes off your oldest unpaid order first, unless you tick orders yourself.`,
  };
}

/** Take a payment back out of the pot (entered by mistake), or put it back. Kept either way, with the time. */
export async function setPoolPaymentVoided(paymentId: string, voided: boolean): Promise<Result> {
  await requireRole('staff');
  const ledger = healLedger(await repo.getFinanceLedger());
  const p = ledger.payments.find((x) => x.id === paymentId);
  if (!p) return { ok: false, error: 'That payment was not found. Reload the page.' };
  p.voidedAt = voided ? new Date().toISOString() : null;
  await repo.saveFinanceLedger(ledger);
  refresh();
  revalidatePath('/orders');
  revalidatePath('/factory');
  return { ok: true };
}

/**
 * Set the factory's cost for a job from the price check (Keenan, 2026-12-12).
 *   'dispute'  the factory entered a different number: Keenan's replaces it
 *              and the factory is TOLD — both numbers on its job page, a line
 *              in its To do — and can answer by entering its cost again.
 *   'quiet'    the number just changes; the factory is not told.
 * Either way the factory's own entry stays in the history ("the factory said
 * $X"), so nothing it entered is lost. The latest entry is the cost in force.
 */
export async function setCostFromCheck(orderId: string, amountRaw: string, mode: 'dispute' | 'quiet' | 'keep', reasonRaw = ''): Promise<Result> {
  await requireRole('staff');
  const actor = await currentActor();
  const order = await repo.getOrderRow(String(orderId ?? ''));
  if (!order || order.deletedAt || !isFactoryJob(order)) return { ok: false, error: 'That order was not found. Reload the page.' };
  if (mode !== 'dispute' && mode !== 'quiet' && mode !== 'keep') return { ok: false, error: 'Choose how to set it.' };
  const now = jobMoneyOf(await repo.historyByActions([order.id], MONEY_ACTIONS), false);
  if (mode === 'keep') {
    // "Keep it how it is": the cost is not touched and the factory is told nothing — only the flag goes.
    if (now.cost === null) return { ok: false, error: 'There is no cost on this order to keep yet.' };
    if (now.kept) return { ok: true };
    await repo.appendLog([
      logEntry({
        orderId: order.id, action: 'factory_cost', field: POWERPLAY_KEEP, fromValue: String(now.cost), toValue: String(now.cost),
        summary: `Checked the price and kept the factory's cost as it is: ${usd(now.cost)} USD`,
        actorEmail: actor.email, actorName: actor.name,
      }),
    ]);
    refresh();
    return { ok: true };
  }
  const cost = parseMoney(amountRaw);
  if (cost === null || cost <= 0) return { ok: false, error: 'The price must be an amount in US dollars, like 1250 or 1250.50.' };
  const reason = mode === 'dispute' ? String(reasonRaw ?? '').replace(/\s+/g, ' ').trim().slice(0, DISPUTE_REASON_MAX) : '';
  if (mode === 'dispute' && now.factorySaid === null) return { ok: false, error: 'The factory has not entered a cost on this job, so there is nothing to dispute. Set the price instead.' };
  // Same number, same standing: nothing to write. (A dispute over an identical quiet number still gets recorded.)
  if (now.cost === cost && (mode === 'quiet' || (now.disputed && now.disputeReason === reason))) return { ok: true };
  await repo.appendLog([
    logEntry({
      orderId: order.id, action: 'factory_cost', field: mode === 'dispute' ? POWERPLAY_DISPUTE : POWERPLAY_COST,
      // For a dispute, "from" is what the FACTORY said — that is the number being disputed.
      fromValue: mode === 'dispute' ? String(now.factorySaid) : now.cost === null ? '' : String(now.cost),
      toValue: String(cost),
      summary: mode === 'dispute'
        ? `Disputed the factory's cost: they entered ${usd(now.factorySaid!)}, set to ${usd(cost)} USD${reason ? ` — “${reason}”` : ''}`
        : now.cost === null ? `Set the factory's cost: ${usd(cost)} USD` : `Changed the factory's cost: ${usd(now.cost)} → ${usd(cost)} USD`,
      ...(reason ? { reason } : {}),
      actorEmail: actor.email, actorName: actor.name,
    }),
  ]);
  refresh();
  for (const path of [`/orders/${order.id}`, '/orders', '/factory', `/factory/jobs/${order.id}`]) revalidatePath(path);
  return { ok: true };
}

/**
 * Put the standard price on every job that has NO cost yet — the first pass
 * over the books. Only jobs whose every item has a rate; never one the
 * factory (or Keenan) already has a number on. Quiet: nothing is flagged.
 */
export async function fillStandardCosts(): Promise<{ ok: true; filled: number; skipped: number } | { ok: false; error: string }> {
  await requireRole('staff');
  const actor = await currentActor();
  const [all, settings] = await Promise.all([repo.listOrders({ status: 'all', includeCompleted: true }), repo.getSettings()]);
  const orders = all.filter(isFactoryJob);
  const history = orders.length ? await repo.historyByActions(orders.map((o) => o.id), MONEY_ACTIONS) : [];
  const entries = [];
  let skipped = 0;
  for (const o of orders) {
    if (jobMoneyOf(history.filter((h) => h.orderId === o.id), false).cost !== null) continue;
    const x = expectedCostOf(o, settings.factoryRates);
    if (x.unpriced.length > 0 || x.cents <= 0) {
      skipped += 1;
      continue;
    }
    entries.push(logEntry({
      orderId: o.id, action: 'factory_cost', field: POWERPLAY_COST, fromValue: '', toValue: String(x.cents),
      summary: `Set the factory's cost to the standard price: ${usd(x.cents)} USD`,
      actorEmail: actor.email, actorName: actor.name,
    }));
  }
  if (entries.length) await repo.appendLog(entries);
  refresh();
  revalidatePath('/orders');
  revalidatePath('/factory');
  return { ok: true, filled: entries.length, skipped };
}

/**
 * Tick orders paid / not paid to the factory by hand — or hand them back to
 * the money entered (`null`). His tick is the answer for that order; the pot
 * works around it (lib/factory/pool.ts).
 */
export async function setFactoryPaidMark(keys: string[], state: 'paid' | 'unpaid' | null): Promise<Result> {
  await requireRole('staff');
  if (state !== 'paid' && state !== 'unpaid' && state !== null) return { ok: false, error: 'Reload the page and try again.' };
  const list = (Array.isArray(keys) ? keys : []).filter(isMarkKey).slice(0, 500);
  if (list.length === 0) return { ok: false, error: 'Tick at least one order first.' };
  const ledger = healLedger(await repo.getFinanceLedger());
  const at = new Date().toISOString();
  for (const key of list) {
    if (state === null) delete ledger.marks[key];
    else ledger.marks[key] = { state, at };
  }
  await repo.saveFinanceLedger(ledger);
  refresh();
  revalidatePath('/orders');
  revalidatePath('/factory');
  return { ok: true };
}

/** One of the three customer payments, ticked on or off from the Finances line. */
export async function setCustomerPayment(orderId: string, kind: PaymentKind, on: boolean): Promise<Result> {
  await requireRole('staff');
  const actor = await currentActor();
  if (!PAYMENT_KINDS.includes(kind)) return { ok: false, error: 'Reload the page and try again.' };
  const order = await repo.getOrderRow(String(orderId ?? ''));
  if (!order || order.deletedAt) return { ok: false, error: 'That order was not found. Reload the page.' };
  // Start from what the line shows (ticked, or worked out until now), so the first click changes one box only.
  const state = paymentsOn(order);
  const have = new Set<PaymentKind>();
  if (state.initialDeposit) have.add('initial_deposit');
  if (state.productionDeposit) have.add('production_deposit');
  if (state.finalPayment) have.add('final_payment');
  try {
    // In order: ticking one ticks the ones before it, unticking one unticks the ones after (withPayment).
    await repo.updateOrder(order.id, { paymentsReceived: withPayment([...have], kind, on) }, actor);
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  refresh();
  revalidatePath('/orders');
  return { ok: true };
}
