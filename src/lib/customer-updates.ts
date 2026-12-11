import { repo } from '@/lib/data';
import type { Actor } from '@/lib/data/repository';
import { MONEY_STAGES, defaultPaymentKind, formatAmount, dueUpdates, nextMockupVersion, pickRecipients, recipientOf, statusAfterApproval } from '@/lib/data/customer-updates-logic';
import { everInStatus } from '@/lib/data/timeline';
import { daysBetween, today } from '@/lib/dates';
import { stagePagePaths } from '@/lib/data/stage-pages';
import { composeUpdateMail, type UpdateMailInput } from '@/lib/data/update-mail';
import { firstNameOf } from '@/lib/data/mail-layout';
import { mailConfigured, sendMail, type MailAttachment } from '@/lib/mail';
import { resolveFileUrl } from '@/lib/storage';
import { baseUrl } from '@/lib/base-url';
import { orderIncludesPantShells, orderIncludesSocks } from '@/lib/order-utils';
import { ALREADY_PAID_DETAIL, PAYMENT_KIND_LABEL, type MockupVersion } from '@/lib/types';
import type { AppSettings, ChangeLogEntry, Order, OrderAsset, PaymentKind, UpdateStage } from '@/lib/types';

/**
 * Send one stage email to the team, and remember that it went.
 *
 * Best effort, like the confirmation: a failure is a return value and a log
 * line, never a throw. The amount for a request email exists only in `opts`
 * and in the message; nothing here stores it.
 */

export interface SendUpdateOptions {
  amount?: string;
  howToPay?: string;
  /** Resend: skip the once-only check. */
  force?: boolean;
  /** Which payment `payment_received` is confirming. Defaults from the order's own status — see `defaultPaymentKind`. */
  paymentKind?: PaymentKind;
  /** "The jerseys are done" for a team that already paid: no amount, no payment ask. */
  alreadyPaid?: boolean;
  /** Which round `mockup_ready` announces. Defaults to the next one after what's been sent. */
  mockupVersion?: MockupVersion;
  /** "In production" sent late: how many days ago it went in. Defaults from the factory date. */
  productionDaysAgo?: number;
  /** Which of the order's linked addresses get this one (Keenan's ticks). Absent = all of them. */
  to?: string[];
}

/**
 * Days since the order went into production, for the "in production" email:
 * from the production start date, else the day it was sent off to the
 * factory, else 0. Never negative (a date typed in the future reads as today).
 */
export function productionDaysAgoOf(order: Pick<Order, 'productionStartDate' | 'sentToFactoryAt'>, now: string = today()): number {
  const start = order.productionStartDate || order.sentToFactoryAt;
  return start ? Math.max(0, daysBetween(start, now)) : 0;
}

/** The most recent `status_changed` entry, or null. History normally arrives
 *  newest-first already, but this re-sorts rather than trust the caller. */
function lastStatusChange(history: ChangeLogEntry[]): ChangeLogEntry | null {
  const hits = history.filter((h) => h.action === 'status_changed').sort((a, b) => b.at.localeCompare(a.at));
  return hits[0] ?? null;
}

export function mailInputFor(order: Order, history: ChangeLogEntry[], settings: AppSettings, base: string, opts: SendUpdateOptions): UpdateMailInput {
  const stagePaths = stagePagePaths(order.rosterToken);
  const gate = lastStatusChange(history);
  return {
    status: order.status,
    teamName: order.teamName,
    firstName: firstNameOf(order.contactFirstName ?? ''),
    rosterUrl: `${base}/roster/${order.rosterToken}`,
    shareUrl: `${base}/share/${order.shareToken}`,
    designUrl: `${base}${stagePaths.design}`,
    detailsUrl: `${base}${stagePaths.details}`,
    products: { socks: orderIncludesSocks(order), pantShells: orderIncludesPantShells(order) },
    amount: formatAmount(opts.amount ?? ''),
    howToPay: (opts.howToPay ?? settings.howToPay).trim(),
    estimatedFinishDate: order.estimatedFinishDate,
    trackingCode: (order.trackingCode ?? '').trim(),
    paymentReceivedFirst: everInStatus('waiting_for_payment', history, order.status),
    cameFromGate: gate?.fromValue === 'waiting_for_production_deposit' && gate?.toValue === order.status,
    productionDaysAgo: opts.productionDaysAgo ?? productionDaysAgoOf(order),
    nextAfterApproval: statusAfterApproval(order.status, history) === 'in_production' || order.status === 'in_production' ? 'production' : 'deposit',
    approvedBy: order.approvedBy ?? '',
    paymentKind: opts.paymentKind ?? defaultPaymentKind(order.status),
    mockupVersion: opts.mockupVersion ?? nextMockupVersion(order.customerEmails),
    // Filled in by sendCustomerUpdate for final_payment_requested, once the
    // attachments are actually built — this function has no asset access.
    photos: [],
    finalPaid: opts.alreadyPaid ?? false,
    googleReviewUrl: settings.googleReviewUrl.trim(),
    referralLine: settings.referralLine.trim(),
  };
}

