'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { repo } from '@/lib/data';
import { currentActor, requireRole } from '@/lib/auth';
import { isCalendarDate } from '@/lib/dates';
import { ORDER_STATUSES } from '@/lib/types';
import type { Order, OrderAsset, OrderStatus, RosterEntry, ViewableAsset } from '@/lib/types';
import { newId, setsForMode } from '@/lib/order-utils';
import { MAX_KEEPERS_PER_SET, commonJerseySize, keepersOfSet, setKeeperCount, takenNumbers } from '@/lib/keepers';
import { resolveAll, resolveFileUrl } from '@/lib/storage';
import { isPreviewable } from '@/components/file-thumb';
import { buildImport, toRosterEntries } from '@/lib/roster-import/build';
import { importContextOf } from '@/lib/roster-import/analyze';
import { cleanAnalysis, cleanDecisions } from '@/lib/roster-import/validate';
import { readByAi } from '@/lib/roster-import/types';
import { rosterLabel } from '@/lib/roster-versions';
import { cleanSectionComments } from '@/lib/data/logic';
import { isArchiveReason } from '@/lib/page-notes';

/**
 * Every mutation goes through a server action. Authorization is checked here,
 * server-side, on every call — never in the browser.
 */

export type SaveResult = { ok: true } | { ok: false; error: string };

/* ------------------------------------------------------------------ *
 * Operational fields (order detail page)
 * ------------------------------------------------------------------ */

export async function updateOperationalFields(
  orderId: string,
  patch: {
    status?: string;
    estimatedFinishDate?: string;
    productionStartDate?: string;
    productionFinishDate?: string;
    trackingCode?: string;
  },
): Promise<{ ok: boolean; error?: string }> {
  await requireRole('staff');
  const actor = await currentActor();

  const clean: Record<string, unknown> = {};

  if (patch.status !== undefined) {
    if (!(ORDER_STATUSES as readonly string[]).includes(patch.status)) {
      return { ok: false, error: 'Unknown status' };
    }
    clean.status = patch.status as OrderStatus;
  }

  for (const field of ['estimatedFinishDate', 'productionStartDate', 'productionFinishDate'] as const) {
    const raw = patch[field];
    if (raw === undefined) continue;
    const v = raw.trim();
    if (v && !isCalendarDate(v)) return { ok: false, error: 'Date must be YYYY-MM-DD' };
    clean[field] = v || null;
  }

  if (patch.trackingCode !== undefined) clean.trackingCode = patch.trackingCode.trim();

  await repo.updateOrder(orderId, clean, actor);
  revalidatePath(`/orders/${orderId}`);
  revalidatePath('/orders');
  revalidatePath('/queue');
  return { ok: true };
}

/* ------------------------------------------------------------------ *
 * Order form
 * ------------------------------------------------------------------ */

/**
 * A new order is a real draft row the moment you click New Order, so the form
 * has a URL from the first keystroke.
 *
 * The old Base44 app rendered New Order inline on the list page with no URL
 * change — one accidental refresh destroyed everything typed.
 */
export async function createDraftOrder(): Promise<string> {
  await requireRole('staff');
  const actor = await currentActor();
  const order = await repo.createOrder({ status: 'draft' }, actor);
  // No revalidatePath here: the caller redirects straight to the editor, and
  // every list page is force-dynamic, so there's no cache to bust anyway.
  return order.id;
}

/**
 * What the New Order button submits.
 *
 * Deliberately a POST action rather than a link to a GET route handler: Next
 * prefetches links, and prefetching a handler that creates rows produced blank
 * phantom orders just from loading the list page.
 */
export async function startNewOrder(): Promise<never> {
  const id = await createDraftOrder();
  redirect(`/orders/${id}/edit?start=1`);
}

