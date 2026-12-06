import { promises as fs } from 'fs';
import path from 'path';
import type {
  AppSettings, AppUser, CallList, CallLog, CallSession, ChangeLogEntry, ClientRosterSubmission, Contact, Order,
  OrderAsset, RosterEntry,
} from '@/lib/types';
import { UPDATE_STAGE_LABEL } from '@/lib/types';
import { newId, newToken, blankOrder } from '@/lib/order-utils';
import type {
  Actor, CallListBundle, OrderBundle, OrderListFilters, PublicOrderView, Repository,
} from './repository';
import {
  approvalLogEntry, assertSectionsOpen, buildSubmission, healOrder, healRosterEntry, healSettings, healSubmission, logEntry, matchesSearch, planAcceptance, planRosterRead, factoryViewOf, publicViewOf, rosterLinkView, submissionLogEntries, updateLogEntries, stampCompletion,
} from './logic';
import {
  activeRosterIdOf, activeRows, listRosters, planArchiveRoster, planDeleteRoster, planNewRoster, planUseRoster, rosterLabel, rowsOfRoster,
} from '@/lib/roster-versions';
import { today } from '@/lib/dates';
import { healCallList, healCallLog, healCallSession, healContact } from './sales-logic';
import { seedDatabase } from './seed';
import { NOTE_ACTIONS, NOTE_MAX_PER_SHEET, noteForSheet, openNoteCounts, pageNotesOf } from '@/lib/page-notes';
import { declineEntry, isPendingSubmission, noteArchiveEntry, pageNoteEntry, submissionArchiveEntry } from './logic';

/**
 * File-backed store. Lets the app run with no database at all, which is how it
 * gets developed locally.
 *
 * The rules — what gets logged, what a customer sees, what accepting a
 * submission does — are NOT here. They're in ./logic.ts, shared with the
 * Supabase store. This file is only about reading and writing a JSON file.
 *
 * NOT for production: no concurrency control beyond a single-process write
 * queue, and a serverless host has no writable disk anyway.
 */

export interface Database {
  orders: Order[];
  roster: RosterEntry[];
  assets: OrderAsset[];
  submissions: ClientRosterSubmission[];
  history: ChangeLogEntry[];
  users: AppUser[];
  callLists: CallList[];
  callContacts: Contact[];
  callLogs: CallLog[];
  callSessions: CallSession[];
  settings?: AppSettings;
  /** The factory door's lockout state — lib/factory/gate.ts. */
  factoryGate?: unknown;
  financeLedger?: unknown;
}

/** PPC_DATA_DIR lets the e2e run point at a throwaway directory instead of data/. */
const DATA_DIR = process.env.PPC_DATA_DIR || path.join(process.cwd(), 'data');
const DATA_FILE = path.join(DATA_DIR, 'db.json');

/**
 * State lives on globalThis, not in module scope.
 *
 * Next bundles route handlers and pages separately, so a plain module-level
 * `let cache` gives each route its own copy. That bit us: creating an order in
 * one route wrote to that instance's cache, and the edit page read a different,
 * stale one and 404'd on an order that existed.
 *
 * The mtime check is the second half of the fix — even a shared cache goes
 * stale if anything else touches the file.
 */
interface StoreState {
  cache: Database | null;
  mtimeMs: number;
  writeQueue: Promise<unknown>;
}

const g = globalThis as unknown as { __ppcStore?: StoreState };
const state: StoreState = (g.__ppcStore ??= {
  cache: null,
  mtimeMs: 0,
  writeQueue: Promise.resolve(),
});

function heal(db: Database): Database {
  db.orders.forEach(healOrder);
  db.submissions.forEach(healSubmission);
  db.roster.forEach(healRosterEntry);
  (db.callLists ??= []).forEach(healCallList);
  (db.callContacts ??= []).forEach(healContact);
  (db.callLogs ??= []).forEach(healCallLog);
  (db.callSessions ??= []).forEach(healCallSession);
  db.settings = healSettings(db.settings);
  return db;
}

