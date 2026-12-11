'use server';

import { revalidatePath } from 'next/cache';
import { after } from 'next/server';
import { proposeForNote } from '@/lib/note-ai';
import { repo } from '@/lib/data';
import { logEntry, pageNoteEntry } from '@/lib/data/logic';
import { isCalendarDate } from '@/lib/dates';
import { requireFactory } from '@/lib/factory/auth';
import { notifyFactoryMove } from '@/lib/factory/notify';
import {
  FACTORY_STEP_LABEL, factoryStateOf, FACTORY_ACTIONS, isFactoryJob, isFactoryStep, orderPatchOnApproval, planStepChange,
} from '@/lib/factory/steps';
import { jobMoneyOf, MONEY_ACTIONS, parseMoney, usd } from '@/lib/factory/money';
import { FINAL_PHOTO_ACTIONS, canShip, finalPhotosOf, photoProgressOf, photoSlotsOf, photosBySlot, shipBlockedReason } from '@/lib/final-photos';
import { notifyKeenanFinalPhotos, sendFinalPhotosToCustomer } from '@/lib/final-photos-mail';
import { STORED_FILE } from '@/lib/data/submission-logic';
import { today } from '@/lib/dates';
import { NOTE_MAX_PER_SHEET, cleanNoteInput, type PageNote } from '@/lib/page-notes';
import { FEED_ACTIONS, changesFor } from '@/lib/factory/changes';
import { notifyNewNote } from '@/lib/note-notify';

/**
 * Everything the factory can DO. Each action:
 *   1. checks the factory passcode's cookie again (the proxy guards pages; an
 *      action can be POSTed to directly);
 *   2. loads the order and refuses unless it's a job the factory may see;
 *   3. appends to the history — never writes the order row. What the factory
 *      does can't overwrite a field of Keenan's or collide with his autosave.
 */

type Result = { ok: true } | { ok: false; error: string };

async function jobFor(orderId: string) {
  const order = await repo.getOrderRow(String(orderId ?? ''));
  return order && isFactoryJob(order) ? order : null;
}

const NOT_A_JOB = "That job isn't on your dashboard any more. Go back to the list.";

const cleanTracking = (raw: unknown) => String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);

export async function setFactoryStep(orderId: string, step: string, trackingRaw = '', trackingLater = false): Promise<Result> {
  const actor = await requireFactory();
  if (!isFactoryStep(step)) return { ok: false, error: 'Unknown step.' };
  const order = await jobFor(orderId);
  if (!order) return { ok: false, error: NOT_A_JOB };

  const history = await repo.historyByActions([order.id], [...FACTORY_ACTIONS, ...FINAL_PHOTO_ACTIONS]);
  const state = factoryStateOf(history);
  // Completed isn't tapped: it's reached by submitting the finished photos (submitFactoryPhotos).
  if (step === 'completed') return { ok: false, error: 'To finish a job, upload the finished photos below and press Submit photos.' };
  const plan = planStepChange(state, step);
  if (plan.kind === 'none') return { ok: false, error: plan.reason };

  const tracking = step === 'shipped' ? cleanTracking(trackingRaw) : '';
  const label = FACTORY_STEP_LABEL[step];
  if (step === 'shipped') {
    // Not before the customer has approved the photos (or Powerplay released it)…
    const photos = finalPhotosOf(history);
    if (!canShip(photos)) return { ok: false, error: shipBlockedReason(photos) };
    // …and not without a tracking number, unless they say it's coming.
    if (!tracking && !trackingLater) return { ok: false, error: 'Enter the tracking number, or tick “I’ll add it later”.' };
    if (!tracking !== photos.trackingLater) {
      await repo.appendLog([
        logEntry({ orderId: order.id, action: 'final_tracking_later', toValue: tracking ? '' : '1', summary: tracking ? 'Tracking number given' : 'Factory will add the tracking number later', actorEmail: '', actorName: actor.name }),
      ]);
    }
  }

  if (plan.kind === 'request') {
    await repo.appendLog([
      logEntry({
        orderId: order.id,
        action: 'factory_step_requested',
        field: 'factoryStep',
        // The tracking number rides with the request and is written to the order only on approval.
        fromValue: tracking,
        toValue: step,
        summary: `Factory marked ${label}${tracking ? ` (tracking ${tracking})` : ''} — waiting for approval`,
        actorEmail: '',
        actorName: actor.name,
      }),
    ]);
    await notifyFactoryMove(order.id, order.teamName, `${actor.name} marked it ${label}${tracking ? `, tracking ${tracking}` : ''}`, true);
  } else {
    await repo.appendLog([
      logEntry({
        orderId: order.id,
        action: 'factory_step',
        field: 'factoryStep',
        fromValue: state.step,
        toValue: step,
        summary: `Factory moved the job to ${label}`,
        actorEmail: '',
        actorName: actor.name,
      }),
    ]);
    await notifyFactoryMove(order.id, order.teamName, `${actor.name} moved it to ${label}`, false);
  }
  revalidatePath(`/factory/jobs/${order.id}`);
  revalidatePath('/factory');
  return { ok: true };
}

