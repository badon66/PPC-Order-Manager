import Link from 'next/link';
import { repo } from '@/lib/data';
import { matchesSearch } from '@/lib/data/logic';
import { computeTotals, playersDressed, shipToSummary } from '@/lib/order-utils';
import { dueLabel, dueStatus, formatShort, today } from '@/lib/dates';
import {
  ACTIVE_STATUSES, DUE_SOON_WINDOW_DAYS, JERSEY_TYPE_LABELS, STATUS_META, UNFINALIZED_STATUSES, awaitingFinish, statusBucket,
} from '@/lib/constants';
import { formatCad, isOverridden, orderValueOf } from '@/lib/pricing';
import { hasDeposit, paymentLabel, paymentsOn } from '@/lib/payments';
import { OrderCardShell } from '@/components/order-card-shell';
import type { QuickEditOrder } from '@/components/order-quick-edit';
import { StageMeter } from '@/components/stage-track';
import { Button, Card, EmptyState, StatusBadge, WebsiteBadge } from '@/components/ui';
import { NewOrderButton } from '@/components/new-order-button';
import type { Order, OrderStatus, RosterEntry, SalePrices } from '@/lib/types';
import { FACTORY_ACTIONS, FACTORY_STEP_LABEL, factoryActivityOf, isFactoryJob } from '@/lib/factory/steps';
import { balanceTotals, jobMoneyOf, usd } from '@/lib/factory/money';
import { poolStateOf } from '@/lib/factory/pool';

export const dynamic = 'force-dynamic';

/**
 * The order board.
 *
 * One grid of every open job, earliest stage at the top and In Production and
 * beyond at the bottom. No section headers: with twelve statuses the headers
 * were most of the page, and the cards' own status badges already say what
 * stage each one is at.
 *
 * The row of buttons across the top is one per stage with its live count.
 * Pressing one PINS that stage's jobs to the top of the grid; everything else
 * stays underneath in its usual order. It's a "bring these to me", not a
 * filter that hides the rest, so you never lose sight of the board. Press it
 * again to unpin.
 *
 * Completed jobs stay behind a toggle. They're reference, not work.
 */

type Search = {
  q?: string;
  /** Pin one stage's jobs to the top of the grid. */
  pin?: string;
  /** Show drafts (incomplete + draft) too. */
  drafts?: string;
  /** Show finished ones too. `completed=1` is kept from the old URL shape. */
  completed?: string;
  /** How the grid is ordered — see SORTS. Absent = by stage. */
  sort?: string;
  /** `archived=1`: show the orders put aside from the quick menu, and only those. */
  archived?: string;
  /**
   * Website enquiries to the top (Keenan, 2026-10-26): every order that came
   * in through the site, whatever its stage — drafts included, since a fresh
   * enquiry is a draft and would otherwise be hidden under Drafts.
   */
  enquiries?: string;
  /** Which completed ones: month | last | two | year | all. */
  range?: string;
};

/** Completed-date windows, as offered in the Completed dropdown. */
const RANGES = [
  ['month', 'This month'],
  ['last', 'Last month'],
  ['two', 'Two months ago'],
  ['year', 'This year'],
  ['all', 'All time'],
] as const;
type Range = (typeof RANGES)[number][0];

