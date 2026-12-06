import type {
  AppSettings, AppUser, CallList, CallLog, CallSession, ChangeLogEntry, ClientRosterSubmission, Contact, Order,
  OrderAsset, RosterEntry,
} from '@/lib/types';
import { UPDATE_STAGE_LABEL } from '@/lib/types';
import { newId, newToken, blankOrder } from '@/lib/order-utils';
import { supabase } from '@/lib/supabase';
import type {
  Actor, OrderBundle, OrderListFilters, PublicOrderView, Repository,
} from './repository';
import {
  approvalLogEntry, assertSectionsOpen, buildSubmission, healOrder, healRosterEntry, healSettings, healSubmission, logEntry, matchesSearch, planAcceptance, planRosterRead, factoryViewOf, publicViewOf, rosterLinkView, submissionLogEntries, updateLogEntries, stampCompletion,
} from './logic';
import {
  activeRosterIdOf, activeRows, listRosters, planArchiveRoster, planDeleteRoster, planNewRoster, planUseRoster, rosterLabel, rowsOfRoster,
} from '@/lib/roster-versions';
import { today } from '@/lib/dates';
import { healCallList, healCallLog, healCallSession, healContact } from './sales-logic';
import { NOTE_ACTIONS, NOTE_MAX_PER_SHEET, noteForSheet, openNoteCounts, pageNotesOf } from '@/lib/page-notes';
import { declineEntry, isPendingSubmission, noteArchiveEntry, pageNoteEntry, submissionArchiveEntry } from './logic';

/**
 * Postgres-backed store, for the hosted app.
 *
 * Every table keeps its entity as JSONB in a `data` column, with the handful of
 * fields the app filters on generated from that JSON and indexed (see
 * supabase/migrations/0001_init.sql). So this file is mostly `select data` and
 * `upsert({ id, data })` — the shape going in is the shape coming out, and
 * there is no snake_case mapping layer to get wrong.
 *
 * The rules live in ./logic.ts, shared with the JSON store, so the two backends
 * cannot disagree about what gets logged or what a customer is allowed to see.
 *
 * WHAT THIS DOES NOT DO: transactions. supabase-js speaks PostgREST, which has
 * no multi-statement transaction. A multi-row operation is ordered so that a
 * failure part-way leaves something recoverable rather than something wrong —
 * see the comments on replaceRoster and acceptSubmission. For a single
 * operator making one change at a time this is the right trade; if this ever
 * gets concurrent writers, those two operations become RPCs in Postgres.
 */

const ORDERS = 'orders';
const ROSTER = 'roster_entries';
const ASSETS = 'order_assets';
const SUBMISSIONS = 'client_submissions';
const HISTORY = 'change_log';
const USERS = 'app_users';
const SETTINGS = 'app_settings';
const CALL_LISTS = 'call_lists';
const CALL_CONTACTS = 'call_contacts';
const CALL_LOGS = 'call_logs';
const CALL_SESSIONS = 'call_sessions';

/** Postgrest returns `{ data, error }` everywhere; surface errors as throws. */
function unwrap<T>(res: { data: T | null; error: { message: string } | null }, what: string): T {
  if (res.error) throw new Error(`${what}: ${res.error.message}`);
  if (res.data === null) throw new Error(`${what}: no data returned`);
  return res.data;
}

type Row<T> = { id: string; data: T };

const rows = <T>(r: Array<Row<T>> | null): T[] => (r ?? []).map((x) => x.data);

/* ------------------------------------------------------------------ *
 * Writes
 * ------------------------------------------------------------------ */

async function putOrder(o: Order): Promise<void> {
  const res = await supabase().from(ORDERS).upsert({ id: o.id, data: o });
  if (res.error) throw new Error(`save order: ${res.error.message}`);
}

/** The note entries of one order — only those, never the whole history (snapshots are big). */
async function noteEntriesOf(orderId: string): Promise<ChangeLogEntry[]> {
  const res = await supabase()
    .from(HISTORY)
    .select('id, data')
    .eq('order_id', orderId)
    .in('data->>action', [...NOTE_ACTIONS]);
  return rows<ChangeLogEntry>(unwrap(res, 'load sheet notes'));
}

async function appendHistory(entries: ChangeLogEntry[]): Promise<void> {
  if (entries.length === 0) return;
  const res = await supabase()
    .from(HISTORY)
    .insert(entries.map((e) => ({ id: e.id, order_id: e.orderId, data: e })));
  if (res.error) throw new Error(`write history: ${res.error.message}`);
}

async function putCallList(l: CallList): Promise<void> {
  const res = await supabase().from(CALL_LISTS).upsert({ id: l.id, data: l });
  if (res.error) throw new Error(`save call list: ${res.error.message}`);
}

async function putContacts(cs: Contact[]): Promise<void> {
  if (cs.length === 0) return;
  const res = await supabase()
    .from(CALL_CONTACTS)
    .upsert(cs.map((c) => ({ id: c.id, list_id: c.listId, data: c })));
  if (res.error) throw new Error(`save contacts: ${res.error.message}`);
}