export async function setFactoryFinishDate(orderId: string, dateRaw: string): Promise<Result> {
  const actor = await requireFactory();
  const order = await jobFor(orderId);
  if (!order) return { ok: false, error: NOT_A_JOB };
  const date = String(dateRaw ?? '').trim();
  if (date && !(isCalendarDate(date) && /^20\d\d-/.test(date))) return { ok: false, error: 'Pick a real date.' };

  const state = factoryStateOf(await repo.historyByActions([order.id], FACTORY_ACTIONS));
  if (state.finishDate === date) return { ok: true };
  await repo.appendLog([
    logEntry({
      orderId: order.id,
      action: 'factory_finish_date',
      field: 'factoryFinishDate',
      fromValue: state.finishDate,
      toValue: date,
      summary: date ? `Factory expects to finish ${date}` : 'Factory cleared their finish date',
      actorEmail: '',
      actorName: actor.name,
    }),
  ]);
  revalidatePath(`/factory/jobs/${order.id}`);
  revalidatePath('/factory');
  return { ok: true };
}

/**
 * The factory's cost for a job, and any extra shipping on top — USD.
 * Only what CHANGED is logged, each as its own entry with the amount before,
 * so Powerplay sees "changed their cost: $1,200 → $1,350" and is emailed.
 * A blank cost is refused (a cost can be corrected, not un-entered); a blank
 * shipping box means shipping is included.
 */
export async function setFactoryCost(orderId: string, costRaw: string, shippingRaw: string): Promise<Result> {
  const actor = await requireFactory();
  const order = await jobFor(orderId);
  if (!order) return { ok: false, error: NOT_A_JOB };

  const cost = parseMoney(costRaw);
  if (cost === null || cost <= 0) return { ok: false, error: 'Enter the total cost in US dollars, like 1250 or 1250.50.' };
  const shipping = String(shippingRaw ?? '').trim() === '' ? 0 : parseMoney(shippingRaw);
  if (shipping === null) return { ok: false, error: 'Extra shipping must be an amount in US dollars, or left blank.' };

  // `finished` only decides what's due, which this action doesn't read.
  const now = jobMoneyOf(await repo.historyByActions([order.id], MONEY_ACTIONS), false);
  const entries = [];
  const lines: string[] = [];
  if (now.cost !== cost) {
    entries.push(logEntry({
      orderId: order.id, action: 'factory_cost', field: 'factoryCost',
      fromValue: now.cost === null ? '' : String(now.cost), toValue: String(cost),
      summary: now.cost === null ? `Factory set their cost: ${usd(cost)} USD` : `Factory changed their cost: ${usd(now.cost)} → ${usd(cost)} USD`,
      actorEmail: '', actorName: actor.name,
    }));
    lines.push(now.cost === null ? `${actor.name} set the cost: ${usd(cost)} USD` : `${actor.name} changed the cost from ${usd(now.cost)} to ${usd(cost)} USD`);
  }
  if (now.shipping !== shipping) {
    entries.push(logEntry({
      orderId: order.id, action: 'factory_shipping', field: 'factoryShipping',
      fromValue: String(now.shipping), toValue: String(shipping),
      summary: shipping > 0 ? `Factory added extra shipping: ${usd(shipping)} USD` : 'Factory removed the extra shipping',
      actorEmail: '', actorName: actor.name,
    }));
    lines.push(shipping > 0 ? `extra shipping ${usd(shipping)} USD` : 'extra shipping removed');
  }
  if (entries.length === 0) return { ok: true };
  await repo.appendLog(entries);
  await notifyFactoryMove(order.id, order.teamName, lines.join(', '), false);
  revalidatePath(`/factory/jobs/${order.id}`);
  revalidatePath('/factory');
  return { ok: true };
}