/** [first day, last day] of a window, inclusive, as ISO dates. */
function windowFor(range: Range, now: string): [string, string] | null {
  const [y, m] = now.split('-').map(Number);
  const iso = (yy: number, mm: number, d: number) =>
    `${yy}-${String(mm).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const month = (offset: number): [string, string] => {
    const d = new Date(Date.UTC(y, m - 1 - offset, 1));
    const yy = d.getUTCFullYear();
    const mm = d.getUTCMonth() + 1;
    const last = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
    return [iso(yy, mm, 1), iso(yy, mm, last)];
  };
  switch (range) {
    case 'month': return month(0);
    case 'last': return month(1);
    case 'two': return month(2);
    case 'year': return [iso(y, 1, 1), iso(y, 12, 31)];
    default: return null;
  }
}

/* ------------------------------------------------------------------ *
 * Card
 * ------------------------------------------------------------------ */

/**
 * What the quick-edit dialog reads, and nothing else.
 *
 * The card shell is a client component, so whatever it's handed is serialised
 * into the page for every card on the board. The whole order would carry its
 * notes and — on a signed order — the drawn signature, an inline image of
 * tens of kilobytes that the dialog never shows. The record of the sign-off
 * itself stays; only the picture is left behind.
 */
function quickEditOf(o: Order): QuickEditOrder {
  return {
    id: o.id,
    teamName: o.teamName,
    invoiceNumber: o.invoiceNumber,
    status: o.status,
    orderValue: o.orderValue,
    trackingCode: o.trackingCode,
    approvedDate: o.approvedDate,
    approvalRecord: o.approvalRecord ? { ...o.approvalRecord, signatureDataUrl: '' } : o.approvalRecord,
    datePaid: o.datePaid,
    productionStartDate: o.productionStartDate,
    productionFinishDate: o.productionFinishDate,
    estimatedFinishDate: o.estimatedFinishDate,
    completedAt: o.completedAt,
    createdAt: o.createdAt,
    sentToFactoryAt: o.sentToFactoryAt,
    jerseyTier: o.jerseyTier,
    jerseyType: o.jerseyType,
    sockType: o.sockType,
    pantShellType: o.pantShellType,
    sets: o.sets,
    orderMode: o.orderMode,
    stitchedSublimatedLogos: o.stitchedSublimatedLogos,
    shoulderCut: o.shoulderCut,
    hasCaptainPatches: o.hasCaptainPatches,
    captainCQuantity: o.captainCQuantity,
    captainAQuantity: o.captainAQuantity,
    captainAwayCQuantity: o.captainAwayCQuantity,
    captainAwayAQuantity: o.captainAwayAQuantity,
    multiPanelSocks: o.multiPanelSocks,
    customerEmails: o.customerEmails,
    paymentsReceived: o.paymentsReceived,
    archivedAt: o.archivedAt,
    contactEmail: o.contactEmail,
    shareToken: o.shareToken,
    rosterToken: o.rosterToken,
    requestClientDetails: o.requestClientDetails,
    clientLinkSections: o.clientLinkSections,
    requestApproval: o.requestApproval,
    keeperCounts: o.sets.map((_, i) => (o.keeperJerseys ?? []).filter((k) => k.setIndex === i).length),
  };
}

function OrderCard({
  order, roster, now, prices, notes = 0, factoryNew = 0, factoryStep = null,
}: {
  order: Order; roster: RosterEntry[]; now: string; notes?: number;
  /** The saved price list (Settings): what an order without a hand-set value is priced from. */
  prices: SalePrices;
  /** Factory moves Keenan hasn't cleared. */
  factoryNew?: number;
  /** Where the factory says the job is at. */
  factoryStep?: string | null;
}) {
  const totals = computeTotals(order, roster);
  const shipTo = shipToSummary(order);
  const bucket = statusBucket(order.status);
  const due = dueStatus(order.estimatedFinishDate, DUE_SOON_WINDOW_DAYS, now);

  /*
   * The finish date used to be a gold bar whatever the date said, so a job
   * three weeks late looked exactly like one due in March. It's the single
   * most decision-shaped fact on the card, so it's coloured by what it means.
   *
   * Urgency is only claimed for live jobs still being finished. A draft
   * carrying a date from six weeks ago is not late — nobody is waiting on it
   * — and a shipped order past its estimate is not late either, it's
   * shipped. Painting either red teaches you to ignore red where it matters.
   */
  const urgent = bucket === 'active' && awaitingFinish(order.status);
  const shippedOut = !awaitingFinish(order.status);
  const dueTone = !urgent
    ? 'bg-surface-2 text-muted border border-line'
    : due === 'overdue'
      ? 'bg-red-500 text-white'
      : due === 'due-soon'
        ? 'bg-amber-400 text-black'
        : 'bg-ppc-gold text-black';

  return (
    <OrderCardShell order={quickEditOf(order)} prices={prices}>
    <Card className="flex h-full flex-col p-4 transition-colors hover:border-ppc-gold/50">
      <div className="flex items-start justify-between gap-3">
        <h3 className="text-base font-bold leading-tight">{order.teamName || 'Untitled order'}</h3>
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          {/* Open notes from the team's or factory's sheet, waiting to be read. */}
          {notes > 0 && (
            <a
              href={`/orders/${order.id}#sheet-notes`}
              title={`${notes} open note${notes === 1 ? '' : 's'} from the sheets`}
              className="rounded-full bg-ppc-gold px-2 py-0.5 text-xs font-bold text-black"
            >
              💬 {notes}
            </a>
          )}
          {(factoryNew > 0 || factoryStep) && (
            <a
              href={`/orders/${order.id}#factory`}
              title={factoryNew > 0 ? `${factoryNew} new from the factory` : `Factory: ${factoryStep}`}
              className={`rounded-full px-2 py-0.5 text-xs font-bold ${factoryNew > 0 ? 'bg-ppc-gold text-black' : 'border border-line text-muted'}`}
            >
              🏭 {factoryStep ?? ''}{factoryNew > 0 ? ` · ${factoryNew}` : ''}
            </a>
          )}
          {order.source === 'website' && <WebsiteBadge />}
          <StatusBadge status={order.status} />
        </div>
      </div>

      {/* Position on the track, without reading the badge. */}
      <div className="mt-2.5">
        <StageMeter status={order.status} />
      </div>

      {/*
        * Money under the phase, factory under the name. KEENAN'S BOARD ONLY.
        * Three dots for the three payments, lit as they come in — solid when
        * Keenan marked them, faint when it's a guess from the stage (see
        * lib/payments.ts). The factory mark appears once it's gone to Michael.
        */}
      {STATUS_META[order.status].order >= STATUS_META.design_talk.order && (() => {
        const pay = paymentsOn(order);
        const dots = [pay.initialDeposit, pay.productionDeposit, pay.finalPayment];
        const guess = pay.source === 'inferred';
        const any = dots.some(Boolean);
        return (
          <div className="mt-2 flex items-center justify-between gap-2 text-xs">
            <span>
              {order.sentToFactoryAt && (
                <span title={`Sent to factory ${formatShort(order.sentToFactoryAt)}`} className="inline-flex h-6 items-center gap-1 rounded-md border border-ppc-gold/40 bg-ppc-gold/10 px-1.5 text-ppc-gold">
                  <span aria-hidden className="leading-none">🏭</span>
                  <span className="leading-none">{formatShort(order.sentToFactoryAt)}</span>
                </span>
              )}
            </span>
            <span
              title={`${paymentLabel(pay)}${guess ? ' — from the order’s stage, not marked yet' : ''}`}
              className="inline-flex h-6 items-center gap-1.5 rounded-md border border-line bg-surface-2 px-1.5"
            >
              <span aria-hidden className="text-[0.8rem] leading-none">💵</span>
              <span className="inline-flex items-center gap-0.5">
                {dots.map((on, i) => (
                  <span
                    key={i}
                    aria-hidden
                    className={`inline-block h-2 w-2 rounded-full ${on ? (guess ? 'bg-emerald-400/50' : 'bg-emerald-400') : 'bg-neutral-600'}`}
                  />
                ))}
              </span>
              <span className={`leading-none ${any ? (guess ? 'text-emerald-300/70' : 'text-emerald-300') : 'text-muted'}`}>
                {paymentLabel(pay)}{guess && any ? '?' : ''}
              </span>
            </span>
          </div>
        );
      })()}

      <dl className="mt-3 space-y-1.5 text-sm">
        <Row label="Invoice" value={order.invoiceNumber || '—'} />
        <Row
          label="Jersey Type"
          value={order.jerseyType ? JERSEY_TYPE_LABELS[order.jerseyType] : 'N/A'}
        />
        <Row label="Total Jerseys" value={String(totals.totalJerseys)} />
        {shipTo && <Row label="Ship To" value={shipTo} />}
        {/* Keenan's board only. This card never renders on a public page. */}
        {STATUS_META[order.status].order >= STATUS_META.design_talk.order && (
          <Row label={isOverridden(order) ? 'Value (set)' : 'Value'} value={formatCad(orderValueOf(order, prices))} />
        )}
      </dl>

      {shippedOut ? (
        /* The promise is over. Show the day it went out, not how it compared. */
        <div className="mt-3 flex items-center justify-between rounded-lg border border-emerald-500/50 bg-emerald-500/10 px-3 py-2 text-sm font-bold text-emerald-200">
          <span>{order.completedAt ? formatShort(order.completedAt) : '—'}</span>
          <span>{order.status === 'completed' ? 'Completed' : 'Shipped'}</span>
        </div>
      ) : order.estimatedFinishDate ? (
        <div
          className={`mt-3 flex items-center justify-between rounded-lg px-3 py-2 text-sm font-bold ${dueTone}`}
        >
          <span>{formatShort(order.estimatedFinishDate)}</span>
          <span>{urgent ? dueLabel(order.estimatedFinishDate, now) : 'Est. finish'}</span>
        </div>
      ) : (
        /*
         * Named rather than left blank. A live job with no finish date is a
         * thing to fix, not a gap in the layout — it's also invisible to the
         * production queue until someone sets one.
         */
        bucket === 'active' && (
          <div className="mt-3 rounded-lg border border-dashed border-line px-3 py-2 text-sm font-semibold text-muted">
            No finish date set
          </div>
        )
      )}

      {totals.mismatch && (
        <p className="mt-3 rounded-lg border border-amber-500/50 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-200">
          Roster and set quantities disagree
        </p>
      )}

      <p className="mt-3 text-xs text-muted">Updated {formatShort(order.updatedAt.slice(0, 10))}</p>

      {/* An enquiry's card opens what the team wrote on the site, or the order sheet built from it. */}
      {order.enquiry ? (
        <div className="mt-3 flex gap-2 border-t border-line pt-3">
          <Button href={`/orders/${order.id}#enquiry`} className="flex-1">
            Enquiry
          </Button>
          <Button href={`/orders/${order.id}/edit`} className="flex-1">
            Edit
          </Button>
          <Button href={`/orders/${order.id}`} variant="primary" className="flex-1">
            Order Sheet
          </Button>
        </div>
      ) : (
        <div className="mt-3 flex gap-2 border-t border-line pt-3">
          <Button href={`/orders/${order.id}/edit`} className="flex-1">
            Edit
          </Button>
          <Button href={`/orders/${order.id}`} variant="primary" className="flex-1">
            View Details
          </Button>
        </div>
      )}
    </Card>
    </OrderCardShell>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-line/60 pb-1.5">
      <dt className="text-muted">{label}</dt>
      <dd className="text-right font-semibold">{value}</dd>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Controls
 * ------------------------------------------------------------------ */