/** How large a single finished-jersey photo attachment may be. Generous
 *  enough for a real photo; small enough that eight of them don't bounce off
 *  a mail provider's total-message-size ceiling. */
const MAX_PHOTO_BYTES = 6 * 1024 * 1024;

/** Cap on the raw bytes of the whole batch, across every photo in one email —
 *  eight photos each just under the per-photo limit would still be enough to
 *  bounce off a mail provider's total-message-size ceiling on their own. */
const MAX_TOTAL_PHOTO_BYTES = 15 * 1024 * 1024;

export interface ChosenPhoto {
  cid: string;
  name: string;
  asset: OrderAsset;
}

/** The finished-jersey photos `final_payment_requested` attaches: up to 8, in slot order. */
function chooseFinishedPhotos(assets: OrderAsset[]): ChosenPhoto[] {
  return assets
    .filter((a) => a.role === 'finished_photo')
    .sort((a, b) => a.slot - b.slot)
    .slice(0, 8)
    .map((asset, n) => ({ cid: `photo-${n + 1}`, name: asset.displayName || asset.fileName, asset }));
}

/**
 * Download the chosen photos as mail attachments. Best effort per photo: one
 * that fails to fetch, comes back over the per-photo size limit, or would
 * push the running total over `MAX_TOTAL_PHOTO_BYTES`, is skipped and logged
 * rather than thrown — a bad or oversized photo must not cost the customer
 * the whole final-payment email. The returned `photos` list only names the
 * ones that actually made it into `attachments`, so the email's photo grid
 * never points at a cid that has nothing behind it. `skipped` is the count of
 * chosen photos that didn't make it in, for any reason, so the caller can
 * tell Keenan some were left out.
 */
export async function buildPhotoAttachments(
  orderId: string,
  chosen: ChosenPhoto[],
): Promise<{ attachments: MailAttachment[]; photos: Array<{ cid: string; name: string }>; skipped: number }> {
  const attachments: MailAttachment[] = [];
  const photos: Array<{ cid: string; name: string }> = [];
  let totalBytes = 0;
  let skipped = 0;
  for (const p of chosen) {
    try {
      const url = await resolveFileUrl(p.asset.fileUrl);
      if (!url) {
        console.log(`[updates] photo skipped (no URL) for order ${orderId}: ${p.name}`);
        skipped++;
        continue;
      }
      const res = await fetch(url);
      if (!res.ok) {
        console.log(`[updates] photo skipped (HTTP ${res.status}) for order ${orderId}: ${p.name}`);
        skipped++;
        continue;
      }
      // Check the declared size before buffering the whole thing into memory —
      // a photo that's already over the limit shouldn't cost a full download
      // just to be thrown away. Some responses omit content-length, so this is
      // a fast path, not a replacement for the byte check below.
      const declaredLength = Number(res.headers.get('content-length'));
      if (Number.isFinite(declaredLength) && declaredLength > MAX_PHOTO_BYTES) {
        console.log(`[updates] photo skipped (${declaredLength} bytes, over the 6 MB limit) for order ${orderId}: ${p.name}`);
        skipped++;
        continue;
      }
      const content = Buffer.from(await res.arrayBuffer());
      if (content.byteLength > MAX_PHOTO_BYTES) {
        console.log(`[updates] photo skipped (${content.byteLength} bytes, over the 6 MB limit) for order ${orderId}: ${p.name}`);
        skipped++;
        continue;
      }
      // The running total across the whole batch, not just this one photo —
      // eight photos each just under 6 MB would otherwise sail past a mail
      // provider's own ceiling for the whole message.
      if (totalBytes + content.byteLength > MAX_TOTAL_PHOTO_BYTES) {
        console.log(`[updates] photo skipped (would push the total past the 15 MB cap) for order ${orderId}: ${p.name}`);
        skipped++;
        continue;
      }
      attachments.push({ filename: p.name, content, contentType: res.headers.get('content-type') ?? 'image/jpeg', cid: p.cid });
      photos.push({ cid: p.cid, name: p.name });
      totalBytes += content.byteLength;
    } catch (e) {
      console.log(`[updates] photo skipped (${(e as Error).message}) for order ${orderId}: ${p.name}`);
      skipped++;
    }
  }
  return { attachments, photos, skipped };
}

