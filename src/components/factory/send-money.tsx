'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { recordPoolPayment, setPoolPaymentVoided } from '@/app/finances/actions';
import { voidFactoryPayment } from '@/app/orders/factory-admin-actions';

const freshId = () => `pay_${globalThis.crypto.randomUUID().replace(/-/g, '')}`;

/**
 * "I sent the factory money" (Keenan). A chunk, not tied to an order: it goes
 * into the one pot and comes off the oldest order first (lib/factory/pool.ts).
 * The day can be set back, so payments made before this page existed can be
 * entered. Each form carries one payment id, renewed only after a payment is
 * saved, so pressing twice records it once.
 */
export function SendMoneyForm({ today, paidKeys, suggested = '', idPrefix = 'pot', onSent }: {
  today: string;
  /** Lines ticked on the Finances list: marked paid with this payment. */
  paidKeys?: string[];
  suggested?: string;
  idPrefix?: string;
  onSent?: () => void;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [paymentId, setPaymentId] = useState(freshId);
  const [amount, setAmount] = useState(suggested);
  const [date, setDate] = useState(today);
  const [note, setNote] = useState('');
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);

  function send() {
    setMsg(null);
    start(async () => {
      const r = await recordPoolPayment(paymentId, amount, date, note, paidKeys ?? []);
      if (!r.ok) {
        setMsg({ text: r.error, ok: false });
        return;
      }
      setMsg({ text: r.summary, ok: true });
      setAmount('');
      setNote('');
      setPaymentId(freshId());
      router.refresh();
      onSent?.();
    });
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <div>
          <label className="text-xs font-medium text-muted" htmlFor={`${idPrefix}-amount`}>Amount sent (USD)</label>
          <input id={`${idPrefix}-amount`} type="text" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" className="mt-1 block w-32" />
        </div>
        <div>
          <label className="text-xs font-medium text-muted" htmlFor={`${idPrefix}-date`}>Day sent</label>
          <input id={`${idPrefix}-date`} type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} className="mt-1 block" />
        </div>
        <div className="min-w-[10rem] flex-1">
          <label className="text-xs font-medium text-muted" htmlFor={`${idPrefix}-note`}>Note (optional)</label>
          <input id={`${idPrefix}-note`} type="text" maxLength={120} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. wire, ref 4471" className="mt-1 block w-full" />
        </div>
        <button type="button" disabled={pending || !amount.trim()} onClick={send} className="rounded-lg bg-ppc-gold px-4 py-2 text-sm font-bold text-black hover:bg-ppc-gold-dim disabled:opacity-50">
          {pending ? 'Saving…' : paidKeys?.length ? `I sent this — tick ${paidKeys.length === 1 ? 'it' : `these ${paidKeys.length}`} paid` : 'I sent money'}
        </button>
      </div>
      {msg && <p className={`text-sm font-semibold ${msg.ok ? 'text-emerald-300' : 'text-red-300'}`}>{msg.text}</p>}
    </div>
  );
}

/**
 * Take a payment back out (entered by mistake). Two presses. `kind`: 'pot' is
 * a payment in the one pot; 'job' is one recorded against a single job the
 * old way. Kept on record either way.
 */
export function UndoPayment({ paymentId, kind = 'pot' }: { paymentId: string; kind?: 'pot' | 'job' }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [sure, setSure] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        disabled={pending}
        onBlur={() => setSure(false)}
        onClick={() => {
          if (!sure) return setSure(true);
          start(async () => {
            const r = kind === 'pot' ? await setPoolPaymentVoided(paymentId, true) : await voidFactoryPayment(paymentId);
            if (!r.ok) setError(r.error);
            else router.refresh();
          });
        }}
        className={`rounded border px-2 py-0.5 text-xs font-semibold disabled:opacity-50 ${sure ? 'border-red-500/70 text-red-300' : 'border-line text-muted hover:border-red-500/60 hover:text-red-300'}`}
      >
        {pending ? 'Removing…' : sure ? 'Press again to remove' : 'Undo'}
      </button>
      {error && <span className="text-xs text-red-300">{error}</span>}
    </span>
  );
}

/** A payment that was taken out: put it back. */
export function RestorePayment({ paymentId }: { paymentId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button type="button" disabled={pending} onClick={() => start(async () => { await setPoolPaymentVoided(paymentId, false); router.refresh(); })} className="rounded border border-line px-2 py-0.5 text-xs font-semibold text-muted hover:border-ppc-gold/60 hover:text-ppc-gold disabled:opacity-50">
      Put back
    </button>
  );
}