async function putCallLog(g: CallLog): Promise<void> {
  const res = await supabase()
    .from(CALL_LOGS)
    .upsert({ id: g.id, list_id: g.listId, contact_id: g.contactId, data: g });
  if (res.error) throw new Error(`save call log: ${res.error.message}`);
}

async function putCallSession(s: CallSession): Promise<void> {
  const res = await supabase().from(CALL_SESSIONS).upsert({ id: s.id, list_id: s.listId, data: s });
  if (res.error) throw new Error(`save call session: ${res.error.message}`);
}

async function contactById(id: string): Promise<Contact | null> {
  const res = await supabase().from(CALL_CONTACTS).select('id, data').eq('id', id).maybeSingle();
  if (res.error) throw new Error(`find contact: ${res.error.message}`);
  return res.data ? healContact((res.data as Row<Contact>).data) : null;
}

/* ------------------------------------------------------------------ *
 * Reads
 * ------------------------------------------------------------------ */

async function orderById(id: string, includeDeleted = false): Promise<Order | null> {
  let q = supabase().from(ORDERS).select('id, data').eq('id', id);
  if (!includeDeleted) q = q.is('deleted_at', null);
  const res = await q.maybeSingle();
  if (res.error) throw new Error(`load order: ${res.error.message}`);
  return res.data ? healOrder((res.data as Row<Order>).data) : null;
}

async function orderByToken(column: 'share_token' | 'roster_token' | 'factory_token', token: string): Promise<Order | null> {
  // An order from before the factory sheet has no token yet; '' must never match a row.
  if (!token) return null;
  const res = await supabase()
    .from(ORDERS)
    .select('id, data')
    .eq(column, token)
    .is('deleted_at', null)
    .maybeSingle();
  if (res.error) throw new Error(`load order by token: ${res.error.message}`);
  return res.data ? healOrder((res.data as Row<Order>).data) : null;
}

async function rosterOf(orderId: string): Promise<RosterEntry[]> {
  const res = await supabase()
    .from(ROSTER).select('id, data').eq('order_id', orderId).order('sort_order');
  return rows<RosterEntry>(unwrap(res, 'load roster')).map(healRosterEntry);
}

/** How many order ids go in one `in (…)` — keeps the request URL well under any limit. */
const ROSTER_BATCH = 150;
/** PostgREST caps a response (1000 rows by default), so a batch is read a page at a time. */
const ROSTER_PAGE = 1000;

/** Every roster row of the given orders, in sort order, each with the order it belongs to. */
async function allRosterRowsIn(orderIds: string[]): Promise<Array<{ order_id: string; entry: RosterEntry }>> {
  const out: Array<{ order_id: string; entry: RosterEntry }> = [];
  for (let from = 0; ; from += ROSTER_PAGE) {
    const res = await supabase()
      .from(ROSTER)
      .select('id, order_id, data')
      .in('order_id', orderIds)
      .order('sort_order')
      .order('id')
      .range(from, from + ROSTER_PAGE - 1);
    const page = unwrap(res, 'load rosters') as Array<{ id: string; order_id: string; data: RosterEntry }>;
    for (const r of page) out.push({ order_id: r.order_id, entry: healRosterEntry(r.data) });
    if (page.length < ROSTER_PAGE) break;
  }
  return out;
}

async function assetsOf(orderId: string): Promise<OrderAsset[]> {
  const res = await supabase()
    .from(ASSETS).select('id, data').eq('order_id', orderId).order('slot');
  return rows<OrderAsset>(unwrap(res, 'load artwork'));
}

async function submissionsOf(orderId: string): Promise<ClientRosterSubmission[]> {
  const res = await supabase()
    .from(SUBMISSIONS)
    .select('id, data')
    .eq('order_id', orderId)
    .order('submitted_at', { ascending: false });
  return rows<ClientRosterSubmission>(unwrap(res, 'load submissions')).map(healSubmission);
}

/* ------------------------------------------------------------------ *
 * The store
 * ------------------------------------------------------------------ */