/*
 * One chip, three uses: a stage button, the Drafts summary, the Completed
 * summary. The dropdowns used to be a size smaller than the button beside
 * them, which read as two different kinds of thing. They aren't.
 */
const CHIP =
  'inline-flex h-10 cursor-pointer list-none items-center gap-1.5 whitespace-nowrap rounded-lg border px-3 text-sm font-semibold transition-colors';
const CHIP_ON = 'border-ppc-gold bg-ppc-gold/15 text-ppc-gold';
const CHIP_OFF = 'border-line bg-surface-2 hover:border-ppc-gold/60';
const CHIP_EMPTY = 'border-line bg-surface-2/40 text-muted opacity-50';
const COUNT = 'rounded-md px-1.5 py-0.5 text-xs tabular-nums';
const COUNT_ON = 'bg-ppc-gold text-black';

function StageButton({
  status,
  count,
  href,
  pinned,
}: {
  status: OrderStatus;
  count: number;
  href: string;
  pinned: boolean;
}) {
  const meta = STATUS_META[status];
  const skin = pinned ? CHIP_ON : count === 0 ? CHIP_EMPTY : CHIP_OFF;
  return (
    <Link
      href={href}
      aria-pressed={pinned}
      title={pinned ? `Unpin ${meta.label}` : `Bring ${meta.label} to the top`}
      className={`${CHIP} ${skin}`}
    >
      <span aria-hidden>{meta.emoji}</span>
      {meta.label}
      <span className={`${COUNT} ${pinned ? COUNT_ON : count ? 'bg-surface text-fg' : 'text-muted'}`}>{count}</span>
    </Link>
  );
}

