'use client';

import { useEffect, useMemo, useState, useSyncExternalStore, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { STATUS_META, STATUS_OPTIONS } from '@/lib/constants';
import { formatLong, today } from '@/lib/dates';
import { formatCad, listPrice } from '@/lib/pricing';
import { paymentsOn, withPayment } from '@/lib/payments';
import { isFactoryJob } from '@/lib/factory/steps';
import { ClientLinkConfig } from '@/components/order-form/client-link-config';
import { CLIENT_LINK_SECTION_META, DEFAULT_CLIENT_LINK_SECTIONS, type ClientLinkSections } from '@/lib/types';
import { dueUpdates } from '@/lib/data/customer-updates-logic';
import { upsTrackingUrl } from '@/lib/data/update-mail';
import { deleteOrder, quickOrderPhotos, saveOrder, setKeeperCounts, setOrderArchived } from '@/app/orders/actions';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { cleanMoneyText } from '@/components/order-form/fields';
import { markUpdateSentAction } from '@/app/orders/mark-sent-action';
import {
  PAYMENT_KINDS, PAYMENT_KIND_LABEL, UPDATE_STAGE_LABEL,
  type Order, type OrderStatus, type PaymentKind, type SalePrices, type UpdateStage,
} from '@/lib/types';

/**
 * Quick edit, off a double-click on a board card.
 *
 * The things that change between glances at the board — status, value, name,
 * invoice, what's been paid, whether it's gone to the factory — without
 * leaving it. Everything else is the full editor, one click away.
 *
 * Saves go through the same `saveOrder` as the editor, so the EDITABLE
 * allowlist and the history log apply exactly as they would there.
 *
 * Emails: whenever the order OWES the team an update (`dueUpdates`, the same
 * rule the order page uses), the popup lists each one with three choices.
 * "Send" goes to the order page's email panel, where the preview and any
 * amount live. "Already sent" records it so it's never asked again. "Remind
 * me later" leaves it due, so it's back the next time this opens.
 */

export type QuickEditOrder = Pick<
  Order,
  | 'id' | 'teamName' | 'invoiceNumber' | 'status' | 'orderValue' | 'trackingCode'
  | 'approvedDate' | 'approvalRecord' | 'datePaid' | 'productionStartDate' | 'productionFinishDate'
  | 'estimatedFinishDate' | 'completedAt' | 'createdAt' | 'sentToFactoryAt'
  | 'jerseyTier' | 'jerseyType' | 'sockType' | 'pantShellType' | 'sets' | 'orderMode'
  | 'stitchedSublimatedLogos' | 'shoulderCut' | 'hasCaptainPatches' | 'captainCQuantity' | 'captainAQuantity'
  | 'captainAwayCQuantity' | 'captainAwayAQuantity'
  | 'multiPanelSocks' | 'customerEmails' | 'paymentsReceived' | 'contactEmail' | 'archivedAt'
  | 'shareToken' | 'rosterToken' | 'requestClientDetails' | 'clientLinkSections' | 'requestApproval'
> & {
  /** How many jerseys Powerplay keeps of each set, in set order (the list itself stays on the server). */
  keeperCounts: number[];
};

type EditableDate = 'sentToFactoryAt' | 'productionStartDate' | 'productionFinishDate' | 'estimatedFinishDate' | 'datePaid' | 'completedAt';

/** One date in the quick menu. The pencil turns it into a date box; saving writes that one field. */
function DateRow({
  label, value, field, orderId, disabled, onSaved,
}: {
  label: string; value: string | null; field: EditableDate | null; orderId: string; disabled: boolean; onSaved: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(value ?? '');
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const save = () =>
    start(async () => {
      setError(null);
      // Typing a year passes through 0002, 0020, 0202: only a whole, sensible date (or an emptied box) is saved.
      if (text !== '' && !/^20\d\d-\d\d-\d\d$/.test(text)) return setError('Pick a full date.');
      if (text === (value ?? '')) return setEditing(false);
      const r = await saveOrder(orderId, { [field as EditableDate]: text || null } as Partial<Order>);
      if (!r.ok) return setError(r.error ?? Object.values(r.errors ?? {})[0] ?? 'Could not save.');
      setEditing(false);
      onSaved();
    });
  return (
    <div className="border-b border-line/50 py-1">
      <div className="flex items-center justify-between gap-2">
        <dt className="text-muted">{label}</dt>
        {editing ? (
          <dd className="flex items-center gap-1">
            <input type="date" value={text} onChange={(e) => setText(e.target.value)} aria-label={label} className="!w-auto !py-1 text-sm" />
            <button type="button" disabled={pending} onClick={save} className="rounded bg-ppc-gold px-2 py-1 text-xs font-bold text-black disabled:opacity-50">{pending ? '…' : 'Save'}</button>
            <button type="button" disabled={pending} onClick={() => { setEditing(false); setText(value ?? ''); setError(null); }} aria-label="Cancel" className="px-1 text-xs text-muted hover:text-foreground">✕</button>
          </dd>
        ) : (
          <dd className={`flex items-center gap-1.5 ${value ? 'font-semibold' : 'text-muted'}`}>
            {value ? formatLong(value) : '—'}
            {field && (
              <button type="button" disabled={disabled} onClick={() => { setText(value ?? ''); setEditing(true); }} aria-label={`Change ${label}`} title={`Change ${label}`} className="rounded px-1 text-sm text-muted hover:bg-surface hover:text-ppc-gold disabled:opacity-40">✎</button>
            )}
          </dd>
        )}
      </div>
      {error && <p className="text-right text-xs font-semibold text-red-300">{error}</p>}
    </div>
  );
}

/** Copy a link; says so for a moment. */
function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        navigator.clipboard.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1600); }, () => undefined);
      }}
      className="shrink-0 rounded-lg bg-ppc-gold px-2.5 py-1 text-xs font-bold text-black hover:bg-ppc-gold-dim"
    >
      {copied ? '✓ Copied' : label}
    </button>
  );
}