export async function sendCustomerUpdate(
  orderId: string,
  stage: UpdateStage,
  opts: SendUpdateOptions,
  actor: Actor,
): Promise<{ sent: true; id: string; note?: string } | { sent: false; reason: string }> {
  if (!mailConfigured()) return { sent: false, reason: 'Email is not set up on the server (SMTP_USER / SMTP_PASS).' };
  const [bundle, history] = await Promise.all([repo.getOrder(orderId), repo.getHistory(orderId)]);
  if (!bundle) return { sent: false, reason: 'Order not found.' };
  const { order, assets } = bundle;

  if (!recipientOf(order)) return { sent: false, reason: 'No customer email on this order.' };
  // The ticked addresses — only ever ones linked to this order.
  const to = opts.to ? pickRecipients(order, opts.to).join(', ') : recipientOf(order);
  if (!to) return { sent: false, reason: 'Tick at least one address to send to.' };
  if (!opts.force) {
    const due = dueUpdates(order, history).find((d) => d.stage === stage);
    if (!due) return { sent: false, reason: 'That email is not due for this order (already sent, or the order is at a different stage).' };
    if (due.blocked) return { sent: false, reason: due.blocked };
  }
  const paidAlready = stage === 'final_payment_requested' && Boolean(opts.alreadyPaid);
  if (MONEY_STAGES.has(stage) && !paidAlready && !(opts.amount ?? '').trim()) return { sent: false, reason: 'Type the amount first.' };

  const [settings, base] = await Promise.all([repo.getSettings(), baseUrl()]);
  const mailInput = mailInputFor(order, history, settings, base, opts);

  // Only the final-payment email carries photos, and only the ones that were
  // actually downloaded successfully — see buildPhotoAttachments.
  let attachments: MailAttachment[] = [];
  let skippedPhotos = 0;
  if (stage === 'final_payment_requested') {
    const built = await buildPhotoAttachments(orderId, chooseFinishedPhotos(assets));
    mailInput.photos = built.photos;
    attachments = built.attachments;
    skippedPhotos = built.skipped;
  }

  const mail = composeUpdateMail(stage, mailInput);
  const result = await sendMail({ to, ...mail, attachments });
  if (!result.sent) {
    console.error(`[updates] ${stage} NOT sent to ${to} for order ${orderId}: ${result.reason}`);
    return result;
  }
  console.log(
    `[updates] ${stage} sent to ${to} for order ${orderId} (${result.id})` +
      (skippedPhotos > 0 ? `, ${skippedPhotos} photo(s) skipped` : ''),
  );

  // The email is gone; a failure from here on must not look like it wasn't
  // sent. Recording the send and opening the link's sections are best effort —
  // log and tell the caller not to resend, rather than throw past a sent email.
  try {
    await repo.recordCustomerEmail(
      orderId,
      {
        stage,
        sentAt: new Date().toISOString(),
        to,
        messageId: result.id,
        // Never an amount — see the money rule. Just which payment this was.
        detail:
          stage === 'payment_received' ? PAYMENT_KIND_LABEL[mailInput.paymentKind]
          : stage === 'mockup_ready' ? mailInput.mockupVersion
          : paidAlready ? ALREADY_PAID_DETAIL
          : undefined,
      },
      actor,
    );

    // The two link emails promise a page that collects something. Make sure it does.
    const open = SECTIONS_OPENED_BY[stage];
    if (open) {
      await repo.updateOrder(
        orderId,
        { requestClientDetails: true, clientLinkSections: { ...order.clientLinkSections, ...open } },
        actor,
      );
    }
  } catch (e) {
    const message = (e as Error).message;
    console.error(`[updates] ${stage} sent to ${to} for order ${orderId} but not recorded: ${message}`);
    return { sent: false, reason: 'The email went out but could not be recorded. Do not resend; refresh the page and check the history.' };
  }
  return skippedPhotos > 0
    ? { ...result, note: `${skippedPhotos} photo(s) left out: too large for one email.` }
    : result;
}

/** Which client-link sections a link email switches on when it goes out. */
const SECTIONS_OPENED_BY: Partial<Record<UpdateStage, Partial<Order['clientLinkSections']>>> = {
  design_talk: { logos: true, inspiration: true },
  finalizing_details: { roster: true, personalDetails: true },
};
