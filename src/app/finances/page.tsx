import Link from 'next/link';
import { loadFinances } from '@/lib/finance-load';
import { inYear, sortRows, totalsOf, yearsOf, type FinanceSort } from '@/lib/finance';
import { usd } from '@/lib/factory/money';
import { today } from '@/lib/dates';
import { AddOldOrder, ArchivedOldOrders, FillStandardPrices, FinanceTable } from '@/components/finance-table';
import { SendMoneyForm } from '@/components/factory/send-money';
import { PaymentsList } from '@/components/factory/payments-list';

export const dynamic = 'force-dynamic';

/**
 * FINANCES — Keenan's money, and only money (2026-12-04). Behind the admin
 * code; the factory cookie can't open it.
 *
 * Every order that has gone to the factory (in production through completed),
 * plus the old orders he types in, in one long list: what each customer is
 * invoiced and has paid, what the factory charges and has been paid, and
 * what's left each way. Customer money is CAD, factory money USD.
 */

const SORTS: Array<[FinanceSort, string]> = [
  ['newest', 'Newest first'], ['oldest', 'Oldest first'], ['team', 'Team A–Z'], ['owed_factory', 'Most owed to factory'],
  ['customer_owes', 'Most owed by customer'], ['invoice', 'Biggest invoice'], ['profit', 'Most profit'],
];