/**
 * The order's three links, each with Copy — the customer's order sheet, the
 * team's form, the factory's job page — and "Change what the links ask for",
 * a pop-up on top of this one: the form's switch and sections, and whether
 * the sheet asks for sign-off.
 */
function QuickLinks({ order, onSaved }: { order: QuickEditOrder; onSaved: () => void }) {
  const origin = useSyncExternalStore(noSubscribe, () => window.location.origin, () => '');
  const [editing, setEditing] = useState(false);
  const sections = order.clientLinkSections ?? DEFAULT_CLIENT_LINK_SECTIONS;
  const asked = (Object.keys(CLIENT_LINK_SECTION_META) as Array<keyof ClientLinkSections>).filter((k) => sections[k]).map((k) => CLIENT_LINK_SECTION_META[k].label);
  const factory = isFactoryJob({ status: order.status, sentToFactoryAt: order.sentToFactoryAt, deletedAt: null });
  const rows: Array<{ key: string; name: string; what: string; url: string | null; off?: string }> = [
    {
      key: 'share', name: 'Customer order sheet', url: `${origin}/share/${order.shareToken}`,
      what: order.requestApproval ? 'They see the whole order and are asked to sign off.' : 'They see the whole order. No sign-off asked.',
    },
    {
      key: 'roster', name: 'Team form', url: `${origin}/roster/${order.rosterToken}`,
      what: order.requestClientDetails ? (asked.length ? `Asks for: ${asked.join(', ')}.` : 'Switched on, but nothing is ticked.') : '',
      off: order.requestClientDetails ? undefined : 'Switched off: the link opens to "not active".',
    },
    {
      key: 'factory', name: 'Factory job page', url: factory ? `${origin}/factory/jobs/${order.id}` : null,
      what: 'Opens with the factory passcode. No prices.',
      off: factory ? undefined : 'Not a factory job yet: it appears once the order is sent to the factory.',
    },
  ];
  return (
    <div className="mt-4 rounded-lg border border-line bg-surface-2 p-3" data-testid="quick-links">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-bold uppercase tracking-wide text-muted">Links</span>
        <button type="button" onClick={() => setEditing(true)} className="rounded-lg border border-line px-2.5 py-1 text-xs font-semibold hover:border-ppc-gold/60 hover:text-ppc-gold">
          ✎ Change what the links ask for
        </button>
      </div>
      <ul className="grid gap-2 lg:grid-cols-3">
        {rows.map((r) => (
          <li key={r.key} className="rounded-lg border border-line bg-surface p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold">{r.name}</span>
              {r.url && (
                <span className="flex items-center gap-1.5">
                  <a href={r.url} target="_blank" rel="noreferrer" className="text-xs font-semibold text-muted hover:text-ppc-gold">Open</a>
                  <CopyButton text={r.url} />
                </span>
              )}
            </div>
            {r.off ? <p className="mt-1 text-xs text-amber-200">{r.off}</p> : <p className="mt-1 text-xs text-muted">{r.what}</p>}
          </li>
        ))}
      </ul>
      {editing && <LinkSettings order={order} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); onSaved(); }} />}
    </div>
  );
}

