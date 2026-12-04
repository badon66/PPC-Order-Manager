'use client';

import { useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { saveExchangeRate } from '@/app/settings/actions';

/**
 * USD / CAD on Keenan's factory balance page — an instant switch.
 *
 * The page renders every amount in both currencies (`.cur-usd` / `.cur-cad`,
 * see globals.css) and this flips `data-cur` on the wrapper, so nothing
 * reloads. The choice is kept in a cookie so the page opens the way he left
 * it. KEENAN ONLY: the factory's pages are US dollars, always, and never load
 * this.
 *
 * The rate (1 USD in CAD) is typed right here; with none saved, pressing CAD
 * asks for it.
 */
export function CurrencySwitch({ initial, rate }: { initial: 'usd' | 'cad'; rate: number | null }) {
  const router = useRouter();
  const ref = useRef<HTMLDivElement>(null);
  const [cur, setCur] = useState<'usd' | 'cad'>(rate ? initial : 'usd');
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(rate ? String(rate) : '');
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function show(next: 'usd' | 'cad') {
    setCur(next);
    ref.current?.closest('[data-cur]')?.setAttribute('data-cur', next);
    document.cookie = `ppc_cur=${next}; path=/; max-age=31536000; samesite=lax`;
  }

  function pick(next: 'usd' | 'cad') {
    if (next === 'cad' && !rate) return setEditing(true);
    show(next);
  }

  function save() {
    setError(null);
    start(async () => {
      const r = await saveExchangeRate(value);
      if (!r.ok) return setError(r.error);
      setEditing(false);
      show('cad');
      router.refresh();
    });
  }

  const pill = (active: boolean) =>
    `px-4 py-1.5 text-sm font-bold ${active ? 'bg-ppc-gold text-black' : 'text-muted hover:text-ppc-gold'}`;

  return (
    <div ref={ref} className="flex flex-col items-end gap-1.5">
      <div className="flex items-center gap-2">
        <div className="inline-flex overflow-hidden rounded-lg border border-line" role="group" aria-label="Currency">
          <button type="button" aria-pressed={cur === 'usd'} onClick={() => pick('usd')} className={pill(cur === 'usd')}>USD</button>
          <button type="button" aria-pressed={cur === 'cad'} onClick={() => pick('cad')} className={pill(cur === 'cad')}>CAD</button>
        </div>
      </div>
      {editing ? (
        <div className="flex items-center gap-1.5 text-xs">
          <label htmlFor="cur-rate" className="text-muted">1 USD =</label>
          <input
            id="cur-rate" type="text" inputMode="decimal" autoFocus value={value} placeholder="1.40"
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') setEditing(false); }}
            className="w-20 !py-1 text-sm"
          />
          <span className="text-muted">CAD</span>
          <button type="button" disabled={pending || !value.trim()} onClick={save} className="rounded bg-ppc-gold px-2.5 py-1 font-bold text-black disabled:opacity-50">
            {pending ? 'Saving…' : 'Save'}
          </button>
        </div>
      ) : (
        <button type="button" onClick={() => setEditing(true)} className="text-xs text-muted hover:text-ppc-gold">
          {rate ? `1 USD = ${rate} CAD · change` : 'Set the exchange rate'}
        </button>
      )}
      {error && <p className="text-xs font-semibold text-red-300">{error}</p>}
    </div>
  );
}
