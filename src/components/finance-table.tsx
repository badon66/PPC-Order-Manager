'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { saveFinanceOrder, saveLedgerOrder, setLedgerOrderArchived } from '@/app/finances/actions';
import { recordFactoryPayment } from '@/app/orders/factory-admin-actions';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { centsToInput, usd } from '@/lib/factory/money';
import { formatShort } from '@/lib/dates';
import type { FinanceRow, LedgerOrder } from '@/lib/finance';

/**
 * The Finances list (Keenan only). One line an order; "Edit" opens that
 * line's boxes right under it. Saving sends only the boxes that changed, and
 * the page is re-read from the server afterwards, so every number shown is
 * one that's stored.
 */

const cad = (c: number) => usd(c);
const dash = <span className="text-muted">—</span>;
const freshId = () => `pay_${globalThis.crypto.randomUUID().replace(/-/g, '')}`;

function Box({ id, label, value, onChange, placeholder, hint }: { id: string; label: string; value: string; onChange: (v: string) => void; placeholder?: string; hint?: string }) {
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="text-xs font-medium text-muted">{label}</label>
      <input id={id} type="text" inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder ?? '0.00'} className="mt-1 w-full" />
      {hint && <p className="mt-0.5 text-[0.7rem] text-muted">{hint}</p>}
    </div>
  );
}

function OrderEditor({ r, onDone }: { r: FinanceRow; onDone: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const start0 = {
    invoice: centsToInput(r.invoice),
    customerPaid: r.paidSource === 'typed' ? centsToInput(r.customerPaid) : '',
    factoryCost: centsToInput(r.factoryCost),
    factoryShipping: r.factoryShipping ? centsToInput(r.factoryShipping) : '',
  };
  const [v, setV] = useState(start0);
  const [pay, setPay] = useState('');
  const [payId, setPayId] = useState(freshId);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const set = (k: keyof typeof start0) => (val: string) => setV((x) => ({ ...x, [k]: val }));

  function save() {
    const changed: Partial<Record<keyof typeof start0, string>> = {};
    for (const k of Object.keys(start0) as Array<keyof typeof start0>) if (v[k].trim() !== start0[k]) changed[k] = v[k];
    if (Object.keys(changed).length === 0) return onDone();
    setMsg(null);
    start(async () => {
      const res = await saveFinanceOrder(r.id, changed);
      if (!res.ok) return setMsg({ text: res.error, ok: false });
      router.refresh();
      onDone();
    });
  }

  function sendPayment() {
    setMsg(null);
    start(async () => {
      const res = await recordFactoryPayment(payId, pay, r.id, '');
      if (!res.ok) return setMsg({ text: res.error, ok: false });
      setPay('');
      setPayId(freshId());
      setMsg({ text: res.summary, ok: true });
      router.refresh();
    });
  }

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Box id={`inv-${r.id}`} label="Invoice total · CAD" value={v.invoice} onChange={set('invoice')} hint="Before tax and portal fees." />
        <div className="min-w-0">
          <Box id={`paid-${r.id}`} label="Customer has paid · CAD" value={v.customerPaid} onChange={set('customerPaid')} placeholder={r.paidSource === 'ticks' ? 'ticked paid in full' : 'not entered'} />
          <button type="button" disabled={!v.invoice.trim()} onClick={() => setV((x) => ({ ...x, customerPaid: x.invoice }))} className="mt-1 text-[0.7rem] font-semibold text-ppc-gold hover:underline disabled:opacity-40">
            Paid in full
          </button>
        </div>
        <Box id={`cost-${r.id}`} label="Factory cost · USD" value={v.factoryCost} onChange={set('factoryCost')} hint="The factory sees this number too." />
        <Box id={`ship-${r.id}`} label="Extra shipping · USD" value={v.factoryShipping} onChange={set('factoryShipping')} placeholder="included" />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={pending} onClick={save} className="rounded-lg bg-ppc-gold px-4 py-2 text-sm font-bold text-black hover:bg-ppc-gold-dim disabled:opacity-50">
          {pending ? 'Saving…' : 'Save'}
        </button>
        <button type="button" disabled={pending} onClick={onDone} className="text-xs font-semibold text-muted hover:text-ppc-gold">Close</button>
        <Link href={`/orders/${r.id}`} className="ml-auto text-xs font-semibold text-ppc-gold hover:underline">Open the order →</Link>
      </div>
      <div className="flex flex-wrap items-end gap-2 border-t border-line pt-3">
        <div className="w-40">
          <Box id={`pay-${r.id}`} label="I sent the factory · USD" value={pay} onChange={setPay} />
        </div>
        <button type="button" disabled={pending || !pay.trim()} onClick={sendPayment} className="rounded-lg border border-ppc-gold/60 px-3 py-2 text-sm font-semibold text-ppc-gold hover:bg-ppc-gold/10 disabled:opacity-50">
          Record payment
        </button>
        <p className="text-xs text-muted">
          Paid so far: <span className="font-semibold text-foreground">{usd(r.factoryPaid)}</span>. The factory is told. To undo one, use the{' '}
          <Link href="/balance" className="font-semibold text-ppc-gold hover:underline">Factory balance</Link> page.
        </p>
      </div>
      {msg && <p className={`text-sm font-semibold ${msg.ok ? 'text-emerald-300' : 'text-red-300'}`}>{msg.text}</p>}
    </div>
  );
}

