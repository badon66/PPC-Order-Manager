'use server';

import { revalidatePath } from 'next/cache';
import { currentActor, requireRole } from '@/lib/auth';
import { sendCustomerUpdate } from '@/lib/customer-updates';
import { repo } from '@/lib/data';
import { cleanExtraEmails, isEmail } from '@/lib/data/customer-updates-logic';
import { MOCKUP_VERSIONS, PAYMENT_KINDS, UPDATE_STAGES, type MockupVersion, type PaymentKind, type UpdateStage } from '@/lib/types';

export async function sendUpdateAction(
  orderId: string,
  stage: UpdateStage,
  input: { amount?: string; howToPay?: string; force?: boolean; paymentKind?: PaymentKind; alreadyPaid?: boolean; mockupVersion?: MockupVersion; productionDaysAgo?: number; to?: string[] },
): Promise<{ ok: boolean; error?: string; note?: string }> {
  await requireRole('staff');
  const actor = await currentActor();
  try {
    if (!(UPDATE_STAGES as readonly string[]).includes(stage)) return { ok: false, error: 'Unknown email' };
    if (input.paymentKind !== undefined && !(PAYMENT_KINDS as readonly string[]).includes(input.paymentKind)) {
      return { ok: false, error: 'Unknown payment kind' };
    }
    if (input.mockupVersion !== undefined && !(MOCKUP_VERSIONS as readonly string[]).includes(input.mockupVersion)) {
      return { ok: false, error: 'Unknown mockup version' };
    }
    if (
      input.productionDaysAgo !== undefined &&
      !(Number.isInteger(input.productionDaysAgo) && input.productionDaysAgo >= 0 && input.productionDaysAgo <= 120)
    ) {
      return { ok: false, error: 'Days in production has to be a whole number from 0 to 120' };
    }
    const to = Array.isArray(input.to) ? input.to.filter((t): t is string => typeof t === 'string').slice(0, 20) : undefined;
    const r = await sendCustomerUpdate(orderId, stage, { ...input, to, alreadyPaid: input.alreadyPaid === true }, actor);
    revalidatePath(`/orders/${orderId}`);
    revalidatePath(`/orders/${orderId}/history`);
    return r.sent ? { ok: true, note: r.note } : { ok: false, error: r.reason };
  } catch (e) {
    console.error(`[updates] sendUpdateAction failed for ${orderId}/${stage}: ${(e as Error).message}`);
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * The extra addresses linked to an order (besides the contact's own). The
 * whole list is sent each time; it is cleaned here — real addresses, no
 * repeats, capped — so nothing else can be stored.
 */
export async function setOrderExtraEmails(orderId: string, emails: string[]): Promise<{ ok: boolean; error?: string; rejected?: string[] }> {
  await requireRole('staff');
  const actor = await currentActor();
  const order = await repo.getOrderRow(orderId);
  if (!order) return { ok: false, error: 'Order not found.' };
  const asked = (Array.isArray(emails) ? emails : []).map((e) => String(e ?? '').trim()).filter(Boolean);
  const clean = cleanExtraEmails(asked, order.contactEmail ?? '');
  const rejected = asked.filter((a) => !isEmail(a));
  if (rejected.length) return { ok: false, error: `That doesn't look like an email address: ${rejected[0]}`, rejected };
  await repo.updateOrder(orderId, { extraEmails: clean }, actor);
  revalidatePath(`/orders/${orderId}`);
  return { ok: true };
}