export default async function FinancesPage({ searchParams }: { searchParams: Promise<{ year?: string; sort?: string }> }) {
  const sp = await searchParams;
  const { rows: all, ledger, settings, pool } = await loadFinances();
  const now = today();
  const years = yearsOf(all);
  // This year by default — "my finances for the year" — when there's anything in it.
  const year = sp.year === 'all' || (sp.year && years.includes(sp.year)) ? sp.year : years.includes(now.slice(0, 4)) ? now.slice(0, 4) : 'all';
  const sort = (SORTS.find(([k]) => k === sp.sort)?.[0] ?? 'newest') as FinanceSort;
  const rows = sortRows(inYear(all, year), sort);
  // Money sent beyond every cost on record is "paid ahead": it belongs to no year, so it only shows under All years.
  const t = totalsOf(rows, year === 'all' ? pool.left : 0);
  const rate = settings.usdToCad;
  const undated = all.filter((r) => !r.date).length;
  const link = (y: string, s: FinanceSort) => `/finances?year=${y}${s === 'newest' ? '' : `&sort=${s}`}`;
  const pill = (on: boolean) => `rounded-lg px-3 py-1.5 text-xs font-bold ${on ? 'bg-ppc-gold text-black' : 'border border-line text-muted hover:text-ppc-gold'}`;

  const card = (label: string, value: string, sub: string, tone = '') => (
    <div className={`rounded-xl border bg-surface p-4 ${tone || 'border-line'}`}>
      <p className="text-xs font-bold uppercase tracking-wide text-muted">{label}</p>
      <p className="mt-1 text-2xl font-bold tabular-nums">{value}</p>
      <p className="mt-1 text-xs text-muted">{sub}</p>
    </div>
  );
  const missing = [
    t.noInvoice ? `${t.noInvoice} with no price` : '',
    t.paidUnknown ? `${t.paidUnknown} with customer payments not entered` : '',
    t.noCost ? `${t.noCost} with no factory cost` : '',
  ].filter(Boolean);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Finances</h1>
          <p className="text-sm text-muted">
            Every order sent to the factory, plus the old ones you add. Only you see this page.
          </p>
        </div>
        <a href={`/api/finances.csv?year=${year}`} className="rounded-lg border border-line bg-surface-2 px-3 py-2 text-xs font-semibold hover:border-ppc-gold/60 hover:text-ppc-gold">
          ↓ Download this list (CSV)
        </a>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <Link href={link('all', sort)} className={pill(year === 'all')}>All years</Link>
        {years.map((y) => <Link key={y} href={link(y, sort)} className={pill(year === y)}>{y}</Link>)}
        <span className="ml-2 text-xs text-muted">
          {t.orders} order{t.orders === 1 ? '' : 's'}{year !== 'all' && undated > 0 ? ` · ${undated} with no date are only under All years` : ''}
        </span>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {card('Invoiced', `${usd(t.invoiced)} CAD`, `Collected ${usd(t.collected)} · before tax and portal fees`)}
        {card('Customers owe you', `${usd(t.customersOwe)} CAD`, 'Invoice less what each has paid', t.customersOwe > 0 ? 'border-sky-400/50' : '')}
        {card('You owe the factory', `${usd(t.factoryOwed)} USD`, `${usd(t.factoryDueNow)} due now · paid ${usd(t.factoryPaid)} of ${usd(t.factoryCost)}${rate ? ` · about ${usd(Math.round(t.factoryOwed * rate))} CAD` : ''}`, t.factoryOwed > 0 ? 'border-2 border-ppc-gold' : '')}
        {card('Profit', rate ? `${usd(t.profit)} CAD` : '—', rate ? `On ${t.profitOrders} of ${t.orders} orders (those with a price and a cost) · 1 USD = ${rate} CAD` : 'Set the exchange rate on the Factory balance page to see profit')}
      </div>
      {missing.length > 0 && (
        <p className="rounded-lg border border-amber-400/40 bg-amber-400/[0.06] px-3 py-2 text-sm text-amber-100">
          <span className="font-bold">These totals are not complete yet: </span>
          {missing.join(', ')}. Press Edit on a line to fill it in.
        </p>
      )}

      <section className="rounded-xl border border-line bg-surface">
        <div className="p-4">
          <h2 className="mb-2 text-sm font-bold uppercase tracking-wide text-ppc-gold">I sent the factory money</h2>
          <SendMoneyForm today={now} />
          <p className="mt-2 text-xs text-muted">
            Enter what you sent, then tick the orders it paid for on the list (the green <span className="font-semibold text-foreground">Paid</span> button on each line, or select
            several and use the bar at the bottom). Orders you tick are paid first; whatever is left pays your <span className="font-semibold text-foreground">oldest unticked order first</span>.
            Click a Paid button off and that order is not paid, whatever you&apos;ve sent.
            {pool.markedPaid > 0 && <span className="font-semibold text-foreground"> Ticked paid by you: {usd(pool.markedPaid)} USD of the {usd(pool.pot)} entered.</span>}
            {pool.short > 0 && <span className="font-semibold text-amber-200"> You&apos;ve ticked {usd(pool.short)} USD more as paid than you&apos;ve entered as sent — enter the missing payments so the books match.</span>}
            {pool.left > 0 && <span className="font-semibold text-emerald-300"> {usd(pool.left)} USD is paid ahead (more sent than the costs on record).</span>}
          </p>
        </div>
        <details className="border-t border-line" open={pool.payments.length > 0 && pool.payments.length <= 6}>
          <summary className="cursor-pointer px-4 py-2 text-sm font-semibold text-muted hover:text-ppc-gold">
            Payments entered ({pool.payments.filter((p) => !p.voidedAt).length}) · {usd(pool.pot)} USD sent in all
          </summary>
          <PaymentsList payments={pool.payments} />
        </details>
      </section>

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <AddOldOrder defaultDate={now} />
          {/* Across every year: this is the first pass over the books, not a view of one year. */}
          <FillStandardPrices count={all.filter((r) => r.kind === 'order' && r.factoryCost === null && r.standard?.complete).length} />
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted">Sort:</span>
          {SORTS.map(([k, label]) => <Link key={k} href={link(year, k)} className={pill(sort === k)}>{label}</Link>)}
        </div>
      </div>

      {/* Keyed by what's on the list, so a line left open after a save shows what was stored. */}
      <FinanceTable key={`${year}:${sort}`} rows={rows} ledger={ledger.orders} hasRate={Boolean(rate)} today={now} />

      <ArchivedOldOrders orders={ledger.orders.filter((l) => l.archivedAt)} />
    </div>
  );
}