const BLANK = { teamName: '', date: '', note: '', invoiceTotal: '', customerPaid: '', factoryCost: '', factoryPaid: '' };

/** The boxes for an old order: adding one (no `existing`) or changing one. */
export function LedgerEditor({ existing, defaultDate, onDone }: { existing?: LedgerOrder; defaultDate: string; onDone: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [v, setV] = useState(
    existing
      ? {
          teamName: existing.teamName, date: existing.date, note: existing.note,
          invoiceTotal: existing.invoiceTotal ? centsToInput(existing.invoiceTotal) : '', customerPaid: existing.customerPaid ? centsToInput(existing.customerPaid) : '',
          factoryCost: existing.factoryCost ? centsToInput(existing.factoryCost) : '', factoryPaid: existing.factoryPaid ? centsToInput(existing.factoryPaid) : '',
        }
      : { ...BLANK, date: defaultDate },
  );
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const set = (k: keyof typeof BLANK) => (val: string) => setV((x) => ({ ...x, [k]: val }));
  const key = existing?.id ?? 'new';

  const run = (fn: () => Promise<{ ok: true } | { ok: false; error: string }>) =>
    start(async () => {
      setError(null);
      const res = await fn();
      if (!res.ok) return setError(res.error);
      router.refresh();
      onDone();
    });

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
        <div>
          <label htmlFor={`l-name-${key}`} className="text-xs font-medium text-muted">Team / order name</label>
          <input id={`l-name-${key}`} type="text" maxLength={120} value={v.teamName} onChange={(e) => set('teamName')(e.target.value)} className="mt-1 w-full" placeholder="e.g. Lakeside Leafs spring set" />
        </div>
        <div>
          <label htmlFor={`l-date-${key}`} className="text-xs font-medium text-muted">Date of the order</label>
          <input id={`l-date-${key}`} type="date" value={v.date} onChange={(e) => set('date')(e.target.value)} className="mt-1 w-full" />
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Box id={`l-inv-${key}`} label="Invoice total · CAD" value={v.invoiceTotal} onChange={set('invoiceTotal')} hint="Before tax and portal fees." />
        <div className="min-w-0">
          <Box id={`l-paid-${key}`} label="Customer has paid · CAD" value={v.customerPaid} onChange={set('customerPaid')} />
          <button type="button" disabled={!v.invoiceTotal.trim()} onClick={() => setV((x) => ({ ...x, customerPaid: x.invoiceTotal }))} className="mt-1 text-[0.7rem] font-semibold text-ppc-gold hover:underline disabled:opacity-40">Paid in full</button>
        </div>
        <Box id={`l-cost-${key}`} label="Factory cost · USD" value={v.factoryCost} onChange={set('factoryCost')} />
        <div className="min-w-0">
          <Box id={`l-fpaid-${key}`} label="I have paid the factory · USD" value={v.factoryPaid} onChange={set('factoryPaid')} />
          <button type="button" disabled={!v.factoryCost.trim()} onClick={() => setV((x) => ({ ...x, factoryPaid: x.factoryCost }))} className="mt-1 text-[0.7rem] font-semibold text-ppc-gold hover:underline disabled:opacity-40">Paid in full</button>
        </div>
      </div>
      <div>
        <label htmlFor={`l-note-${key}`} className="text-xs font-medium text-muted">Note (optional)</label>
        <input id={`l-note-${key}`} type="text" maxLength={300} value={v.note} onChange={(e) => set('note')(e.target.value)} className="mt-1 w-full" placeholder="e.g. 18 jerseys + socks, before the dashboard" />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={pending} onClick={() => run(() => saveLedgerOrder(existing?.id ?? null, v))} className="rounded-lg bg-ppc-gold px-4 py-2 text-sm font-bold text-black hover:bg-ppc-gold-dim disabled:opacity-50">
          {pending ? 'Saving…' : existing ? 'Save' : 'Add this order'}
        </button>
        <button type="button" disabled={pending} onClick={onDone} className="text-xs font-semibold text-muted hover:text-ppc-gold">Cancel</button>
        {existing && (
          <button type="button" disabled={pending} onClick={() => setConfirm(true)} className="ml-auto rounded border border-line px-2 py-1 text-xs font-semibold text-muted hover:border-ppc-gold/60 hover:text-ppc-gold">Archive</button>
        )}
      </div>
      {error && <p className="text-sm font-semibold text-red-300">{error}</p>}
      {confirm && existing && (
        <ConfirmDialog
          title={`Archive ${existing.teamName}?`}
          onClose={() => setConfirm(false)}
          actions={
            <button type="button" className="rounded-lg bg-ppc-gold px-4 py-2.5 text-sm font-bold text-black hover:bg-ppc-gold-dim" onClick={() => { setConfirm(false); run(() => setLedgerOrderArchived(existing.id, true)); }}>
              Yes, archive it
            </button>
          }
        >
          <p>It comes off the list and stops counting in the totals. Nothing is deleted — it stays under “archived” at the bottom of the page and you can bring it back.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}

export function AddOldOrder({ defaultDate }: { defaultDate: string }) {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="rounded-lg border border-ppc-gold/60 px-3 py-2 text-sm font-semibold text-ppc-gold hover:bg-ppc-gold/10">
        ＋ Add an order that isn&apos;t on the dashboard
      </button>
    );
  }
  return (
    <div className="w-full rounded-xl border border-ppc-gold/60 bg-surface p-4">
      <p className="text-sm font-bold text-ppc-gold">Add an old order</p>
      <p className="mb-3 text-xs text-muted">For your books only. It shows in this list and its totals — not on the order board, and not on the factory&apos;s dashboard.</p>
      <LedgerEditor defaultDate={defaultDate} onDone={() => setOpen(false)} />
    </div>
  );
}

export function ArchivedOldOrders({ orders }: { orders: LedgerOrder[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  if (orders.length === 0) return null;
  return (
    <div className="rounded-xl border border-line bg-surface px-3 py-2">
      <button type="button" onClick={() => setOpen((v) => !v)} className="text-sm font-semibold text-muted hover:text-ppc-gold">
        {open ? '▾' : '▸'} {orders.length} archived old order{orders.length === 1 ? '' : 's'} (not counted)
      </button>
      {open && (
        <ul className="mt-2 divide-y divide-line/50 text-sm">
          {orders.map((o) => (
            <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>
                <span className="font-semibold">{o.teamName}</span>
                <span className="text-muted"> · {o.date ? formatShort(o.date) : 'no date'} · invoice {cad(o.invoiceTotal)} CAD · factory {usd(o.factoryCost)} USD</span>
                <span className="block text-xs text-muted">Archived {o.archivedAt ? new Date(o.archivedAt).toLocaleString() : ''}</span>
              </span>
              <button type="button" disabled={pending} onClick={() => start(async () => { await setLedgerOrderArchived(o.id, false); router.refresh(); })} className="rounded border border-line px-2 py-1 text-xs font-semibold text-muted hover:border-ppc-gold/60 hover:text-ppc-gold disabled:opacity-50">
                Bring back
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function FinanceTable({ rows, ledger, hasRate, today }: { rows: FinanceRow[]; ledger: LedgerOrder[]; hasRate: boolean; today: string }) {
  const [editing, setEditing] = useState<string | null>(null);
  if (rows.length === 0) {
    return <p className="rounded-xl border border-dashed border-line px-4 py-10 text-center text-sm text-muted">No orders here yet. Orders appear once they&apos;re sent to the factory — or add an old one above.</p>;
  }
  return (
    <div className="overflow-x-auto rounded-xl border border-line bg-surface">
      <table className="w-full min-w-[68rem] text-sm">
        <thead>
          <tr className="border-b border-line text-left text-[0.7rem] uppercase tracking-wide text-muted">
            <th className="px-3 py-2" rowSpan={2}>Order</th>
            <th className="border-l border-line px-3 py-1.5 text-center text-sky-300" colSpan={3}>Customer · CAD</th>
            <th className="border-l border-line px-3 py-1.5 text-center text-amber-300" colSpan={3}>Factory · USD</th>
            <th className="border-l border-line px-3 py-2 text-right" rowSpan={2}>Profit · CAD</th>
            <th className="px-3 py-2" rowSpan={2} />
          </tr>
          <tr className="border-b border-line text-right text-[0.7rem] uppercase tracking-wide text-muted">
            <th className="border-l border-line px-3 py-1.5">Invoice</th>
            <th className="px-3 py-1.5">Paid</th>
            <th className="px-3 py-1.5">Owes you</th>
            <th className="border-l border-line px-3 py-1.5">Cost</th>
            <th className="px-3 py-1.5">Paid</th>
            <th className="px-3 py-1.5">You owe</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const key = `${r.kind}:${r.id}`;
            const open = editing === key;
            const old = r.kind === 'ledger' ? ledger.find((l) => l.id === r.id) : undefined;
            return [
              <tr key={key} className={`border-b border-line/50 align-top ${open ? 'bg-surface-2/60' : 'hover:bg-surface-2/40'}`}>
                <td className="px-3 py-2.5">
                  {r.kind === 'order' ? (
                    <Link href={`/orders/${r.id}`} className="font-bold hover:text-ppc-gold">{r.teamName}</Link>
                  ) : (
                    <span className="font-bold">{r.teamName}</span>
                  )}
                  <div className="text-xs text-muted">
                    {r.kind === 'ledger' && <span className="mr-1.5 rounded border border-line px-1 py-0.5 text-[0.65rem] font-bold uppercase tracking-wide">Old order</span>}
                    {r.kind === 'order' ? r.statusLabel : ''}{r.ref ? ` · ${r.ref}` : ''}{r.date ? `${r.kind === 'order' || r.ref ? ' · ' : ''}${formatShort(r.date)}` : ''}
                  </div>
                  {r.note && <div className="text-xs text-muted">{r.note}</div>}
                </td>
                <td className="border-l border-line/50 px-3 py-2.5 text-right tabular-nums">{r.invoice === null ? <span className="font-semibold text-amber-200">No price</span> : <span className="font-semibold">{cad(r.invoice)}</span>}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">
                  {r.customerPaid === null ? <span className="text-amber-200">Not entered</span> : cad(r.customerPaid)}
                  {r.paidSource !== 'typed' && r.paidHint && <div className="text-[0.7rem] text-muted">{r.paidSource === 'ticks' ? 'from your ticks' : r.paidHint}</div>}
                </td>
                <td className={`px-3 py-2.5 text-right tabular-nums ${r.customerOwes ? 'font-bold text-sky-300' : ''}`}>
                  {r.customerOwes === null ? dash : r.customerOwes === 0 ? <span className="text-emerald-300">Paid ✓</span> : cad(r.customerOwes)}
                </td>
                <td className="border-l border-line/50 px-3 py-2.5 text-right tabular-nums">
                  {r.factoryCost === null ? <span className="font-semibold text-amber-200">No cost</span> : <span className="font-semibold">{usd(r.factoryCost)}</span>}
                  {r.factoryShipping > 0 && <div className="text-[0.7rem] text-muted">+ {usd(r.factoryShipping)} ship</div>}
                </td>
                <td className="px-3 py-2.5 text-right tabular-nums">{r.factoryPaid ? usd(r.factoryPaid) : dash}</td>
                <td className={`px-3 py-2.5 text-right tabular-nums ${r.factoryOwed > 0 ? 'font-bold text-amber-300' : ''}`}>
                  {r.factoryCost === null && r.factoryPaid === 0 ? dash : r.factoryOwed < 0 ? <span className="text-emerald-300">{usd(-r.factoryOwed)} ahead</span> : r.factoryOwed === 0 ? <span className="text-emerald-300">Paid ✓</span> : usd(r.factoryOwed)}
                  {r.kind === 'order' && r.factoryOwed > 0 && r.factoryDueNow !== r.factoryOwed && <div className="text-[0.7rem] font-normal text-muted">{usd(r.factoryDueNow)} due now</div>}
                </td>
                <td className={`border-l border-line/50 px-3 py-2.5 text-right tabular-nums ${r.profit !== null && r.profit < 0 ? 'text-red-300' : ''}`}>
                  {r.profit === null ? <span className="text-muted" title={hasRate ? 'Needs a price and a factory cost' : 'Set the exchange rate first'}>—</span> : <span className="font-semibold">{cad(r.profit)}</span>}
                </td>
                <td className="px-3 py-2.5 text-right">
                  <button type="button" onClick={() => setEditing(open ? null : key)} aria-expanded={open} className="rounded-lg border border-line bg-surface-2 px-3 py-1.5 text-xs font-semibold hover:border-ppc-gold/60 hover:text-ppc-gold">
                    {open ? 'Close' : 'Edit'}
                  </button>
                </td>
              </tr>,
              open && (
                <tr key={`${key}:edit`} className="border-b border-line bg-surface-2/60">
                  <td colSpan={9} className="px-3 pb-4 pt-1">
                    {r.kind === 'order' ? <OrderEditor r={r} onDone={() => setEditing(null)} /> : old ? <LedgerEditor existing={old} defaultDate={today} onDone={() => setEditing(null)} /> : null}
                  </td>
                </tr>
              ),
            ];
          })}
        </tbody>
      </table>
    </div>
  );
}
