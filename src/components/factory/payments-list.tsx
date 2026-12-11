import { usd } from '@/lib/factory/money';
import { formatShort } from '@/lib/dates';
import type { PoolPayment } from '@/lib/factory/pool';
import { RestorePayment, UndoPayment } from './send-money';

/** KEENAN ONLY: every chunk of money sent to the factory, newest first, with Undo. Removed ones fold away, kept. */
export function PaymentsList({ payments }: { payments: PoolPayment[] }) {
  const byDay = (a: PoolPayment, b: PoolPayment) => (b.date || '').localeCompare(a.date || '') || b.createdAt.localeCompare(a.createdAt);
  const live = payments.filter((p) => !p.voidedAt).sort(byDay);
  const voided = payments.filter((p) => p.voidedAt).sort(byDay);
  const total = live.reduce((n, p) => n + p.cents, 0);
  return (
    <div>
      {live.length === 0 ? (
        <p className="px-3 py-4 text-sm text-muted">No payments entered yet. Nothing is counted as paid until you enter it here.</p>
      ) : (
        <ul className="divide-y divide-line/50">
          {live.map((p) => (
            <li key={p.id} className="flex flex-wrap items-baseline justify-between gap-2 px-3 py-2 text-sm">
              <span>
                <span className="font-bold tabular-nums">{usd(p.cents)} USD</span>
                <span className="text-muted"> · {p.date ? formatShort(p.date) : 'no date'}</span>
                {p.note && <span className="text-muted"> · {p.note}</span>}
              </span>
              <UndoPayment paymentId={p.id} />
            </li>
          ))}
          <li className="flex justify-between px-3 py-2 text-sm font-bold">
            <span>Total sent</span>
            <span className="tabular-nums">{usd(total)} USD</span>
          </li>
        </ul>
      )}
      {voided.length > 0 && (
        <details className="border-t border-line/50 px-3 py-2">
          <summary className="cursor-pointer text-xs font-semibold text-muted hover:text-ppc-gold">{voided.length} removed (not counted)</summary>
          <ul className="mt-1 space-y-1 text-sm text-muted">
            {voided.map((p) => (
              <li key={p.id} className="flex flex-wrap items-baseline justify-between gap-2">
                <span><span className="line-through">{usd(p.cents)} USD</span> · {p.date ? formatShort(p.date) : 'no date'}{p.note ? ` · ${p.note}` : ''}</span>
                <RestorePayment paymentId={p.id} />
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