/** The pop-up on top of the quick menu: what the team's form asks for, and whether the sheet asks for sign-off. */
function LinkSettings({ order, onClose, onSaved }: { order: QuickEditOrder; onClose: () => void; onSaved: () => void }) {
  const [pending, start] = useTransition();
  const [enabled, setEnabled] = useState(order.requestClientDetails);
  const [sections, setSections] = useState<ClientLinkSections>(order.clientLinkSections ?? { ...DEFAULT_CLIENT_LINK_SECTIONS });
  const [approval, setApproval] = useState(order.requestApproval);
  const [error, setError] = useState<string | null>(null);
  const save = () =>
    start(async () => {
      setError(null);
      const r = await saveOrder(order.id, { requestClientDetails: enabled, clientLinkSections: sections, requestApproval: approval });
      if (!r.ok) return setError(r.error ?? Object.values(r.errors ?? {})[0] ?? 'Could not save.');
      onSaved();
    });
  return (
    // Above the quick menu (z-50). A click outside or Cancel closes only this one.
    <div className="fixed inset-0 z-[70] flex items-end justify-center bg-black/70 p-3 sm:items-center" onClick={(e) => { e.stopPropagation(); onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label="What the links ask for" onClick={(e) => e.stopPropagation()} className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-ppc-gold/60 bg-surface p-4 shadow-2xl">
        <p className="text-base font-bold">What the links ask for</p>
        <p className="mt-0.5 text-xs text-muted">{order.teamName || 'This order'} · nothing changes until you press Save.</p>

        <div className="mt-4">
          <p className="mb-1.5 text-xs font-bold uppercase tracking-wide text-ppc-gold">Team form</p>
          <ClientLinkConfig enabled={enabled} sections={sections} rosterToken={order.rosterToken} onEnabledChange={setEnabled} onSectionsChange={setSections} />
        </div>

        <div className="mt-4">
          <p className="mb-1.5 text-xs font-bold uppercase tracking-wide text-ppc-gold">Customer order sheet</p>
          <button
            type="button" role="switch" aria-checked={approval} onClick={() => setApproval(!approval)}
            className={`flex w-full items-center justify-between gap-3 rounded-lg border px-3 py-2.5 text-left text-sm font-semibold ${approval ? 'border-ppc-gold/70 bg-ppc-gold/10 text-ppc-gold' : 'border-line bg-surface-2 text-muted'}`}
          >
            <span>Ask the customer to sign off on the sheet</span>
            <span className={`relative h-5 w-9 shrink-0 rounded-full ${approval ? 'bg-ppc-gold' : 'bg-line'}`}>
              <span className={`absolute top-0.5 h-4 w-4 rounded-full transition-all ${approval ? 'left-[1.15rem] bg-black' : 'left-0.5 bg-[#6a6a70]'}`} />
            </span>
          </button>
          <p className="mt-1 text-xs text-muted">The sheet always shows the whole order. This adds the approve-and-sign block (it needs a roster first). Once they sign, the order is locked in.</p>
        </div>

        {error && <p className="mt-3 text-sm font-semibold text-red-300">{error}</p>}
        <div className="mt-4 flex items-center justify-end gap-2">
          <button type="button" disabled={pending} onClick={onClose} className="rounded-lg border border-line px-4 py-2 text-sm font-semibold hover:border-ppc-gold/60">Cancel</button>
          <button type="button" disabled={pending} onClick={save} className="rounded-lg bg-ppc-gold px-4 py-2 text-sm font-bold text-black hover:bg-ppc-gold-dim disabled:opacity-50">{pending ? 'Saving…' : 'Save'}</button>
        </div>
      </div>
    </div>
  );
}

const noSubscribe = () => () => {};

type QuickPhotoItem = Awaited<ReturnType<typeof quickOrderPhotos>>[number];

/**
 * The order's main picture (its design reference), a decent size, so the
 * card you double-clicked is recognisable at a glance. Home and away (or
 * more sets) flip with the buttons, or by clicking the picture. Loaded when
 * the menu opens.
 */
function QuickPhoto({ orderId }: { orderId: string }) {
  const [photos, setPhotos] = useState<QuickPhotoItem[] | null>(null);
  const [at, setAt] = useState(0);
  useEffect(() => {
    let live = true;
    quickOrderPhotos(orderId).then((list) => live && setPhotos(list), () => live && setPhotos([]));
    return () => {
      live = false;
    };
  }, [orderId]);
  if (photos === null) return <div className="mt-4 h-40 animate-pulse rounded-lg border border-line bg-surface-2" aria-label="Loading the order picture" />;
  if (photos.length === 0) {
    return <p className="mt-4 rounded-lg border border-dashed border-line px-3 py-4 text-center text-xs text-muted">No design picture on this order yet. Add one under Logos &amp; Artwork.</p>;
  }
  const shown = photos[Math.min(at, photos.length - 1)];
  const next = () => setAt((i) => (i + 1) % photos.length);
  return (
    <div className="mt-4 rounded-lg border border-line bg-surface-2 p-3" data-testid="quick-photo">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-bold uppercase tracking-wide text-muted">Design{shown.label ? ` · ${shown.label}` : ''}</span>
        {photos.length > 1 && (
          <span className="flex flex-wrap gap-1" role="group" aria-label="Which picture">
            {photos.map((p, i) => (
              <button
                key={p.id} type="button" aria-pressed={i === at} onClick={() => setAt(i)}
                className={`rounded border px-2 py-0.5 text-xs font-semibold ${i === at ? 'border-ppc-gold bg-ppc-gold/10 text-ppc-gold' : 'border-line text-muted hover:border-ppc-gold/50'}`}
              >
                {p.label || i + 1}
              </button>
            ))}
          </span>
        )}
      </div>
      {/* Whole picture, its own shape, capped so the menu stays a menu. One picture: clicking opens it full size. */}
      {photos.length > 1 ? (
        <button type="button" onClick={next} title="Click to flip to the next one" className="block w-full">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={shown.url} alt={`${shown.label || 'Design'} — ${shown.fileName}`} className="mx-auto block max-h-[26rem] max-w-full rounded" />
        </button>
      ) : (
        <a href={shown.url} target="_blank" rel="noreferrer" title="Open full size" className="block">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={shown.url} alt={`Design — ${shown.fileName}`} className="mx-auto block max-h-[26rem] max-w-full rounded" />
        </a>
      )}
      {photos.length > 1 && (
        <p className="mt-1.5 text-center text-[0.7rem] text-muted">
          Click the picture to flip · <a href={shown.url} target="_blank" rel="noreferrer" className="font-semibold hover:text-ppc-gold">open full size</a>
        </p>
      )}
    </div>
  );
}

/**
 * Extra jerseys for Powerplay to keep — one counter per set (Home, Away, …)
 * and a tally. Saved on its own button, so it's a deliberate act: the
 * factory is told the moment it's saved.
 */
function KeeperPicker({ order }: { order: QuickEditOrder }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const saved = order.sets.map((_, i) => order.keeperCounts[i] ?? 0);
  const [counts, setCounts] = useState<number[]>(saved);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const total = counts.reduce((n, c) => n + c, 0);
  const changed = counts.some((c, i) => c !== saved[i]);
  const bump = (i: number, by: number) => {
    setMsg(null);
    setCounts((list) => list.map((c, j) => (j === i ? Math.max(0, Math.min(10, c + by)) : c)));
  };
  const save = () =>
    start(async () => {
      const r = await setKeeperCounts(order.id, counts);
      if (!r.ok) return setMsg({ text: r.error, ok: false });
      setMsg({ text: total > 0 ? 'Saved. The factory has been told to make and keep them.' : 'Saved. No extras on this order.', ok: true });
      router.refresh();
    });
  return (
    <div className="mt-4 rounded-lg border border-amber-400/40 bg-amber-400/5 p-3" data-testid="quick-keepers">
      <div className="text-xs font-bold uppercase tracking-wide text-amber-300">Extra jerseys to keep for Powerplay</div>
      <p className="mt-0.5 text-xs text-muted">Made with the run and held at the factory. Only you and the factory see these, never the customer.</p>
      <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-2">
        {order.sets.map((s, i) => (
          <div key={i} className="flex items-center gap-2">
            <span className="text-sm font-semibold">{order.sets.length > 1 ? s.label.replace(/ Set$/i, '') : 'Jersey'}</span>
            <button type="button" aria-label={`One fewer ${s.label}`} disabled={pending || counts[i] === 0} onClick={() => bump(i, -1)} className="h-8 w-8 rounded-lg border border-line text-lg font-bold leading-none hover:border-ppc-gold/60 disabled:opacity-30">−</button>
            <span className="w-5 text-center text-base font-bold tabular-nums" data-testid={`quick-keeper-count-${i}`}>{counts[i]}</span>
            <button type="button" aria-label={`One more ${s.label}`} disabled={pending || counts[i] >= 10} onClick={() => bump(i, 1)} className="h-8 w-8 rounded-lg border border-line text-lg font-bold leading-none hover:border-ppc-gold/60 disabled:opacity-30">+</button>
          </div>
        ))}
        <span className="text-sm text-muted">Total: <span className="font-bold text-amber-200">{total}</span> extra</span>
        {changed && (
          <button type="button" disabled={pending} onClick={save} className="rounded-lg bg-ppc-gold px-3 py-1.5 text-sm font-bold text-black hover:bg-ppc-gold-dim disabled:opacity-50">
            {pending ? 'Saving…' : 'Save extras'}
          </button>
        )}
      </div>
      {msg && <p className={`mt-1.5 text-xs font-semibold ${msg.ok ? 'text-emerald-300' : 'text-red-300'}`}>{msg.text}</p>}
      {total > 0 && <p className="mt-1.5 text-xs text-muted">Each gets a free number and the team&apos;s most common size. Change either, or add a note for the factory, under Edit everything.</p>}
    </div>
  );
}

export function OrderQuickEdit({ order, prices, onClose }: { order: QuickEditOrder; prices: SalePrices; onClose: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [teamName, setTeamName] = useState(order.teamName);
  const [invoiceNumber, setInvoiceNumber] = useState(order.invoiceNumber);
  const [status, setStatus] = useState<OrderStatus>(order.status);
  const [value, setValue] = useState(order.orderValue === null ? '' : String(order.orderValue));
  const [paid, setPaid] = useState<PaymentKind[]>(order.paymentsReceived ?? []);
  // Only a click on a payment button puts payments in the patch. Saving a
  // never-marked order without touching them must not write "marked none".
  const [paidTouched, setPaidTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hidden, setHidden] = useState<Set<UpdateStage>>(() => new Set());
  /*
   * Delete takes three presses (Keenan, 2026-10-28): the button says how
   * many are left, and a press anywhere else in the dialog — or a few
   * seconds — puts it back to the start. A soft delete, like the order
   * page's: the row is hidden, not gone.
   */
  const [deletePresses, setDeletePresses] = useState(0);
  const [confirmArchive, setConfirmArchive] = useState(false);
  function archive(on: boolean) {
    setConfirmArchive(false);
    setError(null);
    start(async () => {
      const r = await setOrderArchived(order.id, on);
      if (!r.ok) return setError(r.error);
      router.refresh();
      onClose();
    });
  }
  useEffect(() => {
    if (deletePresses === 0) return;
    const t = setTimeout(() => setDeletePresses(0), 4000);
    return () => clearTimeout(t);
  }, [deletePresses]);
  function pressDelete() {
    const n = deletePresses + 1;
    if (n < 3) {
      setDeletePresses(n);
      return;
    }
    setDeletePresses(0);
    setError(null);
    start(async () => {
      await deleteOrder(order.id);
      router.refresh();
      onClose();
    });
  }

  const lp = listPrice(order, prices);
  const inferred = paymentsOn(order);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  /*
   * What the team is owed, for the order as it would be after Save: the
   * status in the dropdown, not the one on disk. Changing the dropdown to
   * Shipped shows the "it's shipped" email before you've even saved, which is
   * the moment you want to decide about it.
   */
  const due = useMemo(
    () =>
      dueUpdates(
        { ...order, status, customerEmails: order.customerEmails, trackingCode: order.trackingCode, approvedDate: order.approvedDate, approvalRecord: order.approvalRecord, contactEmail: order.contactEmail },
        [],
      ).filter((d) => !d.repeatable && !hidden.has(d.stage)),
    [order, status, hidden],
  );

  const samePaid = !paidTouched;
  const dirty =
    teamName !== order.teamName ||
    invoiceNumber !== order.invoiceNumber ||
    status !== order.status ||
    value !== (order.orderValue === null ? '' : String(order.orderValue)) ||
    !samePaid;

  function buildPatch(): Partial<Order> | null {
    const patch: Partial<Order> = {};
    if (teamName !== order.teamName) patch.teamName = teamName;
    if (invoiceNumber !== order.invoiceNumber) patch.invoiceNumber = invoiceNumber;
    if (status !== order.status) patch.status = status;
    if (!samePaid) patch.paymentsReceived = paid;
    const v = value.trim() === '' ? null : Number(value);
    if (v !== null && (!Number.isFinite(v) || v < 0)) {
      setError('Order value has to be a number of dollars.');
      return null;
    }
    if (v !== order.orderValue) patch.orderValue = v;
    return patch;
  }

  function save(extra: Partial<Order> = {}, close = true) {
    setError(null);
    const base = buildPatch();
    if (!base) return;
    const patch = { ...base, ...extra };
    if (Object.keys(patch).length === 0) {
      if (close) onClose();
      return;
    }
    start(async () => {
      const r = await saveOrder(order.id, patch);
      if (!r.ok) {
        setError(r.error ?? Object.values(r.errors ?? {})[0] ?? 'Could not save.');
        return;
      }
      router.refresh();
      if (close) onClose();
    });
  }

  /**
   * "Sent off to factory": stamp the day it went (today unless Keenan picks
   * an earlier one — he doesn't always mark it the same day, 2026-10-30) and,
   * if it isn't there yet, move it to In Production.
   */
  const [factoryDay, setFactoryDay] = useState(order.sentToFactoryAt ?? today());
  function sentToFactory() {
    const extra: Partial<Order> = { sentToFactoryAt: factoryDay || today() };
    if (STATUS_META[status].order < STATUS_META.in_production.order) {
      extra.status = 'in_production';
      setStatus('in_production');
    }
    save(extra, false);
  }

  /**
   * "Send": save anything changed here FIRST, then go to the email panel.
   * Navigating with an unsaved status change would show the panel the old
   * status and offer the wrong email.
   */
  function goSend() {
    setError(null);
    const base = buildPatch();
    if (!base) return;
    const target = `/orders/${order.id}#customer-emails`;
    if (Object.keys(base).length === 0) {
      router.push(target);
      return;
    }
    start(async () => {
      const r = await saveOrder(order.id, base);
      if (!r.ok) {
        setError(r.error ?? Object.values(r.errors ?? {})[0] ?? 'Could not save.');
        return;
      }
      router.push(target);
    });
  }

  function alreadySent(stage: UpdateStage) {
    start(async () => {
      const r = await markUpdateSentAction(order.id, stage);
      if (!r.ok) setError(r.error ?? 'Could not record that.');
      else {
        setHidden((h) => new Set(h).add(stage));
        router.refresh();
      }
    });
  }

  function togglePaid(k: PaymentKind) {
    setPaidTouched(true);
    // In order, left to right: ticking one ticks the ones before it; unticking one unticks the ones after.
    setPaid((cur) => withPayment(cur, k, !cur.includes(k)));
  }

  // The third item is the field a pencil edits; none = not editable here (made, and the customer's sign-off).
  const dates: Array<[string, string | null, EditableDate | null]> = [
    ['Created', order.createdAt.slice(0, 10), null],
    ['Signed off', order.approvedDate, null],
    ['Sent to factory', order.sentToFactoryAt, 'sentToFactoryAt'],
    ['Production start', order.productionStartDate, 'productionStartDate'],
    ['Production finished', order.productionFinishDate, 'productionFinishDate'],
    ['Estimated finish', order.estimatedFinishDate, 'estimatedFinishDate'],
    ['Paid in full', order.datePaid, 'datePaid'],
    ['Shipped / completed', order.completedAt, 'completedAt'],
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Quick edit ${order.teamName}`}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        onClickCapture={(e) => {
          // Any press that isn't the Delete button starts the count over.
          if (deletePresses > 0 && !(e.target as HTMLElement).closest('[data-delete]')) setDeletePresses(0);
        }}
        className="max-h-[92vh] w-full max-w-5xl overflow-y-auto rounded-xl border border-line bg-surface p-5 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <input value={teamName} onChange={(e) => setTeamName(e.target.value)} aria-label="Team name" className="min-w-0 flex-1 !text-lg !font-bold" />
          <button type="button" onClick={onClose} aria-label="Close" className="rounded px-2 py-1 text-muted hover:text-red-300">✕</button>
        </div>

        <div className="mt-4 grid gap-4 sm:grid-cols-3">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted">Status</span>
            <select value={status} onChange={(e) => setStatus(e.target.value as OrderStatus)} className="w-full">
              {STATUS_OPTIONS.map((s) => (
                <option key={s} value={s}>{STATUS_META[s].emoji} {STATUS_META[s].label}</option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted">
              Order value (CAD){value === '' ? ' — list price' : ' — set by hand'}
            </span>
            <input inputMode="decimal" value={value} onChange={(e) => setValue(cleanMoneyText(e.target.value))} placeholder={lp ? formatCad(lp.total) : 'No tier to price'} className="w-full" />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted">Invoice number</span>
            <input value={invoiceNumber} onChange={(e) => setInvoiceNumber(e.target.value)} className="w-full" />
          </label>
        </div>

        {/* Payments (in the order they come in, left to right) and the factory, side by side. */}
        <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <div className="rounded-lg border border-line bg-surface-2 p-3">
            <div className="text-xs font-bold uppercase tracking-wide text-muted">Payments received</div>
            <div className="mt-2 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1fr)] items-stretch gap-1.5" role="group" aria-label="Payments received, in order">
              {PAYMENT_KINDS.flatMap((k, i) => {
                const on = paid.includes(k);
                // A guess from where the order sits, shown faint until he ticks. Only
                // while nothing has been marked: once he has, the ticks are the truth.
                const implied =
                  !on && !paidTouched && inferred.source === 'inferred' &&
                  inferred[k === 'initial_deposit' ? 'initialDeposit' : k === 'production_deposit' ? 'productionDeposit' : 'finalPayment'];
                const box = (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={on}
                    onClick={() => togglePaid(k)}
                    title={implied ? 'Looks paid from where the order is — tick to make it official.' : undefined}
                    className={`flex min-h-[3.25rem] flex-col items-center justify-center rounded-lg border px-2 py-1.5 text-center text-sm font-semibold leading-tight ${
                      on
                        ? 'border-emerald-400 bg-emerald-500/15 text-emerald-200'
                        : implied
                          ? 'border-emerald-400/40 bg-emerald-500/5 text-emerald-200/70'
                          : 'border-line bg-surface text-muted hover:border-ppc-gold/60'
                    }`}
                  >
                    <span className="text-[0.65rem] font-bold uppercase tracking-wide opacity-70">{i + 1} of 3</span>
                    <span className="capitalize">{on ? '✓ ' : implied ? '~ ' : ''}{PAYMENT_KIND_LABEL[k]}</span>
                  </button>
                );
                const arrow = <span key={`${k}-to`} aria-hidden className={`self-center text-lg ${on ? 'text-emerald-300' : 'text-muted'}`}>→</span>;
                return i < PAYMENT_KINDS.length - 1 ? [box, arrow] : [box];
              })}
            </div>
            <p className="mt-2 text-xs text-muted">
              Left to right, in the order they come in. Ticking one ticks the ones before it (no initial deposit on this order? just tick the next one).
              A faint <span className="font-mono">~</span> is a guess from the order&apos;s stage; once you tick anything, only your ticks count.
            </p>
          </div>

          <div className="rounded-lg border border-line bg-surface-2 p-3">
            <div className="text-xs font-bold uppercase tracking-wide text-muted">Factory</div>
            {order.sentToFactoryAt ? (
              <div className="mt-2 text-sm">
                <span className="font-semibold text-ppc-gold">Sent off {formatLong(order.sentToFactoryAt)}</span>
                <p className="mt-1 text-xs text-muted">Wrong day? Change it with ✎ beside “Sent to factory” under Dates. Production start follows it.</p>
              </div>
            ) : (
              <>
              <label className="mt-2 flex items-center gap-2 text-xs text-muted">
                Sent off on
                <input
                  type="date"
                  max={today()}
                  value={factoryDay}
                  onChange={(e) => setFactoryDay(e.target.value)}
                  className="!w-auto"
                />
              </label>
              <button
                type="button"
                disabled={pending}
                onClick={sentToFactory}
                className="mt-2 rounded-lg border border-ppc-gold bg-ppc-gold/10 px-3 py-1.5 text-sm font-semibold text-ppc-gold hover:bg-ppc-gold/20 disabled:opacity-40"
              >
                🏭 Sent off to factory
              </button>
              <p className="mt-2 text-xs text-muted">
                Stamps {factoryDay === today() ? 'today' : formatLong(factoryDay)}{STATUS_META[status].order < STATUS_META.in_production.order ? ' and moves the order to In Production' : ''}.
              </p>
              </>
            )}
            {order.trackingCode && (
              <p className="mt-2 text-sm">
                <span className="text-muted">UPS: </span>
                <a href={upsTrackingUrl(order.trackingCode)} target="_blank" rel="noreferrer" className="font-semibold text-ppc-gold hover:underline">{order.trackingCode} →</a>
              </p>
            )}
          </div>
        </div>

        {due.length > 0 && (
          <div className="mt-4 rounded-lg border border-ppc-gold/50 bg-ppc-gold/10 p-3">
            <p className="text-sm font-semibold text-ppc-gold">
              {status !== order.status ? `Once this is ${STATUS_META[status].label}, the team should hear:` : 'The team hasn’t been told yet:'}
            </p>
            <ul className="mt-2 space-y-2">
              {due.map((d) => (
                <li key={d.stage} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-surface/60 px-3 py-2 text-sm">
                  <span className="font-semibold">{UPDATE_STAGE_LABEL[d.stage]}{d.blocked ? <span className="ml-2 text-xs font-normal text-amber-200">{d.blocked}</span> : null}</span>
                  <span className="flex gap-1.5">
                    <button
                      type="button"
                      disabled={pending}
                      onClick={goSend}
                      className="rounded-lg bg-ppc-gold px-2.5 py-1 text-xs font-semibold text-black hover:bg-ppc-gold-dim disabled:opacity-40"
                    >
                      Send →
                    </button>
                    <button type="button" disabled={pending} onClick={() => alreadySent(d.stage)} className="rounded-lg border border-line bg-surface px-2.5 py-1 text-xs font-semibold hover:border-ppc-gold/60">
                      Already sent
                    </button>
                    <button type="button" onClick={() => setHidden((h) => new Set(h).add(d.stage))} className="rounded-lg px-2.5 py-1 text-xs font-semibold text-muted hover:text-foreground">
                      Remind me later
                    </button>
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-muted">Send goes to the order page, where the preview and any amount are. Remind me later keeps it on this list for next time.</p>
          </div>
        )}

        <QuickLinks order={order} onSaved={() => router.refresh()} />

        <div className="mt-4 rounded-lg border border-line bg-surface-2 p-3">
          <div className="mb-2 text-xs font-bold uppercase tracking-wide text-muted">Dates</div>
          <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2 lg:grid-cols-3">
            {dates.map(([label, d, field]) => (
              <DateRow key={label} label={label} value={d} field={field} orderId={order.id} disabled={pending} onSaved={() => router.refresh()} />
            ))}
          </dl>
          <p className="mt-2 text-xs text-muted">✎ changes a date. Production starts the day after it&apos;s sent to the factory, and finishes the day it ships, unless you set them yourself.</p>
        </div>

        <QuickPhoto orderId={order.id} />

        <KeeperPicker key={order.keeperCounts.join(',')} order={order} />

        {error && <p className="mt-3 text-sm font-semibold text-red-300">{error}</p>}

        <div className="mt-5 flex items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <Link href={`/orders/${order.id}`} className="font-semibold text-ppc-gold hover:underline">Full order</Link>
            <Link href={`/orders/${order.id}/edit`} className="font-semibold text-ppc-gold hover:underline">Edit everything</Link>
            <button
              type="button"
              disabled={pending}
              onClick={() => (order.archivedAt ? archive(false) : setConfirmArchive(true))}
              title={order.archivedAt ? 'Put this order back on the board' : 'Hide this order from the board. Nothing is deleted.'}
              className="rounded-lg border border-line px-3 py-1.5 text-xs font-semibold text-muted hover:border-ppc-gold/60 hover:text-ppc-gold disabled:opacity-40"
            >
              {order.archivedAt ? 'Bring back to the board' : 'Archive'}
            </button>
            <button
              type="button"
              data-delete
              disabled={pending}
              onClick={pressDelete}
              title="Press three times to delete this order"
              className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-40 ${
                deletePresses === 0
                  ? 'border-line text-muted hover:border-red-500/60 hover:text-red-300'
                  : 'border-red-500 bg-red-500/15 text-red-200'
              }`}
            >
              {deletePresses === 0
                ? 'Delete'
                : deletePresses === 1
                  ? 'Press 2 more times to delete'
                  : 'Press once more — this deletes it'}
            </button>
          </div>
          <div className="flex items-center gap-2">
            {value !== '' && lp && (
              <button type="button" onClick={() => setValue('')} className="text-xs font-semibold text-ppc-gold hover:underline">
                Use list price {formatCad(lp.total)}
              </button>
            )}
            <button type="button" disabled={!dirty || pending} onClick={() => save()} className="rounded-lg bg-ppc-gold px-4 py-2 text-sm font-semibold text-black hover:bg-ppc-gold-dim disabled:opacity-40">
              {pending ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      </div>
      {confirmArchive && (
        <ConfirmDialog
          title={`Archive ${order.teamName || 'this order'}?`}
          onClose={() => setConfirmArchive(false)}
          actions={
            <button type="button" onClick={() => archive(true)} className="rounded-lg bg-ppc-gold px-4 py-2.5 text-sm font-bold text-black hover:bg-ppc-gold-dim">
              Yes, archive it
            </button>
          }
        >
          <p>It comes off the board and the production queue. Nothing is deleted: its links, its money on the Finances tab and the factory&apos;s dashboard stay as they are, and you can bring it back from “archived orders” on the board.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