// Blank date inputs arrive as '' and must be stored as null, or a generated
// date column rejects the row. Keep new date fields on this list too.
const DATE_FIELDS = [
  'datePaid', 'approvedDate', 'estimatedFinishDate',
  'productionStartDate', 'productionFinishDate',
  // Editable from the quick menu's Dates block (the pencils).
  'sentToFactoryAt', 'completedAt',
] as const;

/** Fields the form is allowed to write. Anything else is ignored. */
const EDITABLE: ReadonlyArray<keyof Order> = [
  'teamName', 'invoiceNumber', 'datePaid', 'googleDriveLink', 'status',
  'estimatedFinishDate', 'trackingCode', 'isSample',
  'orderValue', 'completedAt', 'paymentsReceived', 'sentToFactoryAt',
  'contactFirstName', 'contactLastName', 'contactEmail', 'contactPhone',
  'shippingStreet', 'shippingSecondary', 'shippingCity', 'shippingProvince',
  'shippingPostal', 'requestClientDetails', 'clientLinkSections',
  'orderMode', 'numberOfSets', 'sets',
  'jerseyType', 'sockType', 'pantShellType', 'numberDetails',
  'dimpledShoulders', 'reinforcedElbows', 'underarmVents', 'frontCrest',
  'armNumbers', 'printedSizingTag', 'ppcBackBranding', 'stopSignPatch',
  'rubberizedPpcCrest', 'stitchedSublimatedLogos', 'twillBorderNumbers',
  'jerseyTier',
  'pantLogo', 'pantNumber', 'goaliePantReversedLogos', 'lacesStyle', 'shoulderCut', 'stitchedShoulderTrim', 'multiPanelSocks', 'nameStyle',
  'hasCaptainPatches', 'captainPatchStyle', 'captainCQuantity', 'captainAQuantity',
  'captainPatchNotes', 'hasShoulderLogos', 'shoulderLogosSame',
  'designReferenceNotes', 'collarReferenceNotes', 'mainCrestNotes',
  'specialNotes', 'factoryNotes', 'brandingNotes', 'keeperJerseys', 'approvedBy', 'approvedDate', 'deliveryConcern',
  /*
   * Added later, and every one of them was silently unsaveable until it was
   * listed here.
   *
   * That's the failure mode of an allowlist: a new field on Order type-checks
   * everywhere, renders in the form, updates on screen, and is dropped on the
   * way to the database. The approval toggle looked like it did nothing for
   * exactly this reason. If you add a field to Order that the form edits, add
   * it here in the same commit.
   *
   * approvalRecord is deliberately NOT here — it's written only by the
   * customer's sign-off action, never by this form, so that a signature can't
   * be edited after the fact.
   */
  'productionStartDate', 'productionFinishDate',
  'extraJerseyDetails', 'requestApproval',
  'customBranding', 'customBrandingNotes', 'customBrandingItems', 'sectionComments',
  'captainAwayCQuantity', 'captainAwayAQuantity',
  'captainPatchPlacement', 'captainWearerC', 'captainWearerA',
  'innerCollar', 'innerCollarText', 'innerCollarColor', 'innerCollarNotes',
];

/**
 * Two tiers, and the distinction matters.
 *
 * BLOCKING = a value that would corrupt the record if stored (a malformed date).
 * WARNING  = a value worth flagging but perfectly storable (a reused invoice
 *            number, a link missing its protocol).
 *
 * Everything used to be blocking, which meant one duplicate invoice number
 * silently discarded every other edit in the same autosave — you'd type a team
 * name, look away, and lose it. Never throw away the user's typing to enforce a
 * soft rule.
 */
export interface OrderValidation {
  blocking: Record<string, string>;
  warnings: Record<string, string>;
}

