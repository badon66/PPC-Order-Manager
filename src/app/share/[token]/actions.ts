'use server';

import { headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { repo } from '@/lib/data';
import { APPROVAL_STATEMENT, ROSTER_VERIFICATION_STATEMENT, TERMS_URL } from '@/lib/constants';
import { today } from '@/lib/dates';
import type { ApprovalRecord } from '@/lib/types';
import { statusAfterApproval } from '@/lib/data/customer-updates-logic';
import { sendCustomerUpdate } from '@/lib/customer-updates';
import { rosterVerificationOf } from '@/lib/roster-versions';
import { cleanSubmission } from '@/lib/data/submission-logic';
import { CLIENT_SHIPPED_MESSAGE, clientDetailsLocked, isClientLockedError, logEntry } from '@/lib/data/logic';
import { FLAG_NOTE_MAX } from '@/lib/final-photos';
import { notifyKeenanFinalPhotos } from '@/lib/final-photos-mail';
import type { SubmittedContact } from '@/lib/types';

/**
 * Contact and shipping details, sent from the share sheet when the order is
 * missing them. No session — the share token is the credential, as for the
 * sign-off. It writes nothing onto the order: it's a client submission
 * (personal details only), staged for Keenan to accept like the form's.
 */
export async function sendShippingDetails(
  token: string,
  contact: SubmittedContact,
): Promise<{ ok: boolean; error?: string }> {
  const view = await repo.getByShareToken(token);
  if (!view) return { ok: false, error: 'This link is no longer active.' };
  if (clientDetailsLocked(view.status)) return { ok: false, error: CLIENT_SHIPPED_MESSAGE };

  const details = { logos: false, inspiration: false, roster: false, personalDetails: true };
  const cleaned = cleanSubmission(
    { sections: details, includesSocks: false, includesPantShells: false, extraJerseys: 0 },
    { players: [], logos: [], inspiration: [], contact, confirmed: true },
  );
  if (!cleaned.ok) return { ok: false, error: 'Fill in your details before sending.' };

  try {
    await repo.submitClientDetailsByShareToken(token, cleaned.value);
  } catch (e) {
    if (isClientLockedError(e)) return { ok: false, error: e.message };
    throw e;
  }
  revalidatePath(`/share/${token}`);
  return { ok: true };
}

/**
 * Record a customer's sign-off.
 *
 * No session — the share token is the credential, same as every other public
 * page here. What that buys is limited and worth being honest about: it proves
 * whoever approved had the link, not who they are. The typed name and the
 * captured origin are there so a disagreement later has something to look at,
 * not because they constitute identity.
 *
 * Everything the browser checked is checked again here. A disabled button is a
 * courtesy to the person; it is not a control.
 */
/**
 * A drawn signature, as a PNG data URL, capped.
 *
 * The cap is abuse defence, not a quality bar: this string is stored on the
 * order row, and that row is read whole whenever the orders list loads. The
 * pad downscales before it exports, so a real signature lands far below this.
 */
const SIGNATURE_PREFIX = 'data:image/png;base64,';
const SIGNATURE_MAX_CHARS = 250_000;

export async function approveOrder(
  token: string,
  input: { signedName: string; termsAccepted: boolean; rosterChecked: boolean; signatureDataUrl: string },
): Promise<{ ok: boolean; error?: string }> {
  /*
   * Either public token can sign.
   *
   * A team that was only ever sent the roster form link would otherwise have
   * no way to approve — and "which link did I send them" is not a thing worth
   * remembering. Both tokens are equally unguessable and equally per-order, so
   * accepting both costs nothing and removes a dead end.
   */
  const view =
    (await repo.getByShareToken(token)) ??
    (await (async () => {
      const link = await repo.getByRosterToken(token);
      return link ? await repo.getByShareToken(link.shareToken) : null;
    })());

  if (!view) return { ok: false, error: 'This link is no longer active.' };

  if (!view.requestApproval) {
    return { ok: false, error: 'This order is not open for approval right now.' };
  }

  /*
   * Approving twice is refused rather than overwritten.
   *
   * The first signature is the one that was given against what was on screen
   * at the time. A second one, taken after an edit, would silently replace the
   * record of the first — which is the one moment this whole feature exists to
   * preserve.
   */
  if (view.approvedDate || view.approvalRecord) {
    return { ok: false, error: 'This order has already been approved.' };
  }

  /*
   * The roster has to be in, and checked, before anything is signed: it's
   * where a wrong jersey comes from. Read from the full order here — which
   * roster is in use, and a fingerprint of what it prints — so a change after
   * this moment shows up on Keenan's order page.
   */
  const bundle = await repo.getOrder(view.orderId);
  if (!bundle || bundle.roster.length === 0) {
    return { ok: false, error: "The roster isn't on the order yet — it has to be in before the order can be approved." };
  }
  if (!input.rosterChecked) {
    return { ok: false, error: "Please tick the box to say you've checked the roster." };
  }

  if (!input.termsAccepted) {
    return { ok: false, error: 'Please accept the terms and conditions first.' };
  }

  const signedName = input.signedName.trim().slice(0, 120);
  if (signedName.length < 2) {
    return { ok: false, error: 'Please print your name under the signature.' };
  }

  /*
   * The drawn mark is required, not optional.
   *
   * This is the whole point of the change: a typed name is something anybody
   * can produce for anybody. Checked here as well as in the browser, because
   * the browser is not where the rule lives.
   */
  const signatureDataUrl = input.signatureDataUrl ?? '';
  if (!signatureDataUrl.startsWith(SIGNATURE_PREFIX) || signatureDataUrl.length < 200) {
    return { ok: false, error: 'Please sign in the box before approving.' };
  }
  if (signatureDataUrl.length > SIGNATURE_MAX_CHARS) {
    return { ok: false, error: 'That signature is too large to store. Clear it and sign again.' };
  }

  const h = await headers();
  const record: ApprovalRecord = {
    signedName,
    signatureDataUrl,
    signedAt: new Date().toISOString(),
    termsAccepted: true,
    termsUrl: TERMS_URL,
    // Copied in, not referenced: if the wording is ever changed, this approval
    // still says what it was signed against.
    statement: APPROVAL_STATEMENT,
    ipAddress: (h.get('x-forwarded-for') ?? '').split(',')[0].trim(),
    userAgent: (h.get('user-agent') ?? '').slice(0, 300),
    roster: rosterVerificationOf(bundle.order, bundle.roster, bundle.rosters, ROSTER_VERIFICATION_STATEMENT),
  };

  const client = { email: 'client', name: signedName || view.teamName || 'Client' };
  await repo.updateOrder(
    view.orderId,
    {
      approvedBy: signedName,
      // A calendar date for display, alongside the exact instant on the record.
      approvedDate: today(),
      approvalRecord: record,
    },
    client,
  );

  /*
   * A signature is the go-ahead. Into production if the pre-production deposit
   * is already in, otherwise to the deposit gate; Keenan then sends the deposit
   * email from the panel. Best effort from here: the signature is saved.
   */
  const system = { email: 'system', name: 'Approval' };
  try {
    const history = await repo.getHistory(view.orderId);
    const next = statusAfterApproval(view.status, history);
    if (next) await repo.updateOrder(view.orderId, { status: next }, system);
    const r = await sendCustomerUpdate(view.orderId, 'approval_confirmed', {}, system);
    if (!r.sent) console.warn(`[updates] approval receipt not sent for ${view.orderId}: ${r.reason}`);
  } catch (e) {
    console.error(`[updates] after approval of ${view.orderId}: ${(e as Error).message}`);
  }

  revalidatePath(`/share/${token}`);
  revalidatePath(`/roster/${token}`);
  revalidatePath(`/orders/${view.orderId}`);
  return { ok: true };
}

/**
 * The customer's answer to their finished photos: approve, or flag a problem
 * with a note. The share token is the credential, as for the sign-off. It
 * must name the submission that's CURRENT (photos re-sent since the page was
 * opened → reload), and only the first answer counts. Appends to history and
 * emails Keenan; it changes nothing on the order.
 */
export async function answerFinalPhotos(
  token: string,
  submissionId: string,
  answer: 'approve' | 'flag',
  noteRaw = '',
): Promise<{ ok: boolean; error?: string }> {
  const view = await repo.getByShareToken(String(token ?? ''));
  if (!view) return { ok: false, error: 'This link is no longer active.' };
  const photos = view.finalPhotos;
  if (!photos) return { ok: false, error: 'There are no finished photos to answer yet.' };
  if (photos.submissionId !== submissionId) return { ok: false, error: 'The photos were updated. Reload the page and look again.' };
  if (photos.answer) return { ok: false, error: 'You have already answered. Reload the page.' };
  if (answer !== 'approve' && answer !== 'flag') return { ok: false, error: 'Choose approve, or tell us what looks wrong.' };
  const note = String(noteRaw ?? '').trim().slice(0, FLAG_NOTE_MAX);
  if (answer === 'flag' && !note) return { ok: false, error: 'Tell us what looks wrong first.' };

  await repo.appendLog([
    logEntry({
      orderId: view.orderId,
      action: answer === 'approve' ? 'final_photos_approved' : 'final_photos_flagged',
      field: submissionId,
      fromValue: answer === 'flag' ? note : '',
      summary: answer === 'approve' ? 'Customer approved the finished photos' : `Customer flagged a problem with the finished photos: ${note}`,
      actorEmail: '',
      actorName: 'Team (order sheet)',
    }),
  ]);
  await notifyKeenanFinalPhotos(
    view.orderId, view.teamName,
    answer === 'approve' ? 'the customer APPROVED the finished photos — the factory can ship' : 'the customer FLAGGED A PROBLEM with the finished photos — shipping is on hold',
    answer === 'flag' ? note : '',
  );
  for (const path of [`/share/${token}`, `/orders/${view.orderId}`, '/orders', '/factory', `/factory/jobs/${view.orderId}`]) revalidatePath(path);
  return { ok: true };
}
