'use server';

import { revalidatePath } from 'next/cache';
import { repo } from '@/lib/data';
import { logEntry } from '@/lib/data/logic';
import { currentActor, requireRole } from '@/lib/auth';
import { newId } from '@/lib/order-utils';
import { COMMENT_SECTIONS, type Order } from '@/lib/types';
import { NOTE_ACTIONS, pageNotesOf } from '@/lib/page-notes';
import { applyChanges, cleanProposal, type ApprovedNote, type NoteOutcome } from '@/lib/note-proposals';
import { proposeForNote } from '@/lib/note-ai';

/**
 * Keenan's side of a note pinned on a sheet: ask the AI what to do about it,
 * dispute its answer, and APPROVE — the only step that changes anything.
 * Rules in lib/note-proposals.ts; the AI call in lib/note-ai.ts.
 */

type Result = { ok: true; message?: string } | { ok: false; error: string };

function refresh(orderId: string) {
  revalidatePath(`/orders/${orderId}`);
  revalidatePath('/orders');
  revalidatePath('/factory');
  revalidatePath(`/factory/jobs/${orderId}`);
}

/** "Ask the AI" on a note with no suggestion yet, or "Send back" with Keenan's words on one that has. */
export async function suggestForNote(orderId: string, noteId: string, feedback = ''): Promise<Result> {
  await requireRole('staff');
  const r = await proposeForNote(orderId, noteId, feedback);
  if (!r.ok) return r;
  revalidatePath(`/orders/${orderId}`);
  return { ok: true };
}

/**
 * Approve what to do about a note. `edited` is the proposal as Keenan left it
 * on screen (wording changed, a change unticked); it is cleaned and checked
 * again here against the order as it is NOW, so nothing the browser sends can
 * reach a field or a row that isn't allowed.
 *
 * Order of writes: roster, then the order, then the approval entry. If one
 * fails part-way the note is still open and Approve can be pressed again —
 * every step sets values (it doesn't add to them), and the sheet line is one
 * per note, so a second run can't double anything.
 */
export async function approveSheetNote(orderId: string, noteId: string, edited: unknown): Promise<Result> {
  await requireRole('staff');
  const actor = await currentActor();
  const [bundle, history] = await Promise.all([repo.getOrder(orderId), repo.historyByActions([orderId], NOTE_ACTIONS)]);
  const note = pageNotesOf(history).find((n) => n.id === noteId);
  if (!bundle || !note) return { ok: false, error: 'That note was not found. Reload the page.' };
  if (note.approvedAt) return { ok: false, error: 'That note is already approved.' };
  const { order, roster } = bundle;

  const proposal = cleanProposal(edited, new Set(roster.map((r) => r.id)), 'keenan');
  const { patch, roster: newRoster, applied } = applyChanges(proposal.changes, order, roster);
  if (!proposal.instruction && applied.length === 0) {
    return { ok: false, error: 'There is nothing to approve: no instruction for the sheets and no change that isn’t already made. Write the instruction, or archive the note.' };
  }

  try {
    if (newRoster) await repo.replaceRoster(orderId, newRoster, actor, order.activeRosterId || undefined);
    const orderPatch: Partial<Order> = { ...patch };
    if (proposal.instruction && !(order.approvedNotes ?? []).some((n) => n.noteId === noteId)) {
      const line: ApprovedNote = { id: newId(), noteId, section: proposal.instruction.section, text: proposal.instruction.text, at: new Date().toISOString() };
      orderPatch.approvedNotes = [...(order.approvedNotes ?? []), line];
    }
    if (Object.keys(orderPatch).length > 0) await repo.updateOrder(orderId, orderPatch, actor);
  } catch (e) {
    return { ok: false, error: `That could not be saved: ${(e as Error).message}` };
  }

  const outcome: NoteOutcome = { instruction: proposal.instruction, applied };
  const parts = [
    proposal.instruction ? `added to ${COMMENT_SECTIONS[proposal.instruction.section]}: “${proposal.instruction.text.slice(0, 140)}”` : '',
    ...applied.map((a) => `${a.label}: ${a.from} → ${a.to}`),
  ].filter(Boolean);
  await repo.appendLog([
    logEntry({
      orderId,
      action: 'page_note_approved',
      field: noteId,
      toValue: JSON.stringify(outcome),
      summary: `Approved a ${note.from === 'team' ? "team's" : "factory's"} note — ${parts.join('; ')}`,
      actorEmail: actor.email,
      actorName: actor.name,
    }),
  ]);
  refresh(orderId);
  return { ok: true, message: 'Approved.' };
}

/** Take an approved note's line back off the sheets (the approval and what it changed stay on record). */
export async function removeApprovedLine(orderId: string, noteId: string): Promise<Result> {
  await requireRole('staff');
  const actor = await currentActor();
  const order = await repo.getOrderRow(orderId);
  if (!order) return { ok: false, error: 'Order not found.' };
  const kept = (order.approvedNotes ?? []).filter((n) => n.noteId !== noteId);
  if (kept.length !== (order.approvedNotes ?? []).length) await repo.updateOrder(orderId, { approvedNotes: kept }, actor);
  refresh(orderId);
  return { ok: true };
}
