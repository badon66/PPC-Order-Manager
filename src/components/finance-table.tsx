'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { fillStandardCosts, saveFinanceOrder, saveLedgerOrder, setCostFromCheck, setCustomerPayment, setFactoryPaidMark, setLedgerOrderArchived } from '@/app/finances/actions';
import { SendMoneyForm } from '@/components/factory/send-money';
import type { PaymentKind } from '@/lib/types';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { centsToInput, usd } from '@/lib/factory/money';
import { formatShort } from '@/lib/dates';
import { totalsOf, type FinanceRow, type LedgerOrder } from '@/lib/finance';

/**
 * The Finances list (Keenan only). One line an order; "Edit" opens that
 * line's boxes right under it. Saving sends only the boxes that changed, and
 * the page is re-read from the server afterwards, so every number shown is
 * one that's stored.
 */

const cad = (c: number) => usd(c);
const dash = <span className="text-muted">—</span>;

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
        <Box id={`cost-${r.id}`} label="Factory cost · USD" value={v.factoryCost} onChange={set('factoryCost')} hint="Changes the number without telling the factory. Use Check price to dispute." />
        <Box id={`ship-${r.id}`} label="Extra shipping · USD" value={v.factoryShipping} onChange={set('factoryShipping')} placeholder="included" />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={pending} onClick={save} className="rounded-lg bg-ppc-gold px-4 py-2 text-sm font-bold text-black hover:bg-ppc-gold-dim disabled:opacity-50">
          {pending ? 'Saving…' : 'Save'}
        </button>
        <button type="button" disabled={pending} onClick={onDone} className="text-xs font-semibold text-muted hover:text-ppc-gold">Close</button>
        <Link href={`/orders/${r.id}`} className="ml-auto text-xs font-semibold text-ppc-gold hover:underline">Open the order →</Link>
      </div>
      <p className="border-t border-line pt-2 text-xs text-muted">
        Paid to the factory on this order: <span className="font-semibold text-foreground">{usd(r.factoryPaid)}</span>. Payments aren&apos;t entered per order — use
        “I sent money” at the top, and it pays your oldest order first.
      </p>
      {msg && <p className={`text-sm font-semibold ${msg.ok ? 'text-emerald-300' : 'text-red-300'}`}>{msg.text}</p>}
    </div>
  );
}

/**
 * What the button on a line says. A price with an item that has no rate is
 * only PART of the price, so a cost above it proves nothing — that is
 * "part price", never a flag. A cost below even the priced part is a flag.
 */
type PriceCheck = 'none' | 'match' | 'part' | 'off' | 'kept';
function priceCheckOf(s: NonNullable<FinanceRow['standard']>, kept = false): PriceCheck {
  if (s.diff === null) return 'none';
  // He looked and kept the factory's number: no flag, whatever the difference.
  if (kept && !(s.complete && s.diff === 0)) return 'kept';
  if (!s.complete) return s.diff < 0 ? 'off' : 'part';
  return s.diff === 0 ? 'match' : 'off';
}
const CHECK_TONE: Record<PriceCheck, string> = {
  none: 'border-line text-muted hover:text-ppc-gold',
  part: 'border-line text-muted hover:text-ppc-gold',
  match: 'border-emerald-500/50 text-emerald-300',
  kept: 'border-line text-muted hover:text-ppc-gold',
  off: 'border-amber-400/60 text-amber-200',
};
function priceCheckLabel(s: NonNullable<FinanceRow['standard']>, kept = false): string {
  const state = priceCheckOf(s, kept);
  if (state === 'kept') return s.complete && s.diff ? `✓ kept · ${usd(Math.abs(s.diff))} ${s.diff > 0 ? 'over' : 'under'}` : '✓ kept as is';
  if (state === 'none') return s.complete ? `Check price · ${usd(s.cents)}` : 'Check price';
  if (state === 'part') return 'Check price · part only';
  if (state === 'match') return '✓ matches';
  return `⚑ ${usd(Math.abs(s.diff ?? 0))} ${(s.diff ?? 0) > 0 ? 'over' : 'under'}`;
}