/** The factory opened the job: Powerplay's changes up to now are read. */
export async function markFactorySeen(orderId: string): Promise<Result> {
  const actor = await requireFactory();
  // Keenan looking at the factory's side doesn't mark anything read for them.
  if (actor.isAdmin) return { ok: true };
  const order = await jobFor(orderId);
  if (!order) return { ok: false, error: NOT_A_JOB };
  await repo.appendLog([
    logEntry({
      orderId: order.id,
      action: 'factory_seen',
      summary: 'Factory opened the job',
      actorEmail: '',
      actorName: actor.name,
    }),
  ]);
  revalidatePath('/factory');
  return { ok: true };
}

/** A note pinned on the job page (the Comment button). Same notes Keenan already reads on the order. */
export async function addFactoryJobNote(
  orderId: string,
  raw: unknown,
): Promise<{ ok: boolean; note?: PageNote; error?: string }> {
  const actor = await requireFactory();
  const order = await jobFor(orderId);
  if (!order) return { ok: false, error: NOT_A_JOB };
  const input = cleanNoteInput(raw);
  if (!input) return { ok: false, error: 'Write a note first.' };

  const existing = await repo.historyByActions([order.id], ['page_note']);
  if (existing.filter((h) => h.note?.from === 'factory').length >= NOTE_MAX_PER_SHEET) {
    return { ok: false, error: 'This job has too many notes. Ask Powerplay to archive some.' };
  }
  const entry = { ...pageNoteEntry(order, 'factory', input), actorName: `${actor.name} (factory)` };
  await repo.appendLog([entry]);
  await notifyNewNote(order.id, order.teamName, entry.note!);
  const noteId = entry.note!.id;
  after(() => proposeForNote(order.id, noteId).then(() => undefined));
  return { ok: true, note: entry.note };
}

/* ------------------------------------------------------------------ *
 * Finished photos (lib/final-photos.ts)
 * ------------------------------------------------------------------ */

const PHOTOS_LOCKED = 'The photos have gone to the customer and can’t be changed now. If they flag a problem you can replace them and send again.';

async function photoContext(orderId: string) {
  const bundle = await repo.getOrder(String(orderId ?? ''));
  if (!bundle || !isFactoryJob(bundle.order)) return null;
  const history = await repo.historyByActions([bundle.order.id], [...FACTORY_ACTIONS, ...FINAL_PHOTO_ACTIONS]);
  const photos = finalPhotosOf(history);
  return { ...bundle, history, photos, progress: photoProgressOf(bundle.order, bundle.assets, photos) };
}

/**
 * Put an uploaded picture in one photo slot of a job, replacing what was
 * there. The slot must be one this order asks for, and the file one in our own
 * storage (uploaded through api/factory/jobs/<id>/upload) — never an address
 * typed by the browser.
 */
export async function attachFactoryPhoto(orderId: string, slotKey: string, file: { fileUrl: string; fileName: string }): Promise<Result> {
  const actor = await requireFactory();
  const ctx = await photoContext(orderId);
  if (!ctx) return { ok: false, error: NOT_A_JOB };
  if (!ctx.progress.open) return { ok: false, error: PHOTOS_LOCKED };
  const slots = photoSlotsOf(ctx.order);
  const index = slots.findIndex((s) => s.key === slotKey);
  if (index < 0) return { ok: false, error: 'That photo is not one this job asks for. Reload the page.' };
  const fileUrl = String(file?.fileUrl ?? '');
  if (!STORED_FILE.test(fileUrl)) return { ok: false, error: 'That upload did not finish. Try the photo again.' };

  const who = { email: '', name: `${actor.name} (factory)` };
  const old = photosBySlot(ctx.assets).get(slotKey);
  // New one first: if the second step fails there are two (visible), never none.
  await repo.addAsset(
    { orderId: ctx.order.id, role: 'finished_photo', slot: 100 + index, fileUrl, fileName: String(file.fileName ?? '').slice(0, 200) || 'photo', displayName: slots[index].label, notes: '', groupId: slotKey },
    who,
  );
  if (old) await repo.removeAsset(old.id, who);
  if (ctx.photos.skipped.includes(slotKey)) {
    await repo.appendLog([logEntry({ orderId: ctx.order.id, action: 'final_photo_skip', field: slotKey, toValue: '', summary: `${slots[index].label}: photo added`, actorEmail: '', actorName: actor.name })]);
  }
  revalidatePath(`/factory/jobs/${ctx.order.id}`);
  return { ok: true };
}