/*
 * The two panels at the top right. KEENAN ONLY.
 *
 * Left is money: Confirmed and Pipeline across the top (what's real, what
 * might be), Year to date and Total sales across the bottom (what's done).
 * Total sales is the biggest figure on the page, because it's the one.
 * Right is the shop's count: orders, teams, players, jerseys, socks, shells,
 * all from completed work. The two are the same height and shape so they
 * read as a pair.
 */
function Stat({
  label,
  value,
  hint,
  size = 'md',
  tone = 'gold',
}: {
  label: string;
  value: string;
  hint?: string;
  size?: 'md' | 'lg' | 'xl';
  tone?: 'gold' | 'plain' | 'onGold';
}) {
  const num = size === 'xl' ? 'text-3xl' : size === 'lg' ? 'text-2xl' : 'text-xl';
  const colour = tone === 'gold' ? 'text-ppc-gold' : tone === 'onGold' ? 'text-black' : 'text-foreground';
  const label2 = tone === 'onGold' ? 'text-black/70' : 'text-muted';
  return (
    <div className="min-w-0">
      <div className={`text-[0.65rem] font-bold uppercase tracking-widest ${label2}`}>{label}</div>
      <div className={`${num} font-black leading-tight tabular-nums ${colour}`}>{value}</div>
      {hint && <div className={`text-[0.7rem] leading-tight ${label2}`}>{hint}</div>}
    </div>
  );
}

function MoneyPanel({
  confirmed,
  pipeline,
  ytd,
  total,
  hints,
}: {
  confirmed: number;
  pipeline: number;
  ytd: number;
  total: number;
  hints: { confirmed: string; pipeline: string; ytd: string; total: string };
}) {
  return (
    <div className="flex w-full min-w-0 flex-col sm:w-auto sm:min-w-[22rem] justify-between gap-2.5 rounded-xl border-2 border-ppc-gold bg-ppc-gold/10 px-4 py-3">
      <div className="grid grid-cols-2 gap-3">
        <Stat label="💵 Confirmed" value={formatCad(confirmed)} hint={hints.confirmed} size="lg" />
        <Stat label="🔄 Pipeline" value={formatCad(pipeline)} hint={hints.pipeline} tone="plain" />
      </div>
      <div className="grid grid-cols-2 gap-3 rounded-lg bg-ppc-gold px-3.5 py-2.5">
        <Stat label="Year to date" value={formatCad(ytd)} hint={hints.ytd} tone="onGold" />
        <Stat label="🏆 Total sales" value={formatCad(total)} hint={hints.total} size="xl" tone="onGold" />
      </div>
    </div>
  );
}