export async function validateOrderPatch(patch: Partial<Order>): Promise<OrderValidation> {
  const blocking: Record<string, string> = {};
  const warnings: Record<string, string> = {};

  for (const f of DATE_FIELDS) {
    const v = patch[f];
    if (v !== undefined && v !== null && v !== '' && !isCalendarDate(v as string)) {
      blocking[f] = 'Use a valid date';
    }
  }

  if (patch.invoiceNumber) {
    const existing = await repo.listOrders({ status: 'all', includeCompleted: true });
    const clash = existing.find(
      (o) => o.invoiceNumber && o.invoiceNumber === patch.invoiceNumber && o.id !== (patch as Order).id,
    );
    if (clash) warnings.invoiceNumber = `Already used by ${clash.teamName || 'another order'}`;
  }

  if (patch.googleDriveLink && !/^https?:\/\//i.test(patch.googleDriveLink)) {
    warnings.googleDriveLink = 'Should start with http:// or https://';
  }

  return { blocking, warnings };
}

export async function saveOrder(
  orderId: string,
  patch: Partial<Order>,
): Promise<SaveResult & { errors?: Record<string, string>; warnings?: Record<string, string> }> {
  await requireRole('staff');
  const actor = await currentActor();

  const clean: Partial<Order> = {};
  for (const key of EDITABLE) {
    if (key in patch) (clean as Record<string, unknown>)[key] = patch[key];
  }

  // Comments carry who may read them; an unknown audience must never publish.
  if (clean.sectionComments !== undefined) clean.sectionComments = cleanSectionComments(clean.sectionComments);

  // Empty date strings are null, not "".
  for (const f of DATE_FIELDS) {
    if (clean[f] !== undefined && !clean[f]) (clean as Record<string, unknown>)[f] = null;
  }

  const { blocking, warnings } = await validateOrderPatch({
    ...clean,
    id: orderId,
  } as Partial<Order>);

  // Drop only the fields that would corrupt the record. Save everything else.
  for (const field of Object.keys(blocking)) {
    delete (clean as Record<string, unknown>)[field];
  }

  // Keep the set blocks consistent with the chosen mode.
  if (clean.orderMode) {
    clean.sets = setsForMode(clean.orderMode, clean.numberOfSets ?? 1, clean.sets ?? []);
  }

  await repo.updateOrder(orderId, clean, actor);
  /*
   * No revalidatePath here, on purpose. This is the autosave: it fires about
   * once a second while typing, and a revalidation inside a server action
   * makes the action's response re-render the page being typed into — every
   * read, every signed URL, every second. The caller already holds what it
   * just saved. When the editing is over the form calls `revalidateOrder`
   * once; the quick-edit dialog calls router.refresh() itself.
   */

  return Object.keys(blocking).length > 0
    ? { ok: false, error: 'Some fields need fixing', errors: blocking, warnings }
    : { ok: true, warnings };
}

/**
 * Save the roster table. `rosterId` is the roster the form loaded: if another
 * one has been put in use since (another tab, the order page), the save is
 * refused rather than written over the roster now in use.
 */