export const supabaseStore: Repository = {
  async listOrders(filters: OrderListFilters = {}) {
    const { search = '', status = 'all', includeCompleted = false } = filters;

    let q = supabase()
      .from(ORDERS)
      .select('id, data')
      .is('deleted_at', null)
      .order('updated_at', { ascending: false });

    if (status !== 'all') q = q.eq('status', status);
    else if (!includeCompleted) q = q.neq('status', 'completed');

    const all = rows<Order>(unwrap(await q, 'list orders')).map(healOrder);

    // Status is filtered in SQL because it's indexed; search is filtered here
    // so both backends agree exactly on what "matches" means. Over this many
    // orders the difference is unmeasurable.
    const wanted = all
      .filter((o) => (status === 'all' && !includeCompleted ? o.status !== 'completed' : true))
      .filter((o) => matchesSearch(o, search));

    return wanted;
  },

  async getOrder(id: string): Promise<OrderBundle | null> {
    // The child reads are keyed by the id alone, so they don't wait for the order row.
    const [order, all, assets, submissions] = await Promise.all([
      orderById(id), rosterOf(id), assetsOf(id), submissionsOf(id),
    ]);
    if (!order) return null;
    return { order, roster: activeRows(order, all), rosters: listRosters(order, all), assets, submissions };
  },

  async getOrderRow(id) {
    return orderById(id);
  },

  async rostersForOrders(orders) {
    const out: Record<string, RosterEntry[]> = {};
    if (orders.length === 0) return out;
    const ids = [...new Set(orders.map((o) => o.id))];
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += ROSTER_BATCH) chunks.push(ids.slice(i, i + ROSTER_BATCH));
    const byOrder = new Map<string, RosterEntry[]>();
    const results = await Promise.all(chunks.map((chunk) => allRosterRowsIn(chunk)));
    for (const found of results) {
      for (const row of found) {
        const list = byOrder.get(row.order_id);
        if (list) list.push(row.entry); else byOrder.set(row.order_id, [row.entry]);
      }
    }
    for (const o of orders) out[o.id] = activeRows(o, byOrder.get(o.id) ?? []);
    return out;
  },

  async createOrder(patch, actor) {
    const order: Order = { ...blankOrder(), ...patch };
    order.createdAt = new Date().toISOString();
    order.updatedAt = order.createdAt;

    await putOrder(order);
    await appendHistory([
      logEntry({
        orderId: order.id,
        action: 'order_created',
        summary: `Order created${order.teamName ? ` for ${order.teamName}` : ''}`,
        actorEmail: actor.email,
        actorName: actor.name,
      }),
    ]);
    return order;
  },

  async updateOrder(id, patch, actor) {
    const before = await orderById(id, true);
    if (!before) throw new Error(`Order ${id} not found`);
    patch = stampCompletion(before, patch, today());

    const after: Order = { ...before, ...patch, updatedAt: new Date().toISOString() };

    // Order matters: the row is the thing that must be right. History is
    // written after, so a failure there loses a log line rather than an edit.
    await putOrder(after);
    const entries = updateLogEntries(before, patch, actor);
    const approval = approvalLogEntry(before, after, actor);
    if (approval) entries.push(approval);
    await appendHistory(entries);

    return after;
  },

  async softDeleteOrder(id, actor) {
    const o = await orderById(id, true);
    if (!o) return;
    o.deletedAt = new Date().toISOString();
    o.updatedAt = o.deletedAt;
    await putOrder(o);
    await appendHistory([
      logEntry({
        orderId: id, action: 'order_deleted',
        summary: 'Order moved to trash',
        actorEmail: actor.email, actorName: actor.name,
      }),
    ]);
  },

  async restoreOrder(id, actor) {
    const o = await orderById(id, true);
    if (!o) return;
    o.deletedAt = null;
    o.updatedAt = new Date().toISOString();
    await putOrder(o);
    await appendHistory([
      logEntry({
        orderId: id, action: 'order_restored',
        summary: 'Order restored from trash',
        actorEmail: actor.email, actorName: actor.name,
      }),
    ]);
  },

  async replaceRoster(orderId, entries, actor, rosterId) {
    // One read of each, side by side; the rows read here are also "what was there before" below.
    const [order, existing] = await Promise.all([orderById(orderId, true), rosterOf(orderId)]);
    if (!order) throw new Error(`Order ${orderId} not found`);
    const active = activeRosterIdOf(order);
    // Refused rather than written into the wrong roster: see the interface.
    if (rosterId !== undefined && rosterId !== active) {
      throw new Error('A different roster has been put in use since this page loaded. Reload the page.');
    }
    const previous = rowsOfRoster(existing, active);
    const before = previous.length;
    const normalised = entries.map((e, i) => ({ ...e, orderId, sortOrder: i, rosterId: order.activeRosterId || '' }));

    /*
     * Insert first, then delete what was there before.
     *
     * The other order — delete then insert — turns a failed insert into an
     * erased roster. This way a failure leaves duplicates, which are visible
     * and fixable. Losing a 20-player roster to a dropped connection is not.
     */
    const keep = new Set(normalised.map((e) => e.id));
    if (normalised.length) {
      const res = await supabase().from(ROSTER).upsert(
        normalised.map((e) => ({ id: e.id, order_id: orderId, data: e })),
      );
      if (res.error) throw new Error(`save roster: ${res.error.message}`);
    }

    // Only rows of the roster in use: the other rosters are left exactly as they are.
    const stale = previous.filter((r) => !keep.has(r.id)).map((r) => r.id);
    if (stale.length) {
      const res = await supabase().from(ROSTER).delete().in('id', stale);
      if (res.error) throw new Error(`clear old roster: ${res.error.message}`);
    }

    await appendHistory([
      logEntry({
        orderId, action: 'roster_changed',
        fromValue: `${before} players`,
        toValue: `${normalised.length} players`,
        summary: `Roster updated: ${before} → ${normalised.length} players`,
        actorEmail: actor.email, actorName: actor.name,
      }),
    ]);

    // Read again, on purpose: the order form autosaves the order alongside the
    // roster, and writing back the row read at the top could undo that save.
    const o = await orderById(orderId, true);
    if (o) {
      o.updatedAt = new Date().toISOString();
      await putOrder(o);
    }

    return normalised;
  },

  async createRoster(orderId, init, entries, actor) {
    const o = await orderById(orderId);
    if (!o) throw new Error(`Order ${orderId} not found`);
    const plan = planNewRoster(o, await rosterOf(orderId), init, { newId: newId(), now: new Date().toISOString() });
    const rows = entries.map((e, i) => ({ ...e, orderId, sortOrder: i, rosterId: plan.version.id }));

    /*
     * Three writes, ordered so a failure part-way leaves something visible:
     * the roster is listed first (not yet in use), then its rows go in, then
     * it's put in use. Fail after the first and there's an empty roster in the
     * list to delete; after the second, a full one Keenan can put in use. The
     * roster the sheets read never points at rows that aren't there.
     */
    await putOrder({ ...o, rosters: plan.rosters, rosterNumbersUsed: plan.numbersUsed, updatedAt: new Date().toISOString() });
    if (rows.length) {
      const res = await supabase().from(ROSTER).insert(rows.map((e) => ({ id: e.id, order_id: orderId, data: e })));
      if (res.error) throw new Error(`save imported roster: ${res.error.message}`);
    }
    const fresh = (await orderById(orderId))!;
    await putOrder({ ...fresh, rosters: plan.rosters, activeRosterId: plan.activeRosterId, rosterNumbersUsed: plan.numbersUsed, updatedAt: new Date().toISOString() });

    await appendHistory([
      logEntry({
        orderId, action: 'roster_changed',
        toValue: `${rows.length} players`,
        summary: `${rosterLabel(plan.version)} added${init.fileName ? ` from ${init.fileName}` : ''} (${rows.length} players) and put in use`,
        actorEmail: actor.email, actorName: actor.name,
      }),
    ]);
    return plan.version;
  },

  async useRoster(orderId, rosterId, actor) {
    const o = await orderById(orderId);
    if (!o) throw new Error(`Order ${orderId} not found`);
    const plan = planUseRoster(o, await rosterOf(orderId), rosterId);
    if (!plan.ok) throw new Error(plan.error);
    await putOrder({ ...o, rosters: plan.rosters, activeRosterId: plan.activeRosterId, updatedAt: new Date().toISOString() });
    const v = plan.rosters.find((x) => x.id === rosterId)!;
    await appendHistory([
      logEntry({
        orderId, action: 'roster_changed',
        summary: `${rosterLabel(v)} put in use`,
        actorEmail: actor.email, actorName: actor.name,
      }),
    ]);
  },

  async deleteRoster(orderId, rosterId, actor) {
    const o = await orderById(orderId);
    if (!o) throw new Error(`Order ${orderId} not found`);
    const all = await rosterOf(orderId);
    const label = listRosters(o, all).find((v) => v.id === rosterId)?.label ?? 'Roster';
    const plan = planDeleteRoster(o, all, rosterId);
    if (!plan.ok) throw new Error(plan.error);
    // Rows first: if this fails nothing has changed. If the order write after
    // it fails, the roster is still listed with no rows — visible, deletable.
    if (plan.deleteRowIds.length) {
      const res = await supabase().from(ROSTER).delete().in('id', plan.deleteRowIds);
      if (res.error) throw new Error(`delete roster rows: ${res.error.message}`);
    }
    await putOrder({ ...o, rosters: plan.rosters, updatedAt: new Date().toISOString() });
    await appendHistory([
      logEntry({
        orderId, action: 'roster_changed',
        fromValue: `${plan.deleteRowIds.length} players`,
        summary: `${label} deleted (${plan.deleteRowIds.length} players)`,
        actorEmail: actor.email, actorName: actor.name,
      }),
    ]);
  },

  async setRosterArchived(orderId, rosterId, archived, actor) {
    const o = await orderById(orderId);
    if (!o) throw new Error(`Order ${orderId} not found`);
    const now = new Date().toISOString();
    const plan = planArchiveRoster(o, await rosterOf(orderId), rosterId, archived ? now : null);
    if (!plan.ok) throw new Error(plan.error);
    // One write, to the order's list. No roster row is touched.
    await putOrder({ ...o, rosters: plan.rosters, updatedAt: now });
    await appendHistory([
      logEntry({
        orderId, action: 'roster_changed',
        summary: archived ? `${plan.label} archived (${plan.rows} players kept)` : `${plan.label} brought back`,
        actorEmail: actor.email, actorName: actor.name,
      }),
    ]);
  },

  async getRosterRows(orderId, rosterId) {
    const o = await orderById(orderId);
    if (!o) return null;
    const all = await rosterOf(orderId);
    if (!listRosters(o, all).some((v) => v.id === rosterId)) return null;
    return rowsOfRoster(all, rosterId);
  },

  async noteRosterRead(rosterToken, now) {
    const o = await orderByToken('roster_token', rosterToken);
    if (!o) return { allowed: false, orderId: null };
    const plan = planRosterRead(o.rosterReads ?? [], now);
    if (plan.allowed) await putOrder({ ...o, rosterReads: plan.reads });
    return { allowed: plan.allowed, orderId: o.id };
  },

  async addAsset(asset, actor) {
    const created: OrderAsset = { ...asset, id: newId() };
    const res = await supabase()
      .from(ASSETS)
      .insert({ id: created.id, order_id: created.orderId, data: created });
    if (res.error) throw new Error(`add artwork: ${res.error.message}`);

    await appendHistory([
      logEntry({
        orderId: asset.orderId, action: 'asset_added',
        summary: `Artwork added: ${asset.displayName || asset.fileName} (${asset.role})`,
        actorEmail: actor.email, actorName: actor.name,
      }),
    ]);
    return created;
  },

  async updateAssetText(assetId, text) {
    const found = await supabase().from(ASSETS).select('id, data').eq('id', assetId).maybeSingle();
    if (found.error) throw new Error(`find artwork: ${found.error.message}`);
    if (!found.data) return;
    const a = (found.data as Row<OrderAsset>).data;
    const next: OrderAsset = {
      ...a,
      ...(text.displayName !== undefined ? { displayName: text.displayName } : {}),
      ...(text.notes !== undefined ? { notes: text.notes } : {}),
    };
    const res = await supabase().from(ASSETS).update({ data: next }).eq('id', assetId);
    if (res.error) throw new Error(`rename artwork: ${res.error.message}`);
  },

  async replaceAssetFile(assetId, file, actor) {
    const found = await supabase().from(ASSETS).select('id, data').eq('id', assetId).maybeSingle();
    if (found.error) throw new Error(`find artwork: ${found.error.message}`);
    if (!found.data) return null;
    const next: OrderAsset = { ...(found.data as Row<OrderAsset>).data, fileUrl: file.fileUrl, fileName: file.fileName };
    const res = await supabase().from(ASSETS).update({ data: next }).eq('id', assetId);
    if (res.error) throw new Error(`turn photo: ${res.error.message}`);
    await appendHistory([
      logEntry({
        orderId: next.orderId, action: 'asset_rotated',
        summary: `Photo turned: ${next.displayName || next.fileName} (${next.role})`,
        actorEmail: actor.email, actorName: actor.name,
      }),
    ]);
    return next;
  },

  async removeAsset(assetId, actor) {
    const found = await supabase().from(ASSETS).select('id, data').eq('id', assetId).maybeSingle();
    if (found.error) throw new Error(`find artwork: ${found.error.message}`);
    if (!found.data) return;
    const a = (found.data as Row<OrderAsset>).data;

    const res = await supabase().from(ASSETS).delete().eq('id', assetId);
    if (res.error) throw new Error(`remove artwork: ${res.error.message}`);

    await appendHistory([
      logEntry({
        orderId: a.orderId, action: 'asset_removed',
        summary: `Artwork removed: ${a.displayName || a.fileName} (${a.role})`,
        actorEmail: actor.email, actorName: actor.name,
      }),
    ]);
  },

  /* ---------------- public, token-addressed, redacted ---------------- */

  async getByShareToken(token): Promise<PublicOrderView | null> {
    const o = await orderByToken('share_token', token);
    if (!o) return null;
    const [all, assets, history, subs] = await Promise.all([rosterOf(o.id), assetsOf(o.id), this.getHistory(o.id), submissionsOf(o.id)]);
    return publicViewOf(o, activeRows(o, all), assets, history, subs);
  },

  async getByFactoryToken(token) {
    const o = await orderByToken('factory_token', token);
    if (!o) return null;
    const [all, assets] = await Promise.all([rosterOf(o.id), assetsOf(o.id)]);
    return factoryViewOf(o, activeRows(o, all), assets);
  },

  async getByRosterToken(token) {
    const o = await orderByToken('roster_token', token);
    if (!o) return null;
    const [all, history] = await Promise.all([rosterOf(o.id), this.getHistory(o.id)]);
    return rosterLinkView(o, activeRows(o, all).length, history);
  },

  async submitClientRoster(token, submission) {
    const o = await orderByToken('roster_token', token);
    if (!o) throw new Error('Invalid link');

    // The roster and artwork are hidden once the order is in production, but
    // hiding a form does not stop a POST from a tab that was open beforehand.
    // Checked here, at the write, where it cannot be skipped: every section
    // this carries must still be open (openClientSections in logic.ts).
    assertSectionsOpen(o.status, submission.sections);

    const previous = await this.getLatestSubmissionByRosterToken(token);
    const created = buildSubmission(o.id, previous, submission);

    const res = await supabase()
      .from(SUBMISSIONS)
      .insert({ id: created.id, order_id: o.id, data: created });
    if (res.error) {
      /*
       * (order_id, revision) is unique, so two submissions racing for the same
       * revision number collide here rather than silently overwriting one
       * another. Say so plainly — the customer just needs to send it again.
       */
      if (res.error.code === '23505') {
        throw new Error('That was submitted twice at once — please send it again.');
      }
      throw new Error(`save submission: ${res.error.message}`);
    }

    await appendHistory(submissionLogEntries(created, o.teamName));
  },

  async acceptSubmission(submissionId, actor) {
    const found = await supabase()
      .from(SUBMISSIONS).select('id, data').eq('id', submissionId).maybeSingle();
    if (found.error) throw new Error(`find submission: ${found.error.message}`);
    if (!found.data) return;

    const s = healSubmission((found.data as Row<ClientRosterSubmission>).data);
    // Declined or put aside: it can't be accepted (bring an archived one back first).
    if (!isPendingSubmission(s)) return;

    const order = await orderById(s.orderId, true);
    if (!order) return;

    const [roster, assets] = await Promise.all([rosterOf(s.orderId), assetsOf(s.orderId)]);
    const plan = planAcceptance(s, order, roster, assets);

    /*
     * Ordered so a failure part-way is recoverable: the new rows go in first,
     * and the submission is only marked accepted once they're all there. Fail
     * before that and the submission is still pending, so accepting again
     * finishes the job — at worst duplicating rows, which are visible and
     * deletable. Marking it accepted first would strand the contents.
     */
    if (plan.roster.length) {
      const res = await supabase().from(ROSTER).insert(
        plan.roster.map((r) => ({ id: r.id, order_id: r.orderId, data: r })),
      );
      if (res.error) throw new Error(`add submitted players: ${res.error.message}`);
    }
    // Nothing is deleted: a team's roster is a roster of its own, and the
    // previous one stays until Keenan deletes it.
    if (plan.assets.length) {
      const res = await supabase().from(ASSETS).insert(
        plan.assets.map((a) => ({ id: a.id, order_id: a.orderId, data: a })),
      );
      if (res.error) throw new Error(`add submitted artwork: ${res.error.message}`);
    }

    const after: Order = { ...order, ...plan.orderPatch, updatedAt: new Date().toISOString() };
    await putOrder(after);

    s.acceptedAt = after.updatedAt;
    const marked = await supabase()
      .from(SUBMISSIONS).update({ data: s }).eq('id', submissionId);
    if (marked.error) throw new Error(`mark submission accepted: ${marked.error.message}`);

    await appendHistory([
      logEntry({
        orderId: s.orderId, action: 'submission_accepted',
        summary: plan.summary,
        actorEmail: actor.email, actorName: actor.name,
      }),
    ]);
  },

  async submitClientDetailsByShareToken(token, submission) {
    const o = await orderByToken('share_token', token);
    if (!o || !o.rosterToken) throw new Error('Invalid link');
    // Same write as the form's, so the same checks and the same history lines.
    await this.submitClientRoster(o.rosterToken, submission);
  },

  async getLatestSubmissionByRosterToken(token) {
    const o = await orderByToken('roster_token', token);
    if (!o) return null;
    const res = await supabase()
      .from(SUBMISSIONS)
      .select('id, data')
      .eq('order_id', o.id)
      .order('revision', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (res.error) throw new Error(`load latest submission: ${res.error.message}`);
    return res.data ? healSubmission((res.data as Row<ClientRosterSubmission>).data) : null;
  },

  async addPageNote(via, input) {
    const o = await orderByToken(via.sheet === 'team' ? 'share_token' : 'factory_token', via.token);
    if (!o) return null;
    const existing = await noteEntriesOf(o.id);
    if (existing.filter((h) => h.action === 'page_note' && h.note?.from === via.sheet).length >= NOTE_MAX_PER_SHEET) return null;
    const entry = pageNoteEntry(o, via.sheet, input);
    await appendHistory([entry]);
    return { note: entry.note!, orderId: o.id, teamName: o.teamName };
  },

  async pageNotesByToken(via) {
    const o = await orderByToken(via.sheet === 'team' ? 'share_token' : 'factory_token', via.token);
    if (!o) return [];
    return pageNotesOf(await noteEntriesOf(o.id)).filter((n) => n.from === via.sheet).map(noteForSheet);
  },

  async pageNotes(orderId) {
    return pageNotesOf(await noteEntriesOf(orderId));
  },

  async setPageNoteArchived(orderId, noteId, archived, actor, reason = '') {
    await appendHistory([noteArchiveEntry(orderId, noteId, archived, actor, reason)]);
  },

  async openPageNoteCounts() {
    const res = await supabase()
      .from(HISTORY)
      .select('id, data')
      .in('data->>action', [...NOTE_ACTIONS]);
    return openNoteCounts(rows<ChangeLogEntry>(unwrap(res, 'load sheet notes')));
  },

  async setSubmissionArchived(submissionId, archived, actor) {
    const found = await supabase()
      .from(SUBMISSIONS).select('id, data').eq('id', submissionId).maybeSingle();
    if (found.error) throw new Error(`find submission: ${found.error.message}`);
    if (!found.data) return;
    const s = healSubmission((found.data as Row<ClientRosterSubmission>).data);
    if (Boolean(s.archivedAt) === archived) return;
    s.archivedAt = archived ? new Date().toISOString() : null;
    const res = await supabase().from(SUBMISSIONS).update({ data: s }).eq('id', submissionId);
    if (res.error) throw new Error(`archive submission: ${res.error.message}`);
    await appendHistory([submissionArchiveEntry(s, archived, actor)]);
  },

  async declineSubmission(submissionId, reason, actor) {
    const found = await supabase()
      .from(SUBMISSIONS).select('id, data').eq('id', submissionId).maybeSingle();
    if (found.error) throw new Error(`find submission: ${found.error.message}`);
    if (!found.data) return;
    const s = healSubmission((found.data as Row<ClientRosterSubmission>).data);
    if (!isPendingSubmission(s)) return;
    s.declinedAt = new Date().toISOString();
    s.declineReason = reason;
    const res = await supabase().from(SUBMISSIONS).update({ data: s }).eq('id', submissionId);
    if (res.error) throw new Error(`decline submission: ${res.error.message}`);
    await appendHistory([declineEntry(s, reason, actor)]);
  },

  async getHistory(orderId) {
    const res = await supabase()
      .from(HISTORY)
      .select('id, data')
      .eq('order_id', orderId)
      .order('at', { ascending: false });
    return rows<ChangeLogEntry>(unwrap(res, 'load history'));
  },

  async recordCustomerEmail(orderId, record, actor) {
    const o = await orderById(orderId, true);
    if (!o) throw new Error(`Order ${orderId} not found`);
    o.customerEmails = [...(o.customerEmails ?? []), record];
    o.updatedAt = new Date().toISOString();
    await putOrder(o);
    await appendHistory([
      logEntry({
        orderId, action: 'customer_emailed',
        summary: `Emailed ${record.to}: ${UPDATE_STAGE_LABEL[record.stage]}`,
        actorEmail: actor.email, actorName: actor.name,
      }),
    ]);
  },

  async listUsers() {
    const res = await supabase().from(USERS).select('id, data');
    return rows<AppUser>(unwrap(res, 'list users'));
  },

  /* Settings ----------------------------------------------------------- */

  async historyByActions(orderIds, actions) {
    if (orderIds && orderIds.length === 0) return [];
    const out: ChangeLogEntry[] = [];
    // Ids in chunks (a long .in() list overflows the URL); 1000 rows a page.
    const chunks = orderIds ? Array.from({ length: Math.ceil(orderIds.length / 150) }, (_, i) => orderIds.slice(i * 150, i * 150 + 150)) : [null];
    for (const ids of chunks) {
      for (let from = 0; ; from += 1000) {
        let q = supabase().from(HISTORY).select('id, data').in('data->>action', [...actions]).order('id').range(from, from + 999);
        if (ids) q = q.in('order_id', ids);
        const page = rows<ChangeLogEntry>(unwrap(await q, 'load factory history'));
        out.push(...page);
        if (page.length < 1000) break;
      }
    }
    return out;
  },

  async appendLog(entries) {
    await appendHistory(entries);
  },

  async getFinanceLedger() {
    const res = await supabase().from(SETTINGS).select('data').eq('id', 'finance-ledger').maybeSingle();
    if (res.error) throw new Error(`load finance ledger: ${res.error.message}`);
    return res.data?.data ?? null;
  },

  async saveFinanceLedger(ledger) {
    const res = await supabase().from(SETTINGS).upsert({ id: 'finance-ledger', data: ledger });
    if (res.error) throw new Error(`save finance ledger: ${res.error.message}`);
  },

  async getFactoryGate() {
    const res = await supabase().from(SETTINGS).select('data').eq('id', 'factory-gate').maybeSingle();
    if (res.error) throw new Error(`load factory gate: ${res.error.message}`);
    return res.data?.data ?? null;
  },

  async saveFactoryGate(state) {
    const res = await supabase().from(SETTINGS).upsert({ id: 'factory-gate', data: state });
    if (res.error) throw new Error(`save factory gate: ${res.error.message}`);
  },

  async getSettings() {
    const res = await supabase().from(SETTINGS).select('data').eq('id', 'app').maybeSingle();
    if (res.error) {
      const err = res.error as { code?: string; message: string };
      // A missing app_settings table (not yet migrated, or a fresh project)
      // must not take the whole page down — fall back to the defaults.
      const tableMissing =
        err.code === '42P01' ||
        err.code === 'PGRST205' ||
        (/app_settings/i.test(err.message) && /does not exist|could not find/i.test(err.message));
      if (tableMissing) {
        console.error(`[settings] app_settings table not found, using defaults: ${err.message}`);
        return healSettings(null);
      }
      throw new Error(`load settings: ${err.message}`);
    }
    return healSettings((res.data?.data as Partial<AppSettings> | undefined) ?? null);
  },

  async saveSettings(settings, _actor) {
    const res = await supabase().from(SETTINGS).upsert({ id: 'app', data: healSettings(settings) });
    if (res.error) throw new Error(`save settings: ${res.error.message}`);
  },

  /* Sales ------------------------------------------------------------ */

  async listCallLists() {
    const res = await supabase()
      .from(CALL_LISTS)
      .select('id, data')
      .is('deleted_at', null)
      .order('created_at', { ascending: false });
    return rows<CallList>(unwrap(res, 'list call lists')).map(healCallList);
  },

  async getCallList(id) {
    // The child reads are keyed by the list id alone, so all four go at once.
    const [found, cs, gs, ss] = await Promise.all([
      supabase().from(CALL_LISTS).select('id, data').eq('id', id).is('deleted_at', null).maybeSingle(),
      supabase().from(CALL_CONTACTS).select('id, data').eq('list_id', id).order('sort_order').order('created_at'),
      supabase().from(CALL_LOGS).select('id, data').eq('list_id', id).order('started_at', { ascending: false }),
      supabase().from(CALL_SESSIONS).select('id, data').eq('list_id', id).order('started_at', { ascending: false }),
    ]);
    if (found.error) throw new Error(`find call list: ${found.error.message}`);
    if (!found.data) return null;
    const list = healCallList((found.data as Row<CallList>).data);
    return {
      list,
      contacts: rows<Contact>(unwrap(cs, 'load contacts')).map(healContact),
      logs: rows<CallLog>(unwrap(gs, 'load call logs')).map(healCallLog),
      sessions: rows<CallSession>(unwrap(ss, 'load call sessions')).map(healCallSession),
    };
  },

  async getContact(id) {
    return contactById(id);
  },

  async latestCallLogFor(contactId) {
    const res = await supabase()
      .from(CALL_LOGS)
      .select('id, data')
      .eq('contact_id', contactId)
      .order('started_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (res.error) throw new Error(`find call log: ${res.error.message}`);
    return res.data ? healCallLog((res.data as Row<CallLog>).data) : null;
  },

  /*
   * List row first, then contacts. A failure after the first step leaves an
   * empty list — visible on the Sales page and deletable. The other order
   * would leave orphan contacts nobody can see.
   */
  async createCallList(list, _actor) {
    await putCallList(list);
    return list;
  },

  async updateCallList(list, _actor) {
    await putCallList(list);
  },

  /* List first, then filled-in contacts, then new contacts. See repository.ts. */
  async applyImport(list, newContacts, updatedContacts, _actor) {
    await putCallList(list);
    await putContacts(updatedContacts);
    await putContacts(newContacts);
  },

  /*
   * Log first, then the contact, then the other contacts' flag changes, then
   * the new contact. See repository.ts — a failure after the log leaves a
   * contact that looks uncalled (you might ring twice); the other order loses
   * the notes. A referral or named manager is also inside the log, so a
   * failure before the last step is still visible in history.
   */
  async addCallLog(log, contactPatch, newContact, _actor, extraPatches = []) {
    await putCallLog(log);
    const before = await contactById(log.contactId);
    if (!before) throw new Error(`Contact ${log.contactId} not found`);
    await putContacts([{ ...before, ...contactPatch }]);
    for (const { id, patch } of extraPatches) {
      const other = await contactById(id);
      if (other) await putContacts([{ ...other, ...patch, updatedAt: log.endedAt }]);
    }
    if (newContact) await putContacts([newContact]);
  },

  async updateCallLog(log, contactPatch, _actor) {
    await putCallLog(log);
    const before = await contactById(log.contactId);
    if (!before) throw new Error(`Contact ${log.contactId} not found`);
    await putContacts([{ ...before, ...contactPatch }]);
  },

  async updateContact(id, patch, _actor) {
    const before = await contactById(id);
    if (!before) throw new Error(`Contact ${id} not found`);
    const after: Contact = { ...before, ...patch, updatedAt: new Date().toISOString() };
    await putContacts([after]);
    return after;
  },

  /* Logs first, then the contact. See repository.ts. */
  async deleteContact(id, _actor) {
    const logs = await supabase().from(CALL_LOGS).delete().eq('contact_id', id);
    if (logs.error) throw new Error(`delete call logs: ${logs.error.message}`);
    const row = await supabase().from(CALL_CONTACTS).delete().eq('id', id);
    if (row.error) throw new Error(`delete contact: ${row.error.message}`);
  },

  async softDeleteCallList(id, _actor) {
    const found = await supabase().from(CALL_LISTS).select('id, data').eq('id', id).maybeSingle();
    if (found.error) throw new Error(`find call list: ${found.error.message}`);
    if (!found.data) throw new Error(`Call list ${id} not found`);
    const l = healCallList((found.data as Row<CallList>).data);
    l.deletedAt = new Date().toISOString();
    l.updatedAt = l.deletedAt;
    await putCallList(l);
  },

  /* Sales — sessions ------------------------------------------------- */

  async listCallSessions(listId) {
    const res = await supabase()
      .from(CALL_SESSIONS)
      .select('id, data')
      .eq('list_id', listId)
      .order('started_at', { ascending: false });
    return rows<CallSession>(unwrap(res, 'list call sessions')).map(healCallSession);
  },

  async createCallSession(session, _actor) {
    await putCallSession(session);
    return session;
  },

  async endCallSession(id, endedAt, _actor) {
    const found = await supabase().from(CALL_SESSIONS).select('id, data').eq('id', id).maybeSingle();
    if (found.error) throw new Error(`find call session: ${found.error.message}`);
    if (!found.data) throw new Error(`Session ${id} not found`);
    const s = healCallSession((found.data as Row<CallSession>).data);
    s.endedAt = endedAt;
    s.updatedAt = endedAt;
    await putCallSession(s);
  },
};


export { newToken };