function NumbersPanel({
  completed,
  players,
  jerseys,
  socks,
  shells,
}: {
  completed: number;
  players: number;
  jerseys: number;
  socks: number;
  shells: number;
}) {
  const n = (x: number) => x.toLocaleString('en-CA');
  return (
    <div className="flex w-full min-w-0 flex-col sm:w-auto sm:min-w-[22rem] justify-between gap-2.5 rounded-xl border-2 border-line bg-surface-2 px-4 py-3">
      <div className="text-[0.65rem] font-bold uppercase tracking-widest text-muted">The numbers · all time</div>
      <div className="grid grid-cols-2 gap-3">
        <Stat label="Players dressed" value={n(players)} size="xl" />
        <Stat label="Products sold" value={n(jerseys + socks + shells)} size="xl" />
      </div>
      <div className="grid grid-cols-4 gap-3 border-t border-line pt-2.5">
        <Stat label="Teams happy" value={n(completed)} tone="plain" />
        <Stat label="Jerseys" value={n(jerseys)} tone="plain" />
        <Stat label="Socks" value={n(socks)} tone="plain" />
        <Stat label="Pant shells" value={n(shells)} tone="plain" />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Page
 * ------------------------------------------------------------------ */

const PRICED_FROM = STATUS_META.design_talk.order;

/**
 * Ways to order the board (Keenan, 2026-11-09). "By stage" is the board as
 * it always was; the rest put one question first. Pinning a stage or
 * bringing up the enquiries still lifts those to the top within any of them.
 */
const SORTS = [
  ['stage', 'By stage'],
  ['due', 'Due soonest'],
  ['biggest', 'Biggest order'],
  ['value', 'Highest value'],
  ['newest', 'Newest'],
  ['oldest', 'Oldest'],
  ['updated', 'Recently updated'],
  ['notes', 'Open notes'],
] as const;
type SortKey = (typeof SORTS)[number][0];

export default async function OrdersPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const search = sp.q ?? '';
  const allStatuses = [...UNFINALIZED_STATUSES, ...ACTIVE_STATUSES, 'completed' as OrderStatus];
  const pin = (allStatuses as string[]).includes(sp.pin ?? '') ? (sp.pin as OrderStatus) : null;
  const showDrafts = sp.drafts === '1' || (pin !== null && (UNFINALIZED_STATUSES as string[]).includes(pin));
  const showCompleted = sp.completed === '1' || pin === 'completed';
  const showEnquiries = sp.enquiries === '1';
  const range: Range = (RANGES.map((r) => r[0]) as string[]).includes(sp.range ?? '') ? (sp.range as Range) : 'month';
  const now = today();

  // Archived orders are hidden from the board (the quick menu's Archive); `?archived=1` shows them instead.
  /*
   * EVERY order, searched or not (2026-12-23). The search used to be passed to
   * this read, so the money panels, the stage counts and the factory strip
   * were all worked out from the matches alone — search for one team and
   * "Total sales" became that one order. A search only decides which CARDS
   * show (`found`, below); every number on the page stays the whole board's.
   */
  const [everything, settings] = await Promise.all([repo.listOrders({ status: 'all', includeCompleted: true }), repo.getSettings()]);
  // A search looks through everything: drafts, completed (any date), archived. No switch hides a match.
  const found = search.trim() ? everything.filter((o) => matchesSearch(o, search)) : null;
  const prices = settings.salePrices;
  const showArchived = sp.archived === '1';
  const archivedCount = everything.filter((o) => o.archivedAt).length;
  const all = everything.filter((o) => Boolean(o.archivedAt) === showArchived);
  const countOf = (s: OrderStatus) => all.filter((o) => o.status === s).length;
  const draftsCount = all.filter((o) => statusBucket(o.status) === 'unfinalized').length;
  const isEnquiry = (o: Order) => o.source === 'website' || Boolean(o.enquiry);
  const enquiries = all.filter((o) => isEnquiry(o) && statusBucket(o.status) !== 'completed');

  /*
   * Money, Keenan's eyes only (this page is behind the access code).
   *   outgoing  every open job from Design Talk on — what's in the pipeline
   *   YTD       completed this calendar year, by the day it was completed
   * An unpriced order contributes nothing, and says so in the hint.
   */
  /*
   *   pipeline   every open job from Design Talk on — the big number
   *   confirmed  the open jobs with a deposit in — money that's real
   *   YTD        completed this year, PLUS anything in production or beyond
   *              that isn't finished yet: it's sold, it's being made, it
   *              counts for the year it's being made in
   */
  const priced = (o: Order) => orderValueOf(o, prices) ?? 0;
  const open = all.filter((o) => statusBucket(o.status) !== 'completed');
  const pipeline = open.filter((o) => STATUS_META[o.status].order >= PRICED_FROM);
  const confirmed = pipeline.filter(hasDeposit);
  const pipelineTotal = pipeline.reduce((n, o) => n + priced(o), 0);
  const confirmedTotal = confirmed.reduce((n, o) => n + priced(o), 0);
  const unpriced = pipeline.filter((o) => orderValueOf(o, prices) === null).length;
  const yearStart = `${now.slice(0, 4)}-01-01`;
  const ytdDone = all.filter((o) => o.status === 'completed' && (o.completedAt ?? '') >= yearStart);
  const ytdMaking = open.filter((o) => STATUS_META[o.status].order >= STATUS_META.in_production.order);
  const ytdOrders = [...ytdDone, ...ytdMaking];
  const ytd = ytdOrders.reduce((n, o) => n + priced(o), 0);
  // Total sales: everything that has reached the factory or beyond, ever.
  // Same rule as YTD without the year.
  const soldEver = all.filter((o) => STATUS_META[o.status].order >= STATUS_META.in_production.order);
  const totalSales = soldEver.reduce((n, o) => n + priced(o), 0);

  // The shop's numbers, from completed work. Totals come off the declared
  // quantities (computeTotals needs no roster for that).
  const done = all.filter((o) => o.status === 'completed');
  const doneTotals = done.map((o) => computeTotals(o, []));
  const jerseys = doneTotals.reduce((n, t) => n + t.totalJerseys, 0);
  const numbers = {
    // One happy team per finished order.
    completed: done.length,
    // People, not jerseys (2026-10-28): a home/away set dresses the same 18
    // players twice — 36 jerseys, 18 players dressed.
    players: done.reduce((n, o) => n + playersDressed(o), 0),
    jerseys,
    // Ordered in pairs, counted as singles: 173 pairs is 346 socks.
    socks: doneTotals.reduce((n, t) => n + t.totalSockPairs, 0) * 2,
    shells: doneTotals.reduce((n, t) => n + t.totalPantShells, 0),
  };

  // Completed, windowed by the day it was marked complete.
  const win = windowFor(range, now);
  const completedInRange = all.filter(
    (o) => o.status === 'completed' && (!win || ((o.completedAt ?? '') >= win[0] && (o.completedAt ?? '') <= win[1])),
  );

  const sort: SortKey = (SORTS.map((x) => x[0]) as string[]).includes(sp.sort ?? '') ? (sp.sort as SortKey) : 'stage';
  const linkTo = (patch: Partial<Record<'pin' | 'drafts' | 'completed' | 'range' | 'enquiries' | 'sort', string | null>>) => {
    const p = new URLSearchParams();
    if (search) p.set('q', search);
    const next = {
      pin: 'pin' in patch ? patch.pin : pin,
      drafts: 'drafts' in patch ? patch.drafts : showDrafts ? '1' : null,
      completed: 'completed' in patch ? patch.completed : showCompleted ? '1' : null,
      range: 'range' in patch ? patch.range : range !== 'month' ? range : null,
      enquiries: 'enquiries' in patch ? patch.enquiries : showEnquiries ? '1' : null,
      sort: 'sort' in patch ? patch.sort : sort !== 'stage' ? sort : null,
    };
    if (next.sort) p.set('sort', next.sort);
    if (next.enquiries) p.set('enquiries', '1');
    if (next.pin) p.set('pin', next.pin);
    if (next.drafts) p.set('drafts', '1');
    if (next.completed) p.set('completed', '1');
    if (next.range) p.set('range', next.range);
    const qs = p.toString();
    return qs ? `/orders?${qs}` : '/orders';
  };

  const shownList = found ?? [
    ...all.filter((o) => (ACTIVE_STATUSES as string[]).includes(o.status)),
    ...(showDrafts ? all.filter((o) => statusBucket(o.status) === 'unfinalized') : []),
    ...(showCompleted ? completedInRange : []),
    // Enquiries on: every open enquiry, even the drafts the board hides.
    ...(showEnquiries ? enquiries : []),
  ];
  const shown = shownList.filter((o, i) => shownList.findIndex((x) => x.id === o.id) === i);

  // One read for every shown order's roster, alongside the note counts —
  // not an order bundle per card.
  const [rostersById, noteCounts, factoryLog, rawLedger] = await Promise.all([
    repo.rostersForOrders(shown),
    repo.openPageNoteCounts(),
    // Everything the factory has done, any order: the alerts and approvals below.
    repo.historyByActions(null, FACTORY_ACTIONS),
    // The pot of payments to the factory (and the old orders it also pays): for the balance strip.
    repo.getFinanceLedger(),
  ]);
  const pool = poolStateOf(everything.filter(isFactoryJob), factoryLog, rawLedger);
  const factoryByOrder = new Map<string, ReturnType<typeof factoryActivityOf>>();
  // What's owed to the factory across every job — same rule as the balance page (lib/factory/money.ts).
  const factoryMoney = [];
  // `everything`, not `all`: an archived order still owes the factory and can still be waiting on an approval.
  for (const o of everything) {
    const mine = factoryLog.filter((h) => h.orderId === o.id);
    if (!mine.length) continue;
    const activity = factoryActivityOf(mine);
    factoryByOrder.set(o.id, activity);
    if (isFactoryJob(o)) {
      const step = activity.state.step;
      factoryMoney.push(jobMoneyOf(mine, step === 'completed' || step === 'shipped' || STATUS_META[o.status].order > STATUS_META.in_production.order, pool.shares.get(o.id) ?? 0));
    }
  }
  const factoryOwed = balanceTotals(factoryMoney, pool.left);
  // Completed / Shipped requests waiting on Keenan, whatever the board is showing.
  const approvals = everything.flatMap((o) => {
    const f = factoryByOrder.get(o.id);
    return f?.state.pending ? [{ order: o, pending: f.state.pending }] : [];
  });
  const bundles = shown.map((o) => ({ order: o, roster: rostersById[o.id] ?? [] }));

  // Enquiries (when brought up) first, then the pinned stage; then pipeline
  // position; then soonest finish date.
  const rank = (o: Order) =>
    showEnquiries && isEnquiry(o) ? -2 : pin && o.status === pin ? -1 : STATUS_META[o.status].order;
  // Lifted to the top whatever the sort: the enquiries when brought up, then a pinned stage.
  const lift = (o: Order) => (showEnquiries && isEnquiry(o) ? 0 : pin && o.status === pin ? 1 : 2);
  const byDue = (a: Order, b: Order) => {
    const da = a.estimatedFinishDate ?? '';
    const db2 = b.estimatedFinishDate ?? '';
    if (da && db2 && da !== db2) return da.localeCompare(db2);
    if (da !== db2) return da ? -1 : 1;
    return 0;
  };
  const jerseysOf = (x: (typeof bundles)[number]) => computeTotals(x.order, x.roster).totalJerseys;
  bundles.sort((a, b) => {
    const l = lift(a.order) - lift(b.order);
    if (l !== 0) return l;
    let r = 0;
    switch (sort) {
      case 'due': r = byDue(a.order, b.order); break;
      case 'biggest': r = jerseysOf(b) - jerseysOf(a); break;
      case 'value': r = (orderValueOf(b.order, prices) ?? -1) - (orderValueOf(a.order, prices) ?? -1); break;
      case 'newest': r = b.order.createdAt.localeCompare(a.order.createdAt); break;
      case 'oldest': r = a.order.createdAt.localeCompare(b.order.createdAt); break;
      case 'updated': r = b.order.updatedAt.localeCompare(a.order.updatedAt); break;
      case 'notes': r = (noteCounts[b.order.id] ?? 0) - (noteCounts[a.order.id] ?? 0); break;
      default: r = rank(a.order) - rank(b.order) || byDue(a.order, b.order);
    }
    return r || b.order.updatedAt.localeCompare(a.order.updatedAt);
  });

  // The working stages across the top; In Production and Completed sit with
  // search, because that's where the eye goes to find a specific job.
  const topStages = ACTIVE_STATUSES.filter((s) => s !== 'in_production');
  const activeCount = all.filter((o) => statusBucket(o.status) === 'active').length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Orders</h1>
          <p className="text-sm text-muted">
            {activeCount} live job{activeCount === 1 ? '' : 's'}
            {found && ` · ${found.length} found for “${search.trim()}”, from every stage (drafts, completed and archived included)`}
          </p>
        </div>
        <NewOrderButton label="+ New Order" />
      </div>

      {/*
        * Row one: every stage you can pin, left, spread across the width;
        * money on the right. Row two: the search box takes the whole width
        * the grid below it has, with In Production, Drafts and Completed in
        * one matching set at its right end.
        */}
      {/*
        * The chips want at least ~40rem before the money is allowed to share
        * their row. On the ultrawide that's both on one line; on a laptop the
        * money drops to its own row instead of squeezing the chips into a
        * column one chip tall.
        */}
      <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
        <div className="flex min-w-0 flex-1 basis-[40rem] flex-wrap gap-2">
          {topStages.map((s) => (
            <StageButton key={s} status={s} count={countOf(s)} pinned={pin === s} href={linkTo({ pin: pin === s ? null : s })} />
          ))}
        </div>
        <div className="ml-auto flex w-full flex-wrap gap-3 sm:w-auto sm:shrink-0">
          <MoneyPanel
            confirmed={confirmedTotal}
            pipeline={pipelineTotal}
            ytd={ytd}
            total={totalSales}
            hints={{
              confirmed: `${confirmed.length} open with a deposit in`,
              pipeline: unpriced
                ? `${pipeline.length} open from Design Talk on · ${unpriced} unpriced`
                : `${pipeline.length} open from Design Talk on`,
              ytd: `${ytdDone.length} done + ${ytdMaking.length} in production, ${now.slice(0, 4)}`,
              total: `${soldEver.length} order${soldEver.length === 1 ? '' : 's'} sold, all time`,
            }}
          />
          <NumbersPanel {...numbers} />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <form className="flex min-w-[16rem] flex-1 items-center gap-2" action="/orders">
          <input name="q" defaultValue={search} placeholder="Search by team name or invoice number…" className="flex-1" />
          {pin && <input type="hidden" name="pin" value={pin} />}
          {showDrafts && <input type="hidden" name="drafts" value="1" />}
          {showCompleted && <input type="hidden" name="completed" value="1" />}
          {showEnquiries && <input type="hidden" name="enquiries" value="1" />}
          {sort !== 'stage' && <input type="hidden" name="sort" value={sort} />}
          {range !== 'month' && <input type="hidden" name="range" value={range} />}
          <Button type="submit">Search</Button>
        </form>

        <div className="flex w-full flex-wrap gap-2 sm:w-auto sm:shrink-0">
          {/* How the grid is ordered. */}
          <details className="relative">
            <summary className={`${CHIP} ${sort !== 'stage' ? CHIP_ON : CHIP_OFF}`}>
              <span aria-hidden>↕</span>
              {SORTS.find((x) => x[0] === sort)?.[1]}
              <span aria-hidden className="text-xs">▾</span>
            </summary>
            <div className="absolute right-0 z-30 mt-1 w-48 rounded-lg border border-line bg-surface p-1.5 shadow-xl">
              <div className="px-2 py-1 text-[0.65rem] font-bold uppercase tracking-wide text-muted">Sort by</div>
              {SORTS.map(([key, label]) => (
                <Link
                  key={key}
                  href={linkTo({ sort: key === 'stage' ? null : key })}
                  className={`block rounded px-2 py-1 text-sm ${sort === key ? 'bg-ppc-gold/15 font-semibold text-ppc-gold' : 'hover:bg-surface-2'}`}
                >
                  {label}
                </Link>
              ))}
            </div>
          </details>
          {/* Website enquiries to the top — drafts and all. Each card then offers the enquiry and the order sheet. */}
          <Link
            href={linkTo({ enquiries: showEnquiries ? null : '1' })}
            aria-pressed={showEnquiries}
            title={showEnquiries ? 'Put the enquiries back' : 'Bring every website enquiry to the top'}
            className={`${CHIP} ${showEnquiries ? CHIP_ON : enquiries.length === 0 ? CHIP_EMPTY : CHIP_OFF}`}
          >
            <span aria-hidden>📨</span>
            Enquiries
            <span className={`${COUNT} ${showEnquiries ? COUNT_ON : 'bg-surface text-fg'}`}>{enquiries.length}</span>
          </Link>
          <StageButton status="in_production" count={countOf('in_production')} pinned={pin === 'in_production'} href={linkTo({ pin: pin === 'in_production' ? null : 'in_production' })} />

          <details className="relative">
            <summary className={`${CHIP} ${showDrafts ? CHIP_ON : CHIP_OFF}`}>
              <span aria-hidden>{STATUS_META.draft.emoji}</span>
              Drafts
              <span className={`${COUNT} ${showDrafts ? COUNT_ON : 'bg-surface text-fg'}`}>{draftsCount}</span>
              <span aria-hidden className="text-xs">▾</span>
            </summary>
            <div className="absolute right-0 z-30 mt-1 flex w-56 flex-col gap-1 rounded-lg border border-line bg-surface p-1.5 shadow-xl">
              {UNFINALIZED_STATUSES.map((s) => (
                <StageButton key={s} status={s} count={countOf(s)} pinned={pin === s} href={linkTo({ pin: pin === s ? null : s, drafts: '1' })} />
              ))}
              <Link href={linkTo({ pin: null, drafts: showDrafts ? null : '1' })} className="px-2 py-1 text-xs text-muted hover:text-ppc-gold">
                {showDrafts ? 'Hide drafts' : 'Show all drafts'}
              </Link>
            </div>
          </details>

          <details className="relative">
            <summary className={`${CHIP} ${showCompleted ? CHIP_ON : CHIP_OFF}`}>
              <span aria-hidden>{STATUS_META.completed.emoji}</span>
              Completed
              <span className={`${COUNT} ${showCompleted ? COUNT_ON : 'bg-surface text-fg'}`}>{completedInRange.length}</span>
              <span aria-hidden className="text-xs">▾</span>
            </summary>
            <div className="absolute right-0 z-30 mt-1 w-52 rounded-lg border border-line bg-surface p-1.5 shadow-xl">
              <div className="px-2 py-1 text-[0.65rem] font-bold uppercase tracking-wide text-muted">Date completed</div>
              {RANGES.map(([key, label]) => (
                <Link
                  key={key}
                  href={linkTo({ pin: null, completed: '1', range: key === 'month' ? null : key })}
                  className={`block rounded px-2 py-1 text-sm ${showCompleted && range === key ? 'bg-ppc-gold/15 font-semibold text-ppc-gold' : 'hover:bg-surface-2'}`}
                >
                  {label}
                </Link>
              ))}
              {showCompleted && (
                <Link href={linkTo({ pin: null, completed: null, range: null })} className="mt-1 block border-t border-line px-2 py-1 text-xs text-muted hover:text-ppc-gold">
                  Hide completed
                </Link>
              )}
            </div>
          </details>
        </div>
      </div>

      {approvals.length > 0 && (
        <div className="rounded-xl border-2 border-ppc-gold bg-ppc-gold/10 p-3">
          <p className="text-xs font-bold uppercase tracking-wide text-ppc-gold">
            The factory is waiting on you ({approvals.length})
          </p>
          <ul className="mt-2 flex flex-wrap gap-2">
            {approvals.map(({ order, pending }) => (
              <li key={order.id}>
                <Link
                  href={`/orders/${order.id}#factory`}
                  className="inline-flex items-center gap-2 rounded-lg border border-ppc-gold/60 bg-surface px-3 py-1.5 text-sm font-semibold hover:bg-ppc-gold/10"
                >
                  <span>{order.teamName || 'Untitled order'}</span>
                  <span className="text-ppc-gold">marked {FACTORY_STEP_LABEL[pending.step]} — approve →</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}

      {factoryMoney.length > 0 && (
        <Link href="/finances" className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border border-line bg-surface px-3 py-2 text-sm hover:border-ppc-gold/60">
          <span className="text-xs font-bold uppercase tracking-wide text-muted">🏭 Factory balance</span>
          <span>Due now <span className="font-bold tabular-nums text-ppc-gold">{usd(factoryOwed.dueNow)}</span></span>
          <span>Outstanding <span className="font-bold tabular-nums">{usd(factoryOwed.outstanding)}</span></span>
          <span className="text-xs text-muted">USD · open →</span>
        </Link>
      )}

      {(archivedCount > 0 || showArchived) && (
        <p className="text-sm">
          {showArchived ? (
            <>
              <span className="font-bold text-ppc-gold">Showing {all.length} archived order{all.length === 1 ? '' : 's'}.</span>{' '}
              <span className="text-muted">Double-click one to bring it back.</span>{' '}
              <Link href="/orders" className="font-semibold text-ppc-gold hover:underline">← Back to the board</Link>
            </>
          ) : (
            <Link href="/orders?archived=1" className="text-xs font-semibold text-muted hover:text-ppc-gold">▸ {archivedCount} archived order{archivedCount === 1 ? '' : 's'} hidden</Link>
          )}
        </p>
      )}

      {showEnquiries && (
        <p className="text-sm text-muted">
          <span className="font-semibold text-ppc-gold">Website enquiries</span> at the top — {enquiries.length} open.{' '}
          <Link href={linkTo({ enquiries: null })} className="font-semibold text-ppc-gold hover:underline">Put them back</Link>
        </p>
      )}
      {pin && (
        <p className="text-sm text-muted">
          <span className="font-semibold text-ppc-gold">{STATUS_META[pin].label}</span> pinned to the top.{' '}
          <Link href={linkTo({ pin: null })} className="font-semibold text-ppc-gold hover:underline">Unpin</Link>
        </p>
      )}

      {bundles.length === 0 ? (
        <EmptyState
          title={search ? 'Nothing matches that search.' : 'No live jobs right now.'}
          hint={search ? 'Try a different team name or invoice number.' : 'Start a new order, or open Drafts or Completed.'}
        />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 4xl:grid-cols-5">
          {bundles.map(({ order, roster }) => (
            <OrderCard
              key={order.id}
              order={order}
              roster={roster}
              now={now}
              prices={prices}
              notes={noteCounts[order.id] ?? 0}
              factoryNew={factoryByOrder.get(order.id)?.unread ?? 0}
              factoryStep={factoryByOrder.get(order.id)?.state.step ? FACTORY_STEP_LABEL[factoryByOrder.get(order.id)!.state.step!] : null}
            />
          ))}
        </div>
      )}
    </div>
  );
}