export async function removeFactoryPhoto(orderId: string, slotKey: string): Promise<Result> {
  const actor = await requireFactory();
  const ctx = await photoContext(orderId);
  if (!ctx) return { ok: false, error: NOT_A_JOB };
  if (!ctx.progress.open) return { ok: false, error: PHOTOS_LOCKED };
  // Only a photo in one of this job's slots: never another asset of the order.
  const asset = photosBySlot(ctx.assets).get(String(slotKey ?? ''));
  if (asset) await repo.removeAsset(asset.id, { email: '', name: `${actor.name} (factory)` });
  revalidatePath(`/factory/jobs/${ctx.order.id}`);
  return { ok: true };
}

/** "Not needed" on a slot — one sock photo standing for both sets, say. */
export async function setFactoryPhotoSkipped(orderId: string, slotKey: string, skipped: boolean): Promise<Result> {
  const actor = await requireFactory();
  const ctx = await photoContext(orderId);
  if (!ctx) return { ok: false, error: NOT_A_JOB };
  if (!ctx.progress.open) return { ok: false, error: PHOTOS_LOCKED };
  const slot = photoSlotsOf(ctx.order).find((s) => s.key === slotKey);
  if (!slot) return { ok: false, error: 'That photo is not one this job asks for. Reload the page.' };
  if (ctx.photos.skipped.includes(slotKey) !== skipped) {
    await repo.appendLog([
      logEntry({ orderId: ctx.order.id, action: 'final_photo_skip', field: slotKey, toValue: skipped ? '1' : '', summary: `${slot.label}: ${skipped ? 'marked not needed' : 'needed again'}`, actorEmail: '', actorName: actor.name }),
    ]);
  }
  revalidatePath(`/factory/jobs/${ctx.order.id}`);
  return { ok: true };
}

/**
 * SUBMIT PHOTOS. The job is finished: the order moves to Waiting for Final
 * Approval and the customer is emailed the photos to approve — with no step
 * of Keenan's in between (his decision, 2026-12-10).
 *
 * This is the one factory action that changes the ORDER. It does so through
 * `orderPatchOnApproval` — the same narrow, forwards-only patch Keenan's own
 * Approve used to apply (production finished; In Production → Waiting for
 * Final Approval) — and nothing else of the order is in reach.
 *
 * Order of writes: the submission entry first (so a retry sees it and can't
 * send twice), then the step, then the order, then the emails.
 */
export async function submitFactoryPhotos(orderId: string): Promise<{ ok: true; emailed: boolean; note: string } | { ok: false; error: string }> {
  const actor = await requireFactory();
  const ctx = await photoContext(orderId);
  if (!ctx) return { ok: false, error: NOT_A_JOB };
  if (!ctx.progress.open) return { ok: false, error: 'These photos have already been sent to the customer.' };
  if (!ctx.progress.ready) {
    return { ok: false, error: ctx.progress.photos === 0 ? 'Add at least one photo first.' : `${ctx.progress.missing} photo${ctx.progress.missing === 1 ? ' is' : 's are'} still missing. Add each one, or mark it “not needed”.` };
  }
  const { order } = ctx;
  const again = Boolean(ctx.photos.submission);
  await repo.appendLog([
    logEntry({
      orderId: order.id, action: 'final_photos_submitted', toValue: String(ctx.progress.photos),
      summary: `Factory ${again ? 're-sent' : 'submitted'} ${ctx.progress.photos} finished photo${ctx.progress.photos === 1 ? '' : 's'} — sent to the customer for approval`,
      actorEmail: '', actorName: actor.name,
    }),
  ]);
  const state = factoryStateOf(ctx.history);
  if (state.step !== 'completed' && state.step !== 'shipped') {
    await repo.appendLog([
      logEntry({ orderId: order.id, action: 'factory_step', field: 'factoryStep', fromValue: state.step, toValue: 'completed', summary: 'Factory finished the job (photos submitted)', actorEmail: '', actorName: actor.name }),
    ]);
  }
  const patch = orderPatchOnApproval(order, { step: 'completed', tracking: '' }, today());
  if (Object.keys(patch).length > 0) await repo.updateOrder(order.id, patch, { email: '', name: `${actor.name} (factory)` });

  const mail = await sendFinalPhotosToCustomer(order.id);
  const note = mail.sent
    ? 'The customer has been emailed the photos.'
    : `The customer was NOT emailed (${mail.reason}) — Powerplay has been told and will send them the link.`;
  await notifyKeenanFinalPhotos(
    order.id, order.teamName,
    `${actor.name} submitted the finished photos`,
    mail.sent ? `Sent to ${mail.to} for approval.` : `THE CUSTOMER WAS NOT EMAILED: ${mail.reason} Send them their order sheet link yourself.`,
  );
  // The customer's sheet too: it now carries the photos (or the new set, on a re-send).
  for (const path of [`/factory/jobs/${order.id}`, '/factory', `/orders/${order.id}`, '/orders', '/queue', `/share/${order.shareToken}`]) revalidatePath(path);
  return { ok: true, emailed: mail.sent, note };
}