async function load(): Promise<Database> {
  try {
    const stat = await fs.stat(DATA_FILE);
    if (state.cache && stat.mtimeMs === state.mtimeMs) return state.cache;
    const raw = await fs.readFile(DATA_FILE, 'utf8');
    state.cache = heal(JSON.parse(raw) as Database);
    state.mtimeMs = stat.mtimeMs;
  } catch {
    if (state.cache) return state.cache;
    state.cache = heal(seedDatabase());
    await persist(state.cache);
  }
  return state.cache!;
}

async function persist(db: Database): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(DATA_FILE, JSON.stringify(db, null, 2), 'utf8');
  state.cache = db;
  state.mtimeMs = (await fs.stat(DATA_FILE)).mtimeMs;
}

/** Serialise writes so two requests can't clobber the file. */
function withWrite<T>(fn: (db: Database) => Promise<T> | T): Promise<T> {
  const next = state.writeQueue.then(async () => {
    const db = await load();
    const result = await fn(db);
    await persist(db);
    return result;
  });
  state.writeQueue = next.catch(() => undefined);
  return next;
}

export const jsonStore: Repository = {
  async listOrders(filters: OrderListFilters = {}) {
    const db = await load();
    const { search = '', status = 'all', includeCompleted = false } = filters;

    return db.orders
      .filter((o) => !o.deletedAt)
      .filter((o) => (includeCompleted ? true : o.status !== 'completed'))
      .filter((o) => (status === 'all' ? true : o.status === status))
      .filter((o) => matchesSearch(o, search))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  },

  async getOrder(id: string): Promise<OrderBundle | null> {
    const db = await load();
    const order = db.orders.find((o) => o.id === id && !o.deletedAt);
    if (!order) return null;
    const all = db.roster.filter((r) => r.orderId === id).sort((a, b) => a.sortOrder - b.sortOrder);
    return {
      order,
      roster: activeRows(order, all),
      rosters: listRosters(order, all),
      assets: db.assets.filter((a) => a.orderId === id).sort((a, b) => a.slot - b.slot),
      submissions: db.submissions
        .filter((s) => s.orderId === id)
        .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt)),
    };
  },

  async getOrderRow(id) {
    const db = await load();
    return db.orders.find((o) => o.id === id && !o.deletedAt) ?? null;
  },

  async rostersForOrders(orders) {
    const db = await load();
    const wanted = new Set(orders.map((o) => o.id));
    const byOrder = new Map<string, RosterEntry[]>();
    for (const r of db.roster) {
      if (!wanted.has(r.orderId)) continue;
      const list = byOrder.get(r.orderId);
      if (list) list.push(r); else byOrder.set(r.orderId, [r]);
    }
    const out: Record<string, RosterEntry[]> = {};
    for (const o of orders) {
      const all = (byOrder.get(o.id) ?? []).sort((a, b) => a.sortOrder - b.sortOrder);
      out[o.id] = activeRows(o, all);
    }
    return out;
  },

  async createOrder(patch, actor) {
    return withWrite((db) => {
      const order: Order = { ...blankOrder(), ...patch };
      order.createdAt = new Date().toISOString();
      order.updatedAt = order.createdAt;
      db.orders.push(order);
      db.history.push(
        logEntry({
          orderId: order.id,
          action: 'order_created',
          summary: `Order created${order.teamName ? ` for ${order.teamName}` : ''}`,
          actorEmail: actor.email,
          actorName: actor.name,
        }),
      );
      return order;
    });
  },

  async updateOrder(id, patch, actor) {
    return withWrite((db) => {
      const idx = db.orders.findIndex((o) => o.id === id);
      if (idx === -1) throw new Error(`Order ${id} not found`);
      const before = db.orders[idx];
      patch = stampCompletion(before, patch, today());

      db.history.push(...updateLogEntries(before, patch, actor));

      const after: Order = { ...before, ...patch, updatedAt: new Date().toISOString() };
      const approval = approvalLogEntry(before, after, actor);
      if (approval) db.history.push(approval);

      db.orders[idx] = after;
      return after;
    });
  },

  async softDeleteOrder(id, actor) {
    await withWrite((db) => {
      const o = db.orders.find((x) => x.id === id);
      if (!o) return;
      o.deletedAt = new Date().toISOString();
      o.updatedAt = o.deletedAt;
      db.history.push(
        logEntry({
          orderId: id, action: 'order_deleted',
          summary: 'Order moved to trash',
          actorEmail: actor.email, actorName: actor.name,
        }),
      );
    });
  },

  async restoreOrder(id, actor) {
    await withWrite((db) => {
      const o = db.orders.find((x) => x.id === id);
      if (!o) return;
      o.deletedAt = null;
      o.updatedAt = new Date().toISOString();
      db.history.push(
        logEntry({
          orderId: id, action: 'order_restored',
          summary: 'Order restored from trash',
          actorEmail: actor.email, actorName: actor.name,
        }),
      );
    });
  },

  async replaceRoster(orderId, entries, actor, rosterId) {
    return withWrite((db) => {
      const o = db.orders.find((x) => x.id === orderId);
      if (!o) throw new Error(`Order ${orderId} not found`);
      const active = activeRosterIdOf(o);
      // Refused rather than written into the wrong roster: see the interface.
      if (rosterId !== undefined && rosterId !== active) {
        throw new Error('A different roster has been put in use since this page loaded. Reload the page.');
      }
      const mine = (r: RosterEntry) => r.orderId === orderId && rowsOfRoster([r], active).length === 1;
      const before = db.roster.filter(mine).length;
      db.roster = db.roster.filter((r) => !mine(r));
      const normalised = entries.map((e, i) => ({ ...e, orderId, sortOrder: i, rosterId: o.activeRosterId || '' }));
      db.roster.push(...normalised);
      db.history.push(
        logEntry({
          orderId, action: 'roster_changed',
          fromValue: `${before} players`,
          toValue: `${normalised.length} players`,
          summary: `Roster updated: ${before} → ${normalised.length} players`,
          actorEmail: actor.email, actorName: actor.name,
        }),
      );
      o.updatedAt = new Date().toISOString();
      return normalised;
    });
  },

  async createRoster(orderId, init, entries, actor) {
    return withWrite((db) => {
      const o = db.orders.find((x) => x.id === orderId && !x.deletedAt);
      if (!o) throw new Error(`Order ${orderId} not found`);
      const all = db.roster.filter((r) => r.orderId === orderId);
      const plan = planNewRoster(o, all, init, { newId: newId(), now: new Date().toISOString() });
      const rows = entries.map((e, i) => ({ ...e, orderId, sortOrder: i, rosterId: plan.version.id }));
      db.roster.push(...rows);
      o.rosters = plan.rosters;
      o.activeRosterId = plan.activeRosterId;
      o.rosterNumbersUsed = plan.numbersUsed;
      o.updatedAt = new Date().toISOString();
      db.history.push(
        logEntry({
          orderId, action: 'roster_changed',
          toValue: `${rows.length} players`,
          summary: `${rosterLabel(plan.version)} added${init.fileName ? ` from ${init.fileName}` : ''} (${rows.length} players) and put in use`,
          actorEmail: actor.email, actorName: actor.name,
        }),
      );
      return plan.version;
    });
  },

  async useRoster(orderId, rosterId, actor) {
    await withWrite((db) => {
      const o = db.orders.find((x) => x.id === orderId && !x.deletedAt);
      if (!o) throw new Error(`Order ${orderId} not found`);
      const all = db.roster.filter((r) => r.orderId === orderId);
      const plan = planUseRoster(o, all, rosterId);
      if (!plan.ok) throw new Error(plan.error);
      o.rosters = plan.rosters;
      o.activeRosterId = plan.activeRosterId;
      o.updatedAt = new Date().toISOString();
      const v = plan.rosters.find((x) => x.id === rosterId)!;
      db.history.push(
        logEntry({
          orderId, action: 'roster_changed',
          summary: `${rosterLabel(v)} put in use`,
          actorEmail: actor.email, actorName: actor.name,
        }),
      );
    });
  },

  async deleteRoster(orderId, rosterId, actor) {
    await withWrite((db) => {
      const o = db.orders.find((x) => x.id === orderId && !x.deletedAt);
      if (!o) throw new Error(`Order ${orderId} not found`);
      const all = db.roster.filter((r) => r.orderId === orderId);
      const label = listRosters(o, all).find((v) => v.id === rosterId)?.label ?? 'Roster';
      const plan = planDeleteRoster(o, all, rosterId);
      if (!plan.ok) throw new Error(plan.error);
      const gone = new Set(plan.deleteRowIds);
      db.roster = db.roster.filter((r) => !gone.has(r.id));
      o.rosters = plan.rosters;
      o.updatedAt = new Date().toISOString();
      db.history.push(
        logEntry({
          orderId, action: 'roster_changed',
          fromValue: `${gone.size} players`,
          summary: `${label} deleted (${gone.size} players)`,
          actorEmail: actor.email, actorName: actor.name,
        }),
      );
    });
  },

  async setRosterArchived(orderId, rosterId, archived, actor) {
    await withWrite((db) => {
      const o = db.orders.find((x) => x.id === orderId && !x.deletedAt);
      if (!o) throw new Error(`Order ${orderId} not found`);
      const now = new Date().toISOString();
      const plan = planArchiveRoster(o, db.roster.filter((r) => r.orderId === orderId), rosterId, archived ? now : null);
      if (!plan.ok) throw new Error(plan.error);
      o.rosters = plan.rosters;
      o.updatedAt = now;
      db.history.push(
        logEntry({
          orderId, action: 'roster_changed',
          summary: archived ? `${plan.label} archived (${plan.rows} players kept)` : `${plan.label} brought back`,
          actorEmail: actor.email, actorName: actor.name,
        }),
      );
    });
  },

  async getRosterRows(orderId, rosterId) {
    const db = await load();
    const o = db.orders.find((x) => x.id === orderId && !x.deletedAt);
    if (!o) return null;
    const all = db.roster.filter((r) => r.orderId === orderId).sort((a, b) => a.sortOrder - b.sortOrder);
    if (!listRosters(o, all).some((v) => v.id === rosterId)) return null;
    return rowsOfRoster(all, rosterId);
  },

  async noteRosterRead(rosterToken, now) {
    return withWrite((db) => {
      const o = db.orders.find((x) => x.rosterToken === rosterToken && !x.deletedAt);
      if (!o) return { allowed: false, orderId: null };
      const plan = planRosterRead(o.rosterReads ?? [], now);
      if (plan.allowed) o.rosterReads = plan.reads;
      return { allowed: plan.allowed, orderId: o.id };
    });
  },

  async addAsset(asset, actor) {
    return withWrite((db) => {
      const created: OrderAsset = { ...asset, id: newId() };
      db.assets.push(created);
      db.history.push(
        logEntry({
          orderId: asset.orderId, action: 'asset_added',
          summary: `Artwork added: ${asset.displayName || asset.fileName} (${asset.role})`,
          actorEmail: actor.email, actorName: actor.name,
        }),
      );
      return created;
    });
  },

  async updateAssetText(assetId, text) {
    await withWrite((db) => {
      const a = db.assets.find((x) => x.id === assetId);
      if (!a) return;
      if (text.displayName !== undefined) a.displayName = text.displayName;
      if (text.notes !== undefined) a.notes = text.notes;
    });
  },

  async replaceAssetFile(assetId, file, actor) {
    return withWrite((db) => {
      const a = db.assets.find((x) => x.id === assetId);
      if (!a) return null;
      a.fileUrl = file.fileUrl;
      a.fileName = file.fileName;
      db.history.push(
        logEntry({
          orderId: a.orderId, action: 'asset_rotated',
          summary: `Photo turned: ${a.displayName || a.fileName} (${a.role})`,
          actorEmail: actor.email, actorName: actor.name,
        }),
      );
      return { ...a };
    });
  },

  async removeAsset(assetId, actor) {
    await withWrite((db) => {
      const a = db.assets.find((x) => x.id === assetId);
      if (!a) return;
      db.assets = db.assets.filter((x) => x.id !== assetId);
      db.history.push(
        logEntry({
          orderId: a.orderId, action: 'asset_removed',
          summary: `Artwork removed: ${a.displayName || a.fileName} (${a.role})`,
          actorEmail: actor.email, actorName: actor.name,
        }),
      );
    });
  },

  /* ---------------- public, token-addressed, redacted ---------------- */

  async getByShareToken(token): Promise<PublicOrderView | null> {
    const db = await load();
    const o = db.orders.find((x) => x.shareToken === token && !x.deletedAt);
    if (!o) return null;
    return publicViewOf(
      o,
      activeRows(o, db.roster.filter((r) => r.orderId === o.id)),
      db.assets.filter((a) => a.orderId === o.id),
      db.history.filter((h) => h.orderId === o.id),
      db.submissions.filter((s) => s.orderId === o.id),
    );
  },

  async getByFactoryToken(token) {
    if (!token) return null;
    const db = await load();
    const o = db.orders.find((x) => x.factoryToken === token && !x.deletedAt);
    if (!o) return null;
    return factoryViewOf(
      o,
      activeRows(o, db.roster.filter((r) => r.orderId === o.id)),
      db.assets.filter((a) => a.orderId === o.id),
    );
  },

  async getByRosterToken(token) {
    const db = await load();
    const o = db.orders.find((x) => x.rosterToken === token && !x.deletedAt);
    if (!o) return null;
    return rosterLinkView(o, activeRows(o, db.roster.filter((r) => r.orderId === o.id)).length, db.history.filter((h) => h.orderId === o.id));
  },

  async submitClientRoster(token, submission) {
    await withWrite((db) => {
      const o = db.orders.find((x) => x.rosterToken === token && !x.deletedAt);
      if (!o) throw new Error('Invalid link');
      // Same rule as the Supabase store, enforced at the write: every section
      // this carries must still be open. See openClientSections in logic.ts.
      assertSectionsOpen(o.status, submission.sections);
      const previous = db.submissions
        .filter((x) => x.orderId === o.id)
        .sort((a, b) => a.submittedAt.localeCompare(b.submittedAt))
        .pop();

      const created = buildSubmission(o.id, previous, submission);
      db.submissions.push(created);
      db.history.push(...submissionLogEntries(created, o.teamName));
    });
  },

  async acceptSubmission(submissionId, actor) {
    await withWrite((db) => {
      const s = db.submissions.find((x) => x.id === submissionId);
      // Declined or put aside: it can't be accepted (bring an archived one back first).
      if (!s || !isPendingSubmission(s)) return;
      const order = db.orders.find((o) => o.id === s.orderId);
      if (!order) return;

      const plan = planAcceptance(
        s,
        order,
        db.roster.filter((r) => r.orderId === s.orderId),
        db.assets.filter((a) => a.orderId === s.orderId),
      );

      // A team's roster becomes its own roster; nothing already on the order is removed.
      db.roster.push(...plan.roster);
      db.assets.push(...plan.assets);
      Object.assign(order, plan.orderPatch);

      order.updatedAt = new Date().toISOString();
      s.acceptedAt = order.updatedAt;
      db.history.push(
        logEntry({
          orderId: s.orderId, action: 'submission_accepted',
          summary: plan.summary,
          actorEmail: actor.email, actorName: actor.name,
        }),
      );
    });
  },

  async submitClientDetailsByShareToken(token, submission) {
    const db = await load();
    const o = db.orders.find((x) => x.shareToken === token && !x.deletedAt);
    if (!o || !o.rosterToken) throw new Error('Invalid link');
    // Same write as the form's, so the same checks and the same history lines.
    await this.submitClientRoster(o.rosterToken, submission);
  },

  async getLatestSubmissionByRosterToken(token) {
    const db = await load();
    const o = db.orders.find((x) => x.rosterToken === token && !x.deletedAt);
    if (!o) return null;
    return (
      db.submissions
        .filter((s) => s.orderId === o.id)
        .sort((a, b) => a.submittedAt.localeCompare(b.submittedAt))
        .pop() ?? null
    );
  },

  async addPageNote(via, input) {
    return withWrite((db) => {
      const tokenOf = (o: Order) => (via.sheet === 'team' ? o.shareToken : o.factoryToken);
      const o = via.token ? db.orders.find((x) => tokenOf(x) === via.token && !x.deletedAt) : undefined;
      if (!o) return null;
      const already = db.history.filter((h) => h.orderId === o.id && h.action === 'page_note' && h.note?.from === via.sheet).length;
      if (already >= NOTE_MAX_PER_SHEET) return null;
      const entry = pageNoteEntry(o, via.sheet, input);
      db.history.push(entry);
      return { note: entry.note!, orderId: o.id, teamName: o.teamName };
    });
  },

  async pageNotesByToken(via) {
    const db = await load();
    const o = via.token
      ? db.orders.find((x) => (via.sheet === 'team' ? x.shareToken : x.factoryToken) === via.token && !x.deletedAt)
      : undefined;
    if (!o) return [];
    return pageNotesOf(db.history.filter((h) => h.orderId === o.id)).filter((n) => n.from === via.sheet).map(noteForSheet);
  },

  async pageNotes(orderId) {
    const db = await load();
    return pageNotesOf(db.history.filter((h) => h.orderId === orderId));
  },

  async setPageNoteArchived(orderId, noteId, archived, actor, reason = '') {
    await withWrite((db) => {
      db.history.push(noteArchiveEntry(orderId, noteId, archived, actor, reason));
    });
  },

  async openPageNoteCounts() {
    const db = await load();
    return openNoteCounts(db.history.filter((h) => (NOTE_ACTIONS as readonly string[]).includes(h.action)));
  },

  async setSubmissionArchived(submissionId, archived, actor) {
    await withWrite((db) => {
      const s = db.submissions.find((x) => x.id === submissionId);
      if (!s || Boolean(s.archivedAt) === archived) return;
      s.archivedAt = archived ? new Date().toISOString() : null;
      db.history.push(submissionArchiveEntry(s, archived, actor));
    });
  },

  async declineSubmission(submissionId, reason, actor) {
    await withWrite((db) => {
      const s = db.submissions.find((x) => x.id === submissionId);
      if (!s || !isPendingSubmission(s)) return;
      s.declinedAt = new Date().toISOString();
      s.declineReason = reason;
      db.history.push(declineEntry(s, reason, actor));
    });
  },

  async getHistory(orderId) {
    const db = await load();
    return db.history
      .filter((h) => h.orderId === orderId)
      .sort((a, b) => b.at.localeCompare(a.at));
  },

  async recordCustomerEmail(orderId, record, actor) {
    await withWrite((db) => {
      const o = db.orders.find((x) => x.id === orderId);
      if (!o) throw new Error(`Order ${orderId} not found`);
      (o.customerEmails ??= []).push(record);
      o.updatedAt = new Date().toISOString();
      db.history.push(
        logEntry({
          orderId, action: 'customer_emailed',
          summary: `Emailed ${record.to}: ${UPDATE_STAGE_LABEL[record.stage]}`,
          actorEmail: actor.email, actorName: actor.name,
        }),
      );
    });
  },

  async listUsers() {
    const db = await load();
    return db.users;
  },

  /* Settings ----------------------------------------------------------- */

  async historyByActions(orderIds, actions) {
    const db = await load();
    const ids = orderIds ? new Set(orderIds) : null;
    return db.history.filter((h) => actions.includes(h.action) && (!ids || ids.has(h.orderId)));
  },

  async appendLog(entries) {
    if (entries.length === 0) return;
    await withWrite((db) => { db.history.push(...entries); });
  },

  async getFinanceLedger() {
    const db = await load();
    return db.financeLedger ?? null;
  },

  async saveFinanceLedger(ledger) {
    await withWrite((db) => { db.financeLedger = ledger; });
  },

  async getFactoryGate() {
    const db = await load();
    return db.factoryGate ?? null;
  },

  async saveFactoryGate(state) {
    await withWrite((db) => { db.factoryGate = state; });
  },

  async getSettings() {
    const db = await load();
    return healSettings(db.settings);
  },

  async saveSettings(settings, _actor) {
    await withWrite((db) => { db.settings = healSettings(settings); });
  },

  /* Sales ------------------------------------------------------------ */

  async listCallLists() {
    const db = await load();
    return db.callLists
      .filter((l) => !l.deletedAt)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },

  async getCallList(id): Promise<CallListBundle | null> {
    const db = await load();
    const list = db.callLists.find((l) => l.id === id && !l.deletedAt);
    if (!list) return null;
    const contacts = db.callContacts
      .filter((c) => c.listId === id)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt));
    const logs = db.callLogs
      .filter((g) => g.listId === id)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    const sessions = db.callSessions
      .filter((s) => s.listId === id)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    return { list, contacts, logs, sessions };
  },

  async getContact(id) {
    const db = await load();
    return db.callContacts.find((c) => c.id === id) ?? null;
  },

  async latestCallLogFor(contactId) {
    const db = await load();
    return db.callLogs
      .filter((g) => g.contactId === contactId)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0] ?? null;
  },

  async createCallList(list, _actor) {
    return withWrite((db) => {
      db.callLists.push(list);
      return list;
    });
  },

  async updateCallList(list, _actor) {
    await withWrite((db) => {
      const idx = db.callLists.findIndex((l) => l.id === list.id);
      if (idx === -1) throw new Error(`Call list ${list.id} not found`);
      db.callLists[idx] = list;
    });
  },

  async applyImport(list, newContacts, updatedContacts, _actor) {
    await withWrite((db) => {
      const idx = db.callLists.findIndex((l) => l.id === list.id);
      if (idx === -1) throw new Error(`Call list ${list.id} not found`);
      db.callLists[idx] = list;
      for (const u of updatedContacts) {
        const i = db.callContacts.findIndex((c) => c.id === u.id);
        if (i === -1) throw new Error(`Contact ${u.id} not found`);
        db.callContacts[i] = u;
      }
      db.callContacts.push(...newContacts);
    });
  },

  async addCallLog(log, contactPatch, newContact, _actor, extraPatches = []) {
    await withWrite((db) => {
      db.callLogs.push(log);
      const idx = db.callContacts.findIndex((c) => c.id === log.contactId);
      if (idx === -1) throw new Error(`Contact ${log.contactId} not found`);
      db.callContacts[idx] = { ...db.callContacts[idx], ...contactPatch };
      for (const { id, patch } of extraPatches) {
        const i = db.callContacts.findIndex((c) => c.id === id);
        if (i !== -1) db.callContacts[i] = { ...db.callContacts[i], ...patch, updatedAt: log.endedAt };
      }
      if (newContact) db.callContacts.push(newContact);
    });
  },

  async updateCallLog(log, contactPatch, _actor) {
    await withWrite((db) => {
      const gi = db.callLogs.findIndex((g) => g.id === log.id);
      if (gi === -1) throw new Error(`Call log ${log.id} not found`);
      db.callLogs[gi] = log;
      const ci = db.callContacts.findIndex((c) => c.id === log.contactId);
      if (ci === -1) throw new Error(`Contact ${log.contactId} not found`);
      db.callContacts[ci] = { ...db.callContacts[ci], ...contactPatch };
    });
  },

  async updateContact(id, patch, _actor) {
    return withWrite((db) => {
      const idx = db.callContacts.findIndex((c) => c.id === id);
      if (idx === -1) throw new Error(`Contact ${id} not found`);
      db.callContacts[idx] = { ...db.callContacts[idx], ...patch, updatedAt: new Date().toISOString() };
      return db.callContacts[idx];
    });
  },

  async deleteContact(id, _actor) {
    await withWrite((db) => {
      db.callLogs = db.callLogs.filter((g) => g.contactId !== id);
      db.callContacts = db.callContacts.filter((c) => c.id !== id);
    });
  },

  async softDeleteCallList(id, _actor) {
    await withWrite((db) => {
      const l = db.callLists.find((x) => x.id === id);
      if (!l) throw new Error(`Call list ${id} not found`);
      l.deletedAt = new Date().toISOString();
      l.updatedAt = l.deletedAt;
    });
  },

  /* Sales — sessions ------------------------------------------------- */

  async listCallSessions(listId) {
    const db = await load();
    return db.callSessions
      .filter((s) => s.listId === listId)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  },

  async createCallSession(session, _actor) {
    return withWrite((db) => {
      db.callSessions.push(session);
      return session;
    });
  },

  async endCallSession(id, endedAt, _actor) {
    await withWrite((db) => {
      const s = db.callSessions.find((x) => x.id === id);
      if (!s) throw new Error(`Session ${id} not found`);
      s.endedAt = endedAt;
      s.updatedAt = endedAt;
    });
  },
};


/** Test/dev helper — forget the in-memory cache. */
export function resetCache(): void {
  state.cache = null;
  state.mtimeMs = 0;
}

export { newToken };
