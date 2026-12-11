'use server';

import { revalidatePath } from 'next/cache';
import { repo } from '@/lib/data';
import { logEntry } from '@/lib/data/logic';
import { currentActor, requireRole } from '@/lib/auth';
import { newId } from '@/lib/order-utils';
import { POWERPLAY_COST } from '@/lib/factory/changes';
import { jobMoneyOf, MONEY_ACTIONS, parseMoney, usd } from '@/lib/factory/money';
import { isFactoryJob } from '@/lib/factory/steps';
import { cleanLedgerInput, healLedger, type LedgerInput } from '@/lib/finance';
import { isCalendarDate, today } from '@/lib/dates';
import type { Order } from '@/lib/types';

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
  ledger.payments.push({ id: paymentId, cents, date, note, createdAt: new Date().toISOString(), voidedAt: null });
  await repo.saveFinanceLedger(ledger);
  refresh();
  revalidatePath('/orders');
  revalidatePath('/factory');
  return { ok: true, summary: `Recorded ${usd(cents)} USD. It comes off your oldest unpaid order first.` };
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