/**
 * The tracking number, added after the job was marked Shipped without one.
 * Still waiting on Powerplay's approval → the request is sent again carrying
 * it. Already approved → it goes on the order (only into an empty tracking
 * field or over the factory's own earlier number — see below) and Powerplay
 * is told.
 */
export async function setFactoryTracking(orderId: string, trackingRaw: string): Promise<Result> {
  const actor = await requireFactory();
  const order = await jobFor(orderId);
  if (!order) return { ok: false, error: NOT_A_JOB };
  const tracking = cleanTracking(trackingRaw);
  if (!tracking) return { ok: false, error: 'Enter the tracking number.' };
  const state = factoryStateOf(await repo.historyByActions([order.id], FACTORY_ACTIONS));

  if (state.pending?.step === 'shipped') {
    await repo.appendLog([
      logEntry({ orderId: order.id, action: 'factory_step_requested', field: 'factoryStep', fromValue: tracking, toValue: 'shipped', summary: `Factory added the tracking number (${tracking}) — Shipped is waiting for approval`, actorEmail: '', actorName: actor.name }),
    ]);
  } else if (state.step === 'shipped') {
    // Never over a number Powerplay has on the order already: that one stays, and they are told of this one.
    if (!(order.trackingCode ?? '').trim()) await repo.updateOrder(order.id, { trackingCode: tracking }, { email: '', name: `${actor.name} (factory)` });
  } else {
    return { ok: false, error: 'Mark the job Shipped first.' };
  }
  await repo.appendLog([logEntry({ orderId: order.id, action: 'final_tracking_later', toValue: '', summary: `Factory gave the tracking number: ${tracking}`, actorEmail: '', actorName: actor.name })]);
  await notifyFactoryMove(order.id, order.teamName, `${actor.name} added the tracking number: ${tracking}`, state.pending?.step === 'shipped');
  for (const path of [`/factory/jobs/${order.id}`, '/factory', `/orders/${order.id}`, '/orders']) revalidatePath(path);
  return { ok: true };
}

/**
 * Put a "What's new" line aside, or bring it back. Either side can: the
 * factory once it has dealt with it, Keenan to clear one that no longer
 * matters. Nothing is deleted — the line moves to the Archived fold with who
 * and when. `changeId` must be a line this job's feed actually shows.
 */
export async function setFeedArchived(orderId: string, changeId: string, archived: boolean): Promise<Result> {
  const actor = await requireFactory();
  const order = await jobFor(orderId);
  if (!order) return { ok: false, error: NOT_A_JOB };
  const history = await repo.historyByActions([order.id], [...FACTORY_ACTIONS, ...FEED_ACTIONS]);
  const line = changesFor(order, history, factoryStateOf(history)).find((c) => c.id === String(changeId ?? ''));
  if (!line) return { ok: false, error: 'That line is not on this job any more. Reload the page.' };
  if (Boolean(line.archivedAt) === Boolean(archived)) return { ok: true };
  await repo.appendLog([
    logEntry({
      orderId: order.id,
      action: archived ? 'factory_feed_archived' : 'factory_feed_restored',
      field: line.id,
      summary: `${archived ? 'Archived' : 'Brought back'} a What's new line: ${line.text.slice(0, 120)}`,
      actorEmail: '',
      actorName: actor.isAdmin ? 'Powerplay' : actor.name,
    }),
  ]);
  revalidatePath('/factory');
  revalidatePath(`/factory/jobs/${order.id}`);
  return { ok: true };
}