export async function saveRoster(orderId: string, entries: RosterEntry[], rosterId?: string): Promise<SaveResult> {
  await requireRole('staff');
  const actor = await currentActor();
  try {
    await repo.replaceRoster(orderId, entries, actor, rosterId);
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  // Autosave, like saveOrder: no revalidation per keystroke. See revalidateOrder.
  return { ok: true };
}

/**
 * The editing is done: let every page that shows this order start fresh.
 *
 * saveOrder and saveRoster used to do this on every autosave. It is called
 * once instead, when the user leaves the form (Done), so the order page, the
 * board and the queue aren't served from what the browser saw before.
 */
export async function revalidateOrder(orderId: string): Promise<void> {
  await requireRole('staff');
  revalidatePath(`/orders/${orderId}`);
  revalidatePath('/orders');
  revalidatePath('/queue');
}

/* ------------------------------------------------------------------ *
 * Rosters: import, switch, delete
 * ------------------------------------------------------------------ */

export type ImportAcceptResult = { ok: true; label: string } | { ok: false; error: string };

/**
 * Accept a previewed import: it becomes the next roster and goes in use.
 *
 * The screen's rows are not trusted. The analysis and the decisions come back
 * from the browser, are checked field by field, and `buildImport` runs again
 * here; if anything is still open, nothing is written. The previous roster is
 * kept as it was.
 */
export async function acceptRosterImport(orderId: string, analysis: unknown, decisions: unknown): Promise<ImportAcceptResult> {
  await requireRole('staff');
  const actor = await currentActor();
  const a = cleanAnalysis(analysis);
  if (!a) return { ok: false, error: 'The preview was damaged on the way. Read the file again.' };
  const d = cleanDecisions(decisions, a);
  const order = await repo.getOrderRow(orderId);
  if (!order) return { ok: false, error: 'Order not found.' };

  const ctx = importContextOf(order);
  const result = buildImport(a, d, ctx);
  if (!result.ready) {
    return {
      ok: false,
      error: result.rows.length === 0
        ? 'There are no players to add.'
        : result.counts.block > 0
          ? 'There are still questions to answer on the preview.'
          : 'Tick the things to check on the preview first.',
    };
  }

  const entries = toRosterEntries(result, ctx, orderId, '');
  try {
    const version = await repo.createRoster(
      orderId,
      {
        source: 'import',
        fileName: a.fileName,
        fileUrl: a.fileUrl,
        submissionId: '',
        note: `Imported from ${a.fileName || 'a file'}${readByAi(a.kind) ? ' (read by AI twice and compared)' : ''}`,
      },
      entries,
      actor,
    );
    revalidatePath(`/orders/${orderId}`);
    revalidatePath(`/orders/${orderId}/edit`);
    revalidatePath('/orders');
    return { ok: true, label: rosterLabel(version) };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** Put another roster in use. The one it replaces is kept. */
export async function putRosterInUse(orderId: string, rosterId: string): Promise<SaveResult> {
  await requireRole('staff');
  const actor = await currentActor();
  try {
    await repo.useRoster(orderId, rosterId, actor);
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  revalidatePath(`/orders/${orderId}`);
  revalidatePath(`/orders/${orderId}/edit`);
  revalidatePath('/orders');
  return { ok: true };
}

/** Delete a roster that isn't in use, rows and all. */
export async function deleteRosterVersion(orderId: string, rosterId: string): Promise<SaveResult> {
  await requireRole('staff');
  const actor = await currentActor();
  try {
    await repo.deleteRoster(orderId, rosterId, actor);
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  revalidatePath(`/orders/${orderId}`);
  revalidatePath(`/orders/${orderId}/edit`);
  return { ok: true };
}

export async function attachAsset(asset: Omit<OrderAsset, 'id'>): Promise<ViewableAsset> {
  await requireRole('staff');
  const actor = await currentActor();
  const created = await repo.addAsset(asset, actor);
  // No revalidatePath: the form keeps its own list, and the finished-photos
  // card calls router.refresh() itself.
  // Signed here so the form can show the thumbnail straight away without a
  // round trip through the page. `viewUrl` is display-only and never stored.
  return { ...created, viewUrl: await resolveFileUrl(created.fileUrl) };
}

/**
 * Name and notes live on each asset row, so a logo group with two files carries
 * the same label on both. Updating the group updates every file in it.
 */
export async function renameAssetGroup(
  orderId: string,
  groupId: string,
  patch: { displayName?: string; notes?: string },
): Promise<SaveResult> {
  await requireRole('staff');
  const bundle = await repo.getOrder(orderId);
  if (!bundle) return { ok: false, error: 'Order not found' };

  /*
   * In place (2026-11-12). This used to remove each file and add it back,
   * which gave every file a new id — so the form's Remove and Rotate then
   * pointed at ids that no longer existed and quietly did nothing, and two
   * quick edits (name, then notes) could add the logo twice.
   */
  for (const a of bundle.assets.filter((x) => x.groupId === groupId)) {
    const changed =
      (patch.displayName !== undefined && patch.displayName !== a.displayName) ||
      (patch.notes !== undefined && patch.notes !== a.notes);
    if (changed) await repo.updateAssetText(a.id, patch);
  }
  // No revalidatePath: fired per edit from the form, which holds the new text.
  return { ok: true };
}

/**
 * A photo turned the right way up: the browser uploaded the turned copy
 * (rotate-image.ts); this points the asset at it. Same asset, same place.
 */
export async function rotateAssetFile(
  assetId: string,
  orderId: string,
  file: { fileUrl: string; fileName: string },
): Promise<{ ok: true; asset: ViewableAsset } | { ok: false; error: string }> {
  await requireRole('staff');
  const actor = await currentActor();
  if (!file.fileUrl || /^https?:/i.test(file.fileUrl)) return { ok: false, error: 'That upload did not land.' };
  const bundle = await repo.getOrder(orderId);
  if (!bundle?.assets.some((a) => a.id === assetId)) return { ok: false, error: 'That photo is no longer on this order.' };
  const updated = await repo.replaceAssetFile(assetId, file, actor);
  if (!updated) return { ok: false, error: 'That photo is no longer on this order.' };
  // No revalidatePath: RotateButtons hands the new asset back or refreshes itself.
  return { ok: true, asset: { ...updated, viewUrl: await resolveFileUrl(updated.fileUrl) } };
}

export async function detachAsset(assetId: string, orderId: string): Promise<SaveResult> {
  await requireRole('staff');
  const actor = await currentActor();
  await repo.removeAsset(assetId, actor);
  // No revalidatePath: see attachAsset.
  return { ok: true };
}

/* ------------------------------------------------------------------ *
 * Other
 * ------------------------------------------------------------------ */

export async function acceptClientSubmission(submissionId: string, orderId: string) {
  await requireRole('staff');
  const actor = await currentActor();
  await repo.acceptSubmission(submissionId, actor);
  revalidatePath(`/orders/${orderId}`);
}

/**
 * Put a team's submission aside, or bring it back (Keenan, 2026-12-03). It is
 * never deleted and the team is told nothing — for the roster they sent
 * before the one that's actually wanted. Stamped with the time.
 */
export async function setClientSubmissionArchived(submissionId: string, orderId: string, archived: boolean) {
  await requireRole('staff');
  const actor = await currentActor();
  await repo.setSubmissionArchived(submissionId, Boolean(archived), actor);
  revalidatePath(`/orders/${orderId}`);
  revalidatePath('/orders');
}

/** Put a roster aside, or bring it back. Its rows are kept. The roster in use can't be archived. */
export async function setRosterVersionArchived(orderId: string, rosterId: string, archived: boolean): Promise<SaveResult> {
  await requireRole('staff');
  const actor = await currentActor();
  try {
    await repo.setRosterArchived(orderId, rosterId, Boolean(archived), actor);
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  revalidatePath(`/orders/${orderId}`);
  return { ok: true };
}

/**
 * Turn a team's submission down (Keenan, 2026-11-09). Nothing of it reaches
 * the order; their form starts from the order again and shows the reason.
 */
export async function declineClientSubmission(submissionId: string, orderId: string, reason: string) {
  await requireRole('staff');
  const actor = await currentActor();
  await repo.declineSubmission(submissionId, String(reason ?? '').trim().slice(0, 500), actor);
  revalidatePath(`/orders/${orderId}`);
}

/** Archive (or bring back) a note from the team's or factory's sheet. */
export async function setSheetNoteArchived(orderId: string, noteId: string, archived: boolean, reason: string = '') {
  await requireRole('staff');
  const actor = await currentActor();
  // Archiving says what happened: the change was made by hand, or it was left alone.
  await repo.setPageNoteArchived(orderId, noteId, archived, actor, archived && isArchiveReason(reason) ? reason : '');
  revalidatePath(`/orders/${orderId}`);
  revalidatePath('/orders');
}

/**
 * Archive an order from the board's quick menu, or bring it back (Keenan,
 * 2026-12-10). It only hides the card: the order, its links, its money and
 * its place on the factory's dashboard are untouched.
 */
export async function setOrderArchived(orderId: string, archived: boolean): Promise<SaveResult> {
  await requireRole('staff');
  const actor = await currentActor();
  try {
    await repo.updateOrder(orderId, { archivedAt: archived ? new Date().toISOString() : null }, actor);
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  revalidatePath('/orders');
  revalidatePath('/queue');
  revalidatePath(`/orders/${orderId}`);
  return { ok: true };
}

export async function deleteOrder(orderId: string) {
  await requireRole('admin');
  const actor = await currentActor();
  await repo.softDeleteOrder(orderId, actor);
  revalidatePath('/orders');
}

/**
 * "Extra jerseys to keep for Powerplay", from the board's quick menu: how
 * many copies of each set (home, away, …) the factory makes and HOLDS for
 * Powerplay. `counts[i]` is set i's. Same rule as the order form
 * (`setKeeperCount`): new ones get a free number and the roster's common
 * size, fewer drops from the end, the rest are left exactly as they are.
 * Saved through `updateOrder`, so it is logged and the factory's "What's
 * new" says so in full. Never on the customer's sheet, never priced.
 */
export async function setKeeperCounts(orderId: string, counts: number[]): Promise<SaveResult> {
  await requireRole('staff');
  const actor = await currentActor();
  const bundle = await repo.getOrder(String(orderId ?? ''));
  if (!bundle || bundle.order.deletedAt) return { ok: false, error: 'That order was not found. Reload the page.' };
  const { order, roster } = bundle;
  if (!Array.isArray(counts) || counts.length !== order.sets.length) return { ok: false, error: 'The order changed. Reload the page and try again.' };
  let keepers = order.keeperJerseys ?? [];
  const before = JSON.stringify(keepers);
  const size = commonJerseySize(roster);
  for (let i = 0; i < order.sets.length; i++) {
    const wanted = Number(counts[i]);
    if (!Number.isInteger(wanted) || wanted < 0 || wanted > MAX_KEEPERS_PER_SET) return { ok: false, error: `Each set takes 0 to ${MAX_KEEPERS_PER_SET} extra jerseys.` };
    if (keepersOfSet(keepers, i).length === wanted) continue;
    keepers = setKeeperCount(keepers, i, wanted, { taken: takenNumbers(roster, order.extraJerseyDetails ?? [], keepers), size, newId });
  }
  if (JSON.stringify(keepers) === before) return { ok: true };
  try {
    await repo.updateOrder(order.id, { keeperJerseys: keepers }, actor);
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  for (const path of ['/orders', `/orders/${order.id}`, '/factory', `/factory/jobs/${order.id}`]) revalidatePath(path);
  return { ok: true };
}

/**
 * The order's main pictures — its design references, one per set — for the
 * board's quick menu. Asked for when the menu opens, not carried on every
 * card: the board would otherwise sign a link for every order on it.
 * Read-only; the links expire like every other artwork link.
 */
export async function quickOrderPhotos(orderId: string): Promise<Array<{ id: string; label: string; url: string; fileName: string }>> {
  await requireRole('staff');
  const bundle = await repo.getOrder(String(orderId ?? ''));
  if (!bundle || bundle.order.deletedAt) return [];
  const refs = bundle.assets
    .filter((a) => a.role === 'design_reference' && isPreviewable(a.fileName))
    .sort((a, b) => a.slot - b.slot);
  const sets = bundle.order.sets;
  const signed = await resolveAll(refs);
  return signed
    .filter((a) => a.resolvedUrl)
    .map((a, i) => ({
      id: a.id,
      // The slot is the set it was uploaded for (Home, Away…); past the sets it's just another picture.
      label: sets.length > 1 && sets[a.slot] ? sets[a.slot].label.replace(/\s+set$/i, '') : refs.length > 1 ? `Picture ${i + 1}` : '',
      url: a.resolvedUrl,
      fileName: a.fileName,
    }));
}