/**
 * "Check price": what the job should cost at the standard rates, line by
 * line, beside what the factory entered — and, when they don't agree, the
 * two ways to put Keenan's number in: DISPUTE it (the factory is told and
 * shown both numbers) or set it quietly (the factory is not told). What the
 * factory entered is kept either way.
 */
function PriceCheck({ r, onDone }: { r: FinanceRow; onDone: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const s = r.standard;
  // Prefilled only with a WHOLE price: a part price (an item has no rate) is not a number to put on the order.
  const [mine, setMine] = useState(s && s.complete ? centsToInput(s.cents) : '');
  const [error, setError] = useState<string | null>(null);
  const [why, setWhy] = useState('');
  if (!s) return null;

  const run = (mode: 'dispute' | 'quiet' | 'keep') =>
    start(async () => {
      setError(null);
      const res = await setCostFromCheck(r.id, mine, mode, why);
      if (!res.ok) return setError(res.error);
      router.refresh();
      onDone();
    });

  const agrees = r.factoryCost !== null && s.complete && s.diff === 0;
  return (
    <div className="space-y-3">
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div>
          <p className="text-xs font-bold uppercase tracking-wide text-ppc-gold">Standard price · USD</p>
          {s.lines.length === 0 ? (
            <p className="mt-1 text-sm text-muted">This order has no quantities to price yet.</p>
          ) : (
            <table className="mt-1 w-full text-sm">
              <tbody>
                {s.lines.map((l) => (
                  <tr key={l.label} className="border-b border-line/40">
                    <td className="py-1">{l.qty} × {l.label}</td>
                    <td className="py-1 text-right tabular-nums text-muted">{l.each === null ? 'no rate' : `@ ${usd(l.each)}`}</td>
                    <td className="py-1 pl-3 text-right tabular-nums">{l.each === null ? <span className="text-amber-200">—</span> : usd(l.qty * l.each)}</td>
                  </tr>
                ))}
                <tr className="font-bold">
                  <td className="py-1.5" colSpan={2}>Standard price{s.complete ? '' : ' (priced items only)'}</td>
                  <td className="py-1.5 pl-3 text-right tabular-nums text-ppc-gold">{usd(s.cents)}</td>
                </tr>
              </tbody>
            </table>
          )}
          {s.unpriced.length > 0 && (
            <p className="mt-1 text-xs text-amber-200">
              No rate for: {s.unpriced.join(', ')}. Add the rate in <Link href="/settings" className="font-semibold underline">Settings</Link> for a full price.
            </p>
          )}
          <p className="mt-1 text-xs text-muted">Spares and jerseys kept for Powerplay are counted. Extra shipping is not part of this.</p>
        </div>

        <div className="rounded-lg border border-line bg-surface p-3">
          <dl className="grid grid-cols-2 gap-y-1 text-sm tabular-nums">
            <dt className="text-muted">Cost on the order now</dt>
            <dd className="text-right font-semibold">{r.factoryCost === null ? 'none' : usd(r.factoryCost)}{r.costFrom === 'powerplay' ? ' (set by you)' : r.costFrom === 'factory' ? ' (factory)' : ''}</dd>
            {r.factorySaid !== null && r.costFrom === 'powerplay' && (
              <>
                <dt className="text-muted">The factory entered</dt>
                <dd className="text-right font-semibold">{usd(r.factorySaid)}{r.disputed ? ' · disputed' : ''}</dd>
              </>
            )}
            <dt className="text-muted">{s.complete ? 'Standard price' : 'Standard price (part only)'}</dt>
            <dd className="text-right font-semibold">{usd(s.cents)}</dd>
            {s.diff !== null && (s.complete || s.diff < 0) && (
              <>
                <dt className="font-semibold">Difference</dt>
                <dd className={`text-right font-bold ${s.diff === 0 ? 'text-emerald-300' : 'text-amber-300'}`}>
                  {s.diff === 0 ? (s.complete ? 'none ✓' : 'none') : `${usd(Math.abs(s.diff))} ${s.diff > 0 ? 'over' : 'under'}`}
                </dd>
              </>
            )}
          </dl>
          {agrees ? (
            <p className="mt-3 text-sm font-semibold text-emerald-300">The cost matches the standard price. Nothing to do.</p>
          ) : (
            <div className="mt-3 border-t border-line pt-3">
              <label htmlFor={`mine-${r.id}`} className="text-xs font-medium text-muted">The price it should be · USD</label>
              <input id={`mine-${r.id}`} type="text" inputMode="decimal" value={mine} onChange={(e) => setMine(e.target.value)} className="mt-1 w-full" placeholder="0.00" />
              {r.factorySaid !== null && (
                <>
                  <label htmlFor={`why-${r.id}`} className="mt-2 block text-xs font-medium text-muted">Why (the factory reads this if you dispute)</label>
                  <textarea id={`why-${r.id}`} value={why} onChange={(e) => setWhy(e.target.value)} maxLength={500} rows={2} className="mt-1 w-full" placeholder="e.g. 22 sublimated jerseys at $25 and 22 pairs of socks at $12.50 is $825" />
                </>
              )}
              <div className="mt-2 flex flex-wrap gap-2">
                {r.factorySaid !== null && (
                  <button type="button" disabled={pending || !mine.trim()} onClick={() => run('dispute')} className="rounded-lg bg-ppc-gold px-3.5 py-2 text-sm font-bold text-black hover:bg-ppc-gold-dim disabled:opacity-50">
                    Dispute and set this price
                  </button>
                )}
                <button type="button" disabled={pending || !mine.trim()} onClick={() => run('quiet')} className={`rounded-lg px-3.5 py-2 text-sm font-bold disabled:opacity-50 ${r.factorySaid !== null ? 'border border-line hover:border-ppc-gold/60 hover:text-ppc-gold' : 'bg-ppc-gold text-black hover:bg-ppc-gold-dim'}`}>
                  {r.factorySaid !== null ? 'Set it without telling the factory' : 'Set this price'}
                </button>
                {r.factoryCost !== null && (
                  <button type="button" disabled={pending || r.kept} onClick={() => run('keep')} className="rounded-lg border border-line px-3.5 py-2 text-sm font-bold hover:border-ppc-gold/60 hover:text-ppc-gold disabled:opacity-50">
                    {r.kept ? 'Kept as it is ✓' : 'Keep it how it is'}
                  </button>
                )}
              </div>
              <p className="mt-2 text-xs text-muted">
                {r.factorySaid !== null
                  ? 'Dispute: the factory sees both numbers and your reason on its dashboard and can enter its cost again. Without telling: the number just changes. Keep it how it is: nothing changes and the flag on this line goes away. What the factory entered is kept on record either way.'
                  : 'The factory has not entered a cost here. It will see this number and can enter its own later, which you would then see as a difference.'}
              </p>
            </div>
          )}
          {error && <p className="mt-2 text-sm font-semibold text-red-300">{error}</p>}
        </div>
      </div>
      <button type="button" disabled={pending} onClick={onDone} className="text-xs font-semibold text-muted hover:text-ppc-gold">Close</button>
    </div>
  );
}

/** First pass over the books: the standard price on every order that has no cost at all. */
export function FillStandardPrices({ count }: { count: number }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [asking, setAsking] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  if (count === 0 && !msg) return null;
  return (
    <>
      {count > 0 && (
        <button type="button" disabled={pending} onClick={() => setAsking(true)} className="rounded-lg border border-line px-3 py-2 text-sm font-semibold hover:border-ppc-gold/60 hover:text-ppc-gold disabled:opacity-50">
          {pending ? 'Filling in…' : `Fill in the standard price on ${count} order${count === 1 ? '' : 's'} with no cost`}
        </button>
      )}
      {msg && <span className="text-sm font-semibold text-emerald-300">{msg}</span>}
      {asking && (
        <ConfirmDialog
          title={`Set the standard price on ${count} order${count === 1 ? '' : 's'}?`}
          onClose={() => setAsking(false)}
          actions={
            <button
              type="button" className="rounded-lg bg-ppc-gold px-4 py-2.5 text-sm font-bold text-black hover:bg-ppc-gold-dim"
              onClick={() => { setAsking(false); start(async () => { const r = await fillStandardCosts(); setMsg(r.ok ? `Filled in ${r.filled}.${r.skipped ? ` ${r.skipped} left alone (an item has no rate).` : ''}` : r.error); router.refresh(); }); }}
            >
              Yes, fill them in
            </button>
          }
        >
          <p>Only orders with no factory cost at all, and only where every item has a rate. Orders that already have a cost are not touched. The factory sees these numbers as the cost and can enter its own.</p>
        </ConfirmDialog>
      )}
    </>
  );
}

/** How the pot knows a line (lib/factory/pool.ts): the order id, or `old:<id>` for an old order. */
const markKeyOf = (r: FinanceRow) => (r.kind === 'ledger' ? `old:${r.id}` : r.id);

/**
 * The factory "paid" tick on a line. Lit = this order counts as paid to the
 * factory. One click flips what the line shows and makes it HIS answer —
 * the money entered then works around it. "auto" hands it back.
 */
function FactoryPaidTick({ r }: { r: FinanceRow }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const showsPaid = r.paidMark === 'paid' || (r.paidMark === null && r.factoryCost !== null && r.factoryOwed <= 0);
  const set = (state: 'paid' | 'unpaid' | null) =>
    start(async () => {
      await setFactoryPaidMark([markKeyOf(r)], state);
      router.refresh();
    });
  return (
    <div className="mt-1 flex items-center justify-end gap-1.5">
      {r.paidMark !== null && (
        <button type="button" disabled={pending} onClick={() => set(null)} title="Let the money you entered decide again" className="text-[0.65rem] font-semibold text-muted underline hover:text-ppc-gold">auto</button>
      )}
      <button
        type="button" disabled={pending} aria-pressed={showsPaid} onClick={() => set(showsPaid ? 'unpaid' : 'paid')}
        title={showsPaid ? 'Click to mark this order NOT paid to the factory' : 'Click to mark this order paid to the factory'}
        className={`whitespace-nowrap rounded border px-1.5 py-0.5 text-[0.7rem] font-bold disabled:opacity-50 ${showsPaid ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200' : 'border-line text-muted hover:border-ppc-gold/60 hover:text-ppc-gold'}`}
      >
        {showsPaid ? '✓ Paid' : 'Paid?'}
      </button>
    </div>
  );
}

const PAY_BOXES: Array<{ kind: PaymentKind; key: 'initialDeposit' | 'productionDeposit' | 'finalPayment'; label: string; title: string }> = [
  { kind: 'initial_deposit', key: 'initialDeposit', label: 'Dep', title: 'Initial deposit' },
  { kind: 'production_deposit', key: 'productionDeposit', label: '50%', title: 'Pre-production deposit (50%)' },
  { kind: 'final_payment', key: 'finalPayment', label: 'Final', title: 'Final payment' },
];

/** The customer's three payments: lit = received. Click one on or off. The same ticks the board's quick menu has. */
function CustomerPayBoxes({ r }: { r: FinanceRow }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  if (!r.payments) return null;
  const p = r.payments;
  return (
    <div className="mt-1 flex justify-end gap-1" role="group" aria-label="Payments received from the customer">
      {PAY_BOXES.map((b) => (
        <button
          key={b.kind} type="button" disabled={pending} aria-pressed={p[b.key]} title={`${b.title}: ${p[b.key] ? 'received — click to turn off' : 'not received — click to turn on'}`}
          onClick={() => start(async () => { await setCustomerPayment(r.id, b.kind, !p[b.key]); router.refresh(); })}
          className={`rounded border px-1.5 py-0.5 text-[0.65rem] font-bold disabled:opacity-50 ${p[b.key] ? 'border-sky-400 bg-sky-500/25 text-sky-100' : 'border-line text-muted hover:border-sky-400/60'}`}
        >
          {b.label}
        </button>
      ))}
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
        {/* Payments are one pot now ("I sent money"). This box only shows on an entry that already has an amount typed on it, so it can be cleared. */}
        {existing && existing.factoryPaid > 0 ? (
          <Box id={`l-fpaid-${key}`} label="Typed as paid on this order · USD" value={v.factoryPaid} onChange={set('factoryPaid')} hint="Clear it to let “I sent money” cover this order instead." />
        ) : (
          <p className="self-end pb-2 text-xs text-muted">Paid to the factory comes from “I sent money” — oldest order first.</p>
        )}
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

/** The bar that adds up whatever is ticked. */
function SelectionBar({ rows, onClear, today }: { rows: FinanceRow[]; onClear: () => void; today: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [paying, setPaying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const t = totalsOf(rows);
  const keys = rows.map(markKeyOf);
  const mark = (state: 'paid' | 'unpaid') =>
    start(async () => {
      setError(null);
      const r = await setFactoryPaidMark(keys, state);
      if (!r.ok) return setError(r.error);
      router.refresh();
    });
  const cell = (label: string, value: string, tone = '') => (
    <div className="min-w-0">
      <p className="text-[0.65rem] font-bold uppercase tracking-wide text-muted">{label}</p>
      <p className={`whitespace-nowrap text-base font-bold tabular-nums ${tone}`}>{value}</p>
    </div>
  );
  const gaps = [
    t.noInvoice ? `${t.noInvoice} with no price` : '',
    t.paidUnknown ? `${t.paidUnknown} with customer payment not entered` : '',
    t.noCost ? `${t.noCost} with no factory cost` : '',
  ].filter(Boolean);
  return (
    <div className="sticky bottom-2 z-30 rounded-xl border-2 border-ppc-gold bg-surface px-4 py-3 shadow-[0_8px_40px_rgba(0,0,0,0.7)]" role="status" aria-label="Total of the selected orders">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <div>
          <p className="text-sm font-bold text-ppc-gold">{rows.length} selected</p>
          <button type="button" onClick={onClear} className="text-xs font-semibold text-muted hover:text-ppc-gold">Clear</button>
        </div>
        {cell('Invoice · CAD', cad(t.invoiced))}
        {cell('Customers paid', cad(t.collected))}
        {cell('Owe you', cad(t.customersOwe), t.customersOwe > 0 ? 'text-sky-300' : 'text-emerald-300')}
        <span className="hidden h-8 w-px bg-line sm:block" aria-hidden />
        {cell('Factory cost · USD', usd(t.factoryCost))}
        {cell('Paid factory', usd(t.factoryPaid))}
        {cell('You owe', usd(t.factoryOwed), t.factoryOwed > 0 ? 'text-amber-300' : 'text-emerald-300')}
        <span className="hidden h-8 w-px bg-line sm:block" aria-hidden />
        {cell('Profit · CAD', t.profitOrders ? cad(t.profit) : '—')}
      </div>
      <p className="mt-1.5 text-xs text-muted">
        {gaps.length ? <span className="text-amber-200">Left out of these totals: {gaps.join(', ')}. </span> : 'Every selected order has a price, a customer payment and a factory cost. '}
        {t.profitOrders > 0 && t.profitOrders < rows.length ? `Profit covers ${t.profitOrders} of the ${rows.length}. ` : ''}
        Shift-click a box to select everything in between.
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-line pt-2">
        <span className="text-xs font-bold uppercase tracking-wide text-amber-300">Factory</span>
        <button type="button" disabled={pending} onClick={() => mark('paid')} className="rounded-lg bg-ppc-gold px-3 py-1.5 text-xs font-bold text-black hover:bg-ppc-gold-dim disabled:opacity-50">Tick these paid</button>
        <button type="button" disabled={pending} onClick={() => mark('unpaid')} className="rounded-lg border border-line px-3 py-1.5 text-xs font-semibold hover:border-ppc-gold/60 hover:text-ppc-gold disabled:opacity-50">Tick these not paid</button>
        <button type="button" onClick={() => setPaying(!paying)} aria-expanded={paying} className="rounded-lg border border-line px-3 py-1.5 text-xs font-semibold hover:border-ppc-gold/60 hover:text-ppc-gold">
          {paying ? 'Close' : 'I sent money for these…'}
        </button>
        {error && <span className="text-xs font-semibold text-red-300">{error}</span>}
      </div>
      {paying && (
        <div className="mt-2">
          <SendMoneyForm key={keys.join('|')} today={today} paidKeys={keys} suggested={t.factoryOwed > 0 ? centsToInput(t.factoryOwed) : ''} idPrefix="sel" onSent={() => setPaying(false)} />
          <p className="mt-1 text-xs text-muted">Records the amount you sent and ticks the selected orders paid. The amount is yours to change: it doesn&apos;t have to match.</p>
        </div>
      )}
    </div>
  );
}

export function FinanceTable({ rows, ledger, hasRate, today }: { rows: FinanceRow[]; ledger: LedgerOrder[]; hasRate: boolean; today: string }) {
  const [editing, setEditing] = useState<string | null>(null);
  /** The line whose price check is open (its own panel, apart from Edit). */
  const [checking, setChecking] = useState<string | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [last, setLast] = useState<number | null>(null);
  const keyOf = (r: FinanceRow) => `${r.kind}:${r.id}`;
  // Only what's on the list counts: a line that left it (a year switch, an archive) is no longer selected.
  const selected = rows.filter((r) => picked.has(keyOf(r)));
  const all = rows.length > 0 && selected.length === rows.length;

  function toggle(index: number, shift: boolean) {
    const next = new Set(picked);
    const on = !next.has(keyOf(rows[index]));
    // Shift: everything between the last box touched and this one goes the same way.
    const [from, to] = shift && last !== null ? [Math.min(last, index), Math.max(last, index)] : [index, index];
    for (let i = from; i <= to; i++) {
      if (on) next.add(keyOf(rows[i]));
      else next.delete(keyOf(rows[i]));
    }
    setPicked(next);
    setLast(index);
  }

  if (rows.length === 0) {
    return <p className="rounded-xl border border-dashed border-line px-4 py-10 text-center text-sm text-muted">No orders here yet. Orders appear once they&apos;re sent to the factory — or add an old one above.</p>;
  }
  return (
    <div className="space-y-3">
    <div className="overflow-x-auto rounded-xl border border-line bg-surface">
      <table className="w-full min-w-[70rem] text-sm">
        <thead>
          <tr className="border-b border-line text-left text-[0.7rem] uppercase tracking-wide text-muted">
            <th className="w-9 px-3 py-2" rowSpan={2}>
              <input type="checkbox" aria-label="Select every order on the list" checked={all} onChange={() => { setPicked(all ? new Set() : new Set(rows.map(keyOf))); setLast(null); }} />
            </th>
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
          {rows.map((r, index) => {
            const key = keyOf(r);
            const open = editing === key;
            const on = picked.has(key);
            const old = r.kind === 'ledger' ? ledger.find((l) => l.id === r.id) : undefined;
            return [
              <tr key={key} className={`border-b border-line/50 align-top ${on ? 'bg-ppc-gold/[0.08]' : open ? 'bg-surface-2/60' : 'hover:bg-surface-2/40'}`}>
                <td className="px-3 py-3">
                  <input type="checkbox" aria-label={`Select ${r.teamName}`} checked={on} onChange={() => undefined} onClick={(e) => toggle(index, e.shiftKey)} />
                </td>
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
                  {r.paidSource === 'ticks' && <div className="text-[0.7rem] text-muted">final payment ticked</div>}
                  <CustomerPayBoxes r={r} />
                </td>
                <td className={`px-3 py-2.5 text-right tabular-nums ${r.customerOwes ? 'font-bold text-sky-300' : ''}`}>
                  {r.customerOwes === null ? dash : r.customerOwes === 0 ? <span className="text-emerald-300">Paid ✓</span> : cad(r.customerOwes)}
                </td>
                <td className="border-l border-line/50 px-3 py-2.5 text-right tabular-nums">
                  {r.factoryCost === null ? <span className="font-semibold text-amber-200">No cost</span> : <span className="font-semibold">{usd(r.factoryCost)}</span>}
                  {r.factoryShipping > 0 && <div className="text-[0.7rem] text-muted">+ {usd(r.factoryShipping)} ship</div>}
                  {r.costFrom === 'powerplay' && r.factorySaid !== null && (
                    <div className={`text-[0.7rem] ${r.disputed ? 'font-semibold text-amber-200' : 'text-muted'}`}>{r.disputed ? 'disputed · ' : ''}factory said {usd(r.factorySaid)}</div>
                  )}
                  {r.standard && r.standard.lines.length > 0 && (
                    <button
                      type="button" onClick={() => { setChecking(checking === key ? null : key); setEditing(null); }} aria-expanded={checking === key}
                      className={`ml-auto mt-1 block whitespace-nowrap rounded border px-1.5 py-0.5 text-[0.7rem] font-semibold ${CHECK_TONE[priceCheckOf(r.standard, r.kept)]}`}
                    >
                      {priceCheckLabel(r.standard, r.kept)}
                    </button>
                  )}
                </td>
                <td className="px-3 py-2.5 text-right tabular-nums">
                  {r.factoryPaid ? usd(r.factoryPaid) : dash}
                  <FactoryPaidTick r={r} />
                  {r.paidMark !== null && <div className="text-[0.65rem] text-muted">ticked by you</div>}
                </td>
                <td className={`px-3 py-2.5 text-right tabular-nums ${r.factoryOwed > 0 ? 'font-bold text-amber-300' : ''}`}>
                  {r.factoryCost === null && r.factoryPaid === 0 ? (r.paidMark === 'paid' ? <span className="text-emerald-300">Paid ✓</span> : dash) : r.factoryOwed < 0 ? <span className="text-emerald-300">{usd(-r.factoryOwed)} ahead</span> : r.factoryOwed === 0 ? <span className="text-emerald-300">Paid ✓</span> : usd(r.factoryOwed)}
                  {r.kind === 'order' && r.factoryOwed > 0 && r.factoryDueNow !== r.factoryOwed && <div className="text-[0.7rem] font-normal text-muted">{usd(r.factoryDueNow)} due now</div>}
                </td>
                <td className={`border-l border-line/50 px-3 py-2.5 text-right tabular-nums ${r.profit !== null && r.profit < 0 ? 'text-red-300' : ''}`}>
                  {r.profit === null ? <span className="text-muted" title={hasRate ? 'Needs a price and a factory cost' : 'Set the exchange rate first'}>—</span> : <span className="font-semibold">{cad(r.profit)}</span>}
                </td>
                <td className="px-3 py-2.5 text-right">
                  <button type="button" onClick={() => { setEditing(open ? null : key); setChecking(null); }} aria-expanded={open} className="rounded-lg border border-line bg-surface-2 px-3 py-1.5 text-xs font-semibold hover:border-ppc-gold/60 hover:text-ppc-gold">
                    {open ? 'Close' : 'Edit'}
                  </button>
                </td>
              </tr>,
              checking === key && r.kind === 'order' && (
                <tr key={`${key}:check`} className="border-b border-line bg-surface-2/60">
                  <td colSpan={10} className="px-3 pb-4 pt-2">
                    <PriceCheck r={r} onDone={() => setChecking(null)} />
                  </td>
                </tr>
              ),
              open && (
                <tr key={`${key}:edit`} className="border-b border-line bg-surface-2/60">
                  <td colSpan={10} className="px-3 pb-4 pt-1">
                    {r.kind === 'order' ? <OrderEditor r={r} onDone={() => setEditing(null)} /> : old ? <LedgerEditor existing={old} defaultDate={today} onDone={() => setEditing(null)} /> : null}
                  </td>
                </tr>
              ),
            ];
          })}
        </tbody>
      </table>
    </div>
    {selected.length > 0 && <SelectionBar rows={selected} today={today} onClear={() => { setPicked(new Set()); setLast(null); }} />}
    </div>
  );
}
