'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { composeUpdateMail, type UpdateMailInput } from '@/lib/data/update-mail';
import { MANUAL_MESSAGE_ID, MONEY_STAGES, formatAmount, type DueUpdate } from '@/lib/data/customer-updates-logic';
import {
  ALREADY_PAID_DETAIL, MOCKUP_VERSIONS, PAYMENT_KINDS, PAYMENT_KIND_LABEL, UPDATE_STAGE_LABEL,
  type CustomerEmailRecord, type MockupVersion, type PaymentKind, type UpdateStage, type ViewableAsset,
} from '@/lib/types';
import { formatTimestamp } from '@/lib/dates';
import { sendUpdateAction, setOrderExtraEmails } from '@/app/orders/[id]/update-actions';
import { markUpdateSentAction } from '@/app/orders/mark-sent-action';
import { useRouter } from 'next/navigation';
import { FinishedPhotos } from '@/components/finished-photos';

const capitalize = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/** The payment picker's buttons. Keenan's words for them; the email and the history keep PAYMENT_KIND_LABEL. */
const PAYMENT_KIND_BUTTON: Record<PaymentKind, string> = {
  initial_deposit: 'Initial deposit',
  production_deposit: 'Pre-production deposit (50%)',
  final_payment: 'Final payment',
};

/** Reverse of `PAYMENT_KIND_LABEL`: which kind a sent record's `detail` names,
 *  or null if it doesn't match any (older records, or no detail at all). */
function paymentKindFromDetail(detail: string | undefined): PaymentKind | null {
  if (!detail) return null;
  const hit = (Object.entries(PAYMENT_KIND_LABEL) as Array<[PaymentKind, string]>).find(([, label]) => label === detail);
  return hit ? hit[0] : null;
}

/**
 * "Email the customer this update?" One card per due email: recipient,
 * subject, a preview, the amount box for the three request emails, Send and
 * Not now. Below it, what has already gone, each with Resend (or, for one
 * marked sent by hand, the chance to send it properly).
 *
 * Three ways off a card. "Send" sends. "Already sent" records that the team
 * already knows — a text, a call, an email from Keenan's own inbox — so the
 * card is gone for good and shows under "Sent to the customer" as done by
 * hand. "Not now" just hides it for this browser.
 *
 * "Not now" is remembered per order in localStorage (`ppc-updates-hidden-<id>`)
 * so dismissing a card sticks across a refresh. The server always renders the
 * cards visible first — localStorage is only readable after mount — so a
 * dismissed card can flash on first paint before the effect below hides it
 * again.
 *
 * `payment_received` is repeatable and lives outside that dismiss flow
 * entirely: it's a quiet, always-there option at every status — any of the
 * initial deposit, the pre-production deposit and the final payment can be
 * confirmed whenever it lands, early included — not a one-shot reminder to
 * earn a "Not now". `mockup_ready` is
 * the same shape during Design Talk: one card, a V1–V4 picker that defaults
 * to the round after the last one sent, sendable as many times as there are
 * rounds.
 */
export function SendUpdatePanel({
  orderId,
  recipients,
  contactEmail,
  due,
  sent,
  preview,
  finishedPhotos,
  showPhotos,
}: {
  orderId: string;
  /** Every address linked to the order: the contact's first, then the extras. */
  recipients: string[];
  /** The contact's own address (changed on the order form, not here). */
  contactEmail: string;
  due: DueUpdate[];
  sent: CustomerEmailRecord[];
  /** Everything the composer needs except the amount, which is typed here. */
  preview: UpdateMailInput;
  /** Uploaded finished-jersey photos, signed for display. */
  finishedPhotos: ViewableAsset[];
  /** Whether the finished-photos control belongs on this order yet — from `waiting_for_final_approval` onward. */
  showPhotos: boolean;
}) {
  // Who this send goes to: every linked address is ticked until Keenan unticks it.
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const picked = recipients.filter((r) => !off.has(r));
  const to = picked.join(', ');
  const storageKey = `ppc-updates-hidden-${orderId}`;
  const [hidden, setHidden] = useState<Set<UpdateStage>>(new Set());
  const loadedHidden = useRef(false);
  const [open, setOpen] = useState<UpdateStage | null>(null);
  const [amount, setAmount] = useState<Partial<Record<UpdateStage, string>>>({});
  const [howToPay, setHowToPay] = useState(preview.howToPay);
  const [paymentKind, setPaymentKind] = useState<PaymentKind | null>(null);
  const [mockupVersion, setMockupVersion] = useState<MockupVersion | null>(null);
  /** "In production" sent late — starts from the factory date (see productionDaysAgoOf). */
  const [daysAgo, setDaysAgo] = useState(preview.productionDaysAgo);
  const [msg, setMsg] = useState<{ stage: string; text: string; ok: boolean } | null>(null);
  /** Resend of an old `payment_received` row whose `detail` doesn't match any
   *  known label — keyed by that row's position in the sorted sent list, so
   *  Keenan can confirm which payment it actually was before it goes back out. */
  const [resendKind, setResendKind] = useState<Record<number, PaymentKind>>({});
  /** Which stage's Send/Resend is in flight — only that card disables and says "Sending…". */
  const [inFlight, setInFlight] = useState<UpdateStage | null>(null);
  /**
   * "The jerseys are done" for a team that already paid: photos and "they ship
   * next", no payment ask. Ticked for you when a final-payment receipt has
   * already gone out; Keenan can tick it for a payment that arrived another way.
   */
  const [finalPaid, setFinalPaid] = useState(() =>
    sent.some((r) => r.stage === 'payment_received' && r.detail === PAYMENT_KIND_LABEL.final_payment),
  );
  const [, start] = useTransition();
  const router = useRouter();

  /** "Already sent": record it server-side so `dueUpdates` stops offering it, then refresh. */
  function alreadySent(stage: UpdateStage) {
    setMsg(null);
    setInFlight(stage);
    start(async () => {
      try {
        const r = await markUpdateSentAction(orderId, stage);
        if (!r.ok) setMsg({ stage, text: r.error ?? 'Could not record that', ok: false });
        else router.refresh();
      } finally {
        setInFlight(null);
      }
    });
  }

  // payment_received is handled in its own block below, never in the
  // dismissable due/chip list — see the doc comment above.
  const generalDue = due.filter((d) => d.stage !== 'payment_received' && d.stage !== 'mockup_ready');
  const paymentReceived = due.find((d) => d.stage === 'payment_received') ?? null;
  const mockupReady = due.find((d) => d.stage === 'mockup_ready') ?? null;
  const effectiveMockupVersion: MockupVersion = mockupVersion ?? mockupReady?.mockupVersion ?? 'V1';
  const effectivePaymentKind: PaymentKind = paymentKind ?? paymentReceived?.paymentKind ?? 'final_payment';

  // Read the dismissed set once on mount. Anything no longer due (already
  // sent, or the order has moved on) is dropped rather than carried forward.
  useEffect(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        const stored = JSON.parse(raw) as string[];
        const dueStages = new Set(due.filter((d) => d.stage !== 'payment_received').map((d) => d.stage));
        // eslint-disable-next-line react-hooks/set-state-in-effect -- loading the dismissed set from localStorage after hydration is the hydration-safe pattern (see use-caller-name.ts)
        setHidden(new Set(stored.filter((s): s is UpdateStage => dueStages.has(s as UpdateStage))));
      }
    } catch {
      // localStorage unavailable (private browsing, etc.) — keep cards visible.
    } finally {
      loadedHidden.current = true;
    }
    // Only ever read once, on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A stage that falls out of `due` (sent, or the order moved past it) is
  // dropped from the hidden set so it can't outlive the card it belonged to.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- pruning the stored set to match a prop that changes after a send/revalidate, not derivable during render
    setHidden((h) => {
      const dueStages = new Set(due.filter((d) => d.stage !== 'payment_received').map((d) => d.stage));
      const next = new Set([...h].filter((s) => dueStages.has(s)));
      return next.size === h.size ? h : next;
    });
  }, [due]);

  // Persist whenever the set changes, after the initial load has happened.
  useEffect(() => {
    if (!loadedHidden.current) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify([...hidden]));
    } catch {
      // ignore — nothing to persist to
    }
  }, [hidden, storageKey]);

  function send(stage: UpdateStage, opts: { force?: boolean; paymentKind?: PaymentKind; alreadyPaid?: boolean; mockupVersion?: MockupVersion } = {}) {
    const productionDaysAgo = stage === 'in_production' ? daysAgo : undefined;
    setMsg(null);
    setInFlight(stage);
    start(async () => {
      try {
        const r = await sendUpdateAction(orderId, stage, {
          amount: amount[stage] ?? '',
          howToPay,
          force: opts.force,
          paymentKind: opts.paymentKind,
          alreadyPaid: opts.alreadyPaid,
          mockupVersion: opts.mockupVersion,
          productionDaysAgo,
          to: picked,
        });
        setMsg({ stage, text: r.ok ? (r.note ? `Sent. ${r.note}` : 'Sent.') : r.error ?? 'Could not send', ok: r.ok });
      } finally {
        setInFlight(null);
      }
    });
  }

  const visible = generalDue.filter((d) => !hidden.has(d.stage));
  const chips = generalDue.filter((d) => hidden.has(d.stage));
  // The final-payment card carries its own embedded uploader only while it's
  // actually on screen — dismissed to a chip via "Not now", it collapses and
  // takes the uploader with it. Base this on what's VISIBLE, not on whether
  // the stage is still due, or the standalone card would stay hidden behind a
  // dismissed chip with nowhere else to upload photos.
  const showStandalonePhotos = showPhotos && !visible.some((d) => d.stage === 'final_payment_requested');

  return (
    <div className="space-y-3">
      <Recipients orderId={orderId} recipients={recipients} contactEmail={contactEmail} off={off} setOff={setOff} />
      {visible.map((d) => {
        // The server-side preview always has an empty `photos` — see the doc
        // comment on `mailInputFor` — so the "attached" line never shows here
        // unless this card supplies the same photos the real send will build.
        const isDone = d.stage === 'final_payment_requested';
        const paidAlready = isDone && finalPaid;
        const m = composeUpdateMail(d.stage, {
          ...preview,
          amount: formatAmount(amount[d.stage] ?? ''),
          howToPay,
          productionDaysAgo: daysAgo,
          ...(isDone
            ? {
                photos: finishedPhotos.slice(0, 8).map((a, n) => ({ cid: `photo-${n + 1}`, name: a.displayName || a.fileName })),
                finalPaid,
              }
            : {}),
        });
        const sending = inFlight === d.stage;
        const askAmount = d.needsAmount && !paidAlready;
        const canSend = !d.blocked && picked.length > 0 && (!askAmount || (amount[d.stage] ?? '').trim().length > 0);
        return (
          <div key={d.stage} className="rounded-xl border border-ppc-gold/50 bg-ppc-gold/5 p-4">
            <p className="text-xs font-bold uppercase tracking-wide text-ppc-gold">Email the customer?</p>
            <p className="mt-1 text-base font-bold">{UPDATE_STAGE_LABEL[d.stage]}</p>
            <p className="text-sm text-muted">To {to || 'nobody yet'} · Subject: {m.subject}</p>
            {d.stage === 'review_request' && (
              <p className="mt-2 text-xs text-muted">
                The thank-you already asks for a review. This is the follow-up nudge, best a week or
                two after delivery, once the jerseys have been worn.
              </p>
            )}
            {d.blocked && <p className="mt-2 text-sm text-amber-300">{d.blocked}</p>}
            {d.stage === 'in_production' && (
              <div className="mt-3">
                <label htmlFor="production-days-ago" className="text-xs font-medium text-muted">
                  Went into production
                </label>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <select
                    id="production-days-ago"
                    value={daysAgo}
                    onChange={(e) => setDaysAgo(Number(e.target.value))}
                    className="!w-auto"
                  >
                    {Array.from({ length: Math.max(31, daysAgo + 1) }, (_, n) => (
                      <option key={n} value={n}>
                        {n === 0 ? 'Today' : n === 1 ? 'Yesterday' : `${n} days ago`}
                      </option>
                    ))}
                  </select>
                  <span className="text-xs text-muted">
                    {daysAgo === 0
                      ? 'The email says it\u2019s in production.'
                      : `The email says it\u2019s already in production \u2014 ${daysAgo === 1 ? 'since yesterday' : `in the works for ${daysAgo} days`}.`}
                  </span>
                </div>
              </div>
            )}
            {isDone && (
              <label className="mt-3 flex items-center gap-2 text-sm">
                <input type="checkbox" checked={finalPaid} onChange={(e) => setFinalPaid(e.target.checked)} />
                They&apos;ve already paid the final payment (send the photos without a payment ask)
              </label>
            )}
            {askAmount && (
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor={`amount-${d.stage}`} className="text-xs font-medium text-muted">Amount</label>
                  <AmountInput id={`amount-${d.stage}`} className="mt-1" value={amount[d.stage] ?? ''} onChange={(v) => setAmount((a) => ({ ...a, [d.stage]: v }))} />
                  <p className="mt-1 text-xs text-muted">Goes into this email only. Not saved anywhere.</p>
                </div>
                <div>
                  <label htmlFor={`howtopay-${d.stage}`} className="text-xs font-medium text-muted">How to pay</label>
                  <textarea id={`howtopay-${d.stage}`} className="mt-1 w-full" rows={3} value={howToPay} onChange={(e) => setHowToPay(e.target.value)} />
                </div>
              </div>
            )}
            {d.stage === 'final_payment_requested' && showPhotos && (
              <div className="mt-3 rounded-lg border border-line bg-surface p-3">
                <FinishedPhotos orderId={orderId} photos={finishedPhotos} />
                <p className="mt-2 text-xs text-muted">
                  {finishedPhotos.length} photo{finishedPhotos.length === 1 ? '' : 's'} will be attached.
                </p>
              </div>
            )}
            <button type="button" className="mt-3 text-xs font-semibold text-ppc-gold hover:underline" onClick={() => setOpen(open === d.stage ? null : d.stage)}>
              {open === d.stage ? 'Hide preview' : 'Preview'}
            </button>
            {open === d.stage && <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap rounded-lg border border-line bg-surface p-3 text-xs">{m.text}</pre>}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button type="button" disabled={!canSend || sending} className="rounded-lg bg-ppc-gold px-3.5 py-2 text-sm font-semibold text-black disabled:opacity-50" onClick={() => send(d.stage, { alreadyPaid: paidAlready })}>
                {sending ? 'Sending…' : 'Send'}
              </button>
              <button
                type="button"
                disabled={sending}
                title="The team already knows — you told them another way. Clears this for good."
                className="rounded-lg border border-line px-3.5 py-2 text-sm font-semibold hover:border-ppc-gold/60 disabled:opacity-50"
                onClick={() => alreadySent(d.stage)}
              >
                Already sent
              </button>
              <button type="button" className="rounded-lg border border-line px-3.5 py-2 text-sm font-semibold text-muted" onClick={() => setHidden((h) => new Set(h).add(d.stage))}>
                Not now
              </button>
              <span aria-live="polite">
                {msg?.stage === d.stage && <span className={`text-xs font-semibold ${msg.ok ? 'text-emerald-300' : 'text-red-300'}`}>{msg.text}</span>}
              </span>
            </div>
          </div>
        );
      })}

      {chips.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {chips.map((d) => (
            <span key={d.stage} className="inline-flex items-center overflow-hidden rounded-full border border-line text-xs font-semibold text-muted">
              <button type="button" className="px-3 py-1 hover:text-ppc-gold" onClick={() => setHidden((h) => { const n = new Set(h); n.delete(d.stage); return n; })}>
                {UPDATE_STAGE_LABEL[d.stage]} email not sent · Send
              </button>
              <button
                type="button"
                title="Clear this for good — the team already knows."
                className="border-l border-line px-2.5 py-1 hover:text-ppc-gold"
                onClick={() => alreadySent(d.stage)}
              >
                Already sent
              </button>
            </span>
          ))}
        </div>
      )}

      {showStandalonePhotos && (
        <div className="rounded-xl border border-line bg-surface-2 p-4">
          <p className="text-base font-bold">Finished jersey photos</p>
          <p className="text-xs text-muted">
            Upload as they come in — they go out with the &quot;Jerseys are done&quot; email.
          </p>
          <div className="mt-3">
            <FinishedPhotos orderId={orderId} photos={finishedPhotos} />
          </div>
        </div>
      )}

      {mockupReady && (() => {
        const d = mockupReady;
        const v = effectiveMockupVersion;
        const m = composeUpdateMail(d.stage, { ...preview, mockupVersion: v });
        const sending = inFlight === d.stage;
        const sentRounds = sent.filter((r) => r.stage === 'mockup_ready').map((r) => r.detail).filter(Boolean);
        return (
          <div className="rounded-xl border border-ppc-gold/50 bg-ppc-gold/5 p-4">
            <p className="text-base font-bold">Mockup ready? Tell the team which round.</p>
            <p className="text-sm text-muted">To {to || 'nobody yet'} · Subject: {m.subject}</p>
            <p className="mt-1 text-xs text-muted">
              Says the pictures follow in a separate email from you, and that you&apos;ll follow up for their thoughts.
              {sentRounds.length > 0 && ` Already sent: ${sentRounds.join(', ')}.`}
            </p>
            {d.blocked && <p className="mt-2 text-sm text-amber-300">{d.blocked}</p>}
            <div className="mt-3">
              <span className="text-xs font-medium text-muted">Which round</span>
              <div className="mt-1 flex flex-wrap gap-1.5">
                {MOCKUP_VERSIONS.map((ver) => (
                  <button
                    key={ver}
                    type="button"
                    aria-pressed={v === ver}
                    onClick={() => setMockupVersion(ver)}
                    className={`rounded-lg border px-3.5 py-1.5 text-sm font-bold ${
                      v === ver
                        ? 'border-ppc-gold bg-ppc-gold text-black'
                        : sentRounds.includes(ver)
                          ? 'border-line bg-surface text-muted line-through'
                          : 'border-line bg-surface hover:border-ppc-gold/60'
                    }`}
                  >
                    {ver}
                  </button>
                ))}
              </div>
            </div>
            <button type="button" className="mt-3 text-xs font-semibold text-ppc-gold hover:underline" onClick={() => setOpen(open === d.stage ? null : d.stage)}>
              {open === d.stage ? 'Hide preview' : 'Preview'}
            </button>
            {open === d.stage && <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap rounded-lg border border-line bg-surface p-3 text-xs">{m.text}</pre>}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!!d.blocked || sending}
                className="rounded-lg bg-ppc-gold px-3.5 py-2 text-sm font-semibold text-black disabled:opacity-50"
                onClick={() => send('mockup_ready', { mockupVersion: v })}
              >
                {sending ? 'Sending…' : `Send ${v}`}
              </button>
              <span aria-live="polite">
                {msg?.stage === d.stage && <span className={`text-xs font-semibold ${msg.ok ? 'text-emerald-300' : 'text-red-300'}`}>{msg.text}</span>}
              </span>
            </div>
          </div>
        );
      })()}

      {paymentReceived && (() => {
        const d = paymentReceived;
        const kind = effectivePaymentKind;
        const m = composeUpdateMail(d.stage, { ...preview, paymentKind: kind });
        const sending = inFlight === d.stage;
        const canSend = !d.blocked;
        // Which payments have had a receipt already, so a second one is a choice, not an accident.
        const confirmed = PAYMENT_KINDS.filter((k) =>
          sent.some((r) => r.stage === 'payment_received' && r.detail === PAYMENT_KIND_LABEL[k]),
        );
        return (
          <div className="rounded-xl border border-line bg-surface-2 p-4">
            <p className="text-base font-bold">Payment received? Tell the customer.</p>
            <p className="text-sm text-muted">To {to || 'nobody yet'} · Subject: {m.subject}</p>
            <p className="mt-1 text-xs text-muted">
              Any of the three, at any stage. Paid early is fine: the email says what it covers.
              {confirmed.length > 0 && ` Already confirmed: ${confirmed.map((k) => PAYMENT_KIND_LABEL[k]).join(', ')}.`}
            </p>
            {d.blocked && <p className="mt-2 text-sm text-amber-300">{d.blocked}</p>}
            <div className="mt-3">
              <span className="text-xs font-medium text-muted">Which payment</span>
              <div role="radiogroup" aria-label="Which payment" className="mt-1 flex flex-wrap gap-1.5">
                {PAYMENT_KINDS.map((k) => (
                  <button
                    key={k}
                    type="button"
                    role="radio"
                    aria-checked={kind === k}
                    onClick={() => setPaymentKind(k)}
                    className={`rounded-lg border px-3.5 py-1.5 text-sm font-bold ${
                      kind === k ? 'border-ppc-gold bg-ppc-gold text-black' : 'border-line bg-surface hover:border-ppc-gold/60'
                    }`}
                  >
                    {PAYMENT_KIND_BUTTON[k]}
                    {confirmed.includes(k) && kind !== k ? ' ✓' : ''}
                  </button>
                ))}
              </div>
            </div>
            <button type="button" className="mt-3 text-xs font-semibold text-ppc-gold hover:underline" onClick={() => setOpen(open === d.stage ? null : d.stage)}>
              {open === d.stage ? 'Hide preview' : 'Preview'}
            </button>
            {open === d.stage && <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap rounded-lg border border-line bg-surface p-3 text-xs">{m.text}</pre>}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!canSend || sending}
                className="rounded-lg border border-ppc-gold/60 px-3.5 py-2 text-sm font-semibold text-ppc-gold disabled:opacity-50"
                onClick={() => send('payment_received', { paymentKind: kind })}
              >
                {sending ? 'Sending…' : `Send: ${PAYMENT_KIND_LABEL[kind]} received`}
              </button>
              <span aria-live="polite">
                {msg?.stage === d.stage && <span className={`text-xs font-semibold ${msg.ok ? 'text-emerald-300' : 'text-red-300'}`}>{msg.text}</span>}
              </span>
            </div>
          </div>
        );
      })()}

      {sent.length > 0 && (
        <div>
          <p className="text-xs font-medium text-muted">Sent to the customer</p>
          <ul className="mt-1 space-y-1 text-sm">
            {[...sent].sort((a, b) => b.sentAt.localeCompare(a.sentAt)).map((r, n) => {
              // A "Jerseys are done" that went out without a payment ask resends the same way.
              const rowPaid = r.stage === 'final_payment_requested' && r.detail === ALREADY_PAID_DETAIL;
              const isMoney = MONEY_STAGES.has(r.stage) && !rowPaid;
              const isPaymentReceived = r.stage === 'payment_received';
              // This row's own kind, read back from what it actually recorded —
              // never the panel's current selection, or resending an early
              // "initial deposit" receipt after the order has moved on would
              // relabel it "final payment". Only when the record predates this
              // (or otherwise doesn't match a known label) do we fall back to
              // the current selection, and only then do we surface a select so
              // Keenan can confirm or correct it before it goes back out.
              const matchedKind = isPaymentReceived ? paymentKindFromDetail(r.detail) : null;
              const needsKindConfirm = isPaymentReceived && !matchedKind;
              const rowPaymentKind = matchedKind ?? resendKind[n] ?? effectivePaymentKind;
              // A mockup row resends the round it recorded, never the picker's current choice.
              const rowMockup = r.stage === 'mockup_ready' && (MOCKUP_VERSIONS as readonly string[]).includes(r.detail ?? '')
                ? (r.detail as MockupVersion)
                : undefined;
              const sending = inFlight === r.stage;
              const resendDisabled = sending || (isMoney && (amount[r.stage] ?? '').trim().length === 0);
              return (
                <li key={`${r.stage}-${r.sentAt}-${n}`} className="flex flex-wrap items-center gap-x-3">
                  <span className="font-semibold">
                    {UPDATE_STAGE_LABEL[r.stage]}
                    {r.detail ? ` · ${r.detail}` : ''}
                  </span>
                  <span className="text-muted">
                    {formatTimestamp(r.sentAt)} · {r.messageId === MANUAL_MESSAGE_ID ? 'marked sent by hand' : r.to}
                  </span>
                  {isMoney && (
                    <span className="flex items-center gap-1">
                      <label htmlFor={`resend-amount-${r.stage}-${n}`} className="text-xs font-medium text-muted">Amount</label>
                      <AmountInput id={`resend-amount-${r.stage}-${n}`} className="w-28" value={amount[r.stage] ?? ''} onChange={(v) => setAmount((a) => ({ ...a, [r.stage]: v }))} />
                    </span>
                  )}
                  {needsKindConfirm && (
                    <span className="flex items-center gap-1">
                      <label htmlFor={`resend-kind-${r.stage}-${n}`} className="text-xs font-medium text-muted">Which payment</label>
                      <select
                        id={`resend-kind-${r.stage}-${n}`}
                        className="text-xs"
                        value={rowPaymentKind}
                        onChange={(e) => setResendKind((k) => ({ ...k, [n]: e.target.value as PaymentKind }))}
                      >
                        {PAYMENT_KINDS.map((k) => (
                          <option key={k} value={k}>{capitalize(PAYMENT_KIND_LABEL[k])}</option>
                        ))}
                      </select>
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={resendDisabled}
                    className="text-xs font-semibold text-ppc-gold hover:underline disabled:opacity-50"
                    onClick={() => send(r.stage, { force: true, paymentKind: isPaymentReceived ? rowPaymentKind : undefined, alreadyPaid: rowPaid, mockupVersion: rowMockup })}
                  >
                    {sending ? 'Sending…' : r.messageId === MANUAL_MESSAGE_ID ? 'Send it properly' : 'Resend'}
                  </button>
                  <span aria-live="polite">
                    {msg?.stage === r.stage && <span className={`text-xs ${msg.ok ? 'text-emerald-300' : 'text-red-300'}`}>{msg.text}</span>}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {visible.length === 0 && chips.length === 0 && !paymentReceived && !mockupReady && !showStandalonePhotos && sent.length === 0 && (
        <p className="text-sm text-muted">Nothing to send at this stage.</p>
      )}
    </div>
  );
}

/**
 * The amount box for the request emails. The $ is printed in the box, so only
 * the number is typed; a $ typed anyway is dropped so it can't show twice.
 * Padding is inline because the global input rule would beat a utility class.
 */
function AmountInput({ id, value, onChange, className = '' }: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  className?: string;
}) {
  return (
    <div className={`relative ${className}`}>
      <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm font-semibold text-muted">$</span>
      <input
        id={id}
        inputMode="decimal"
        placeholder="250"
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/^\s*\$\s*/, ''))}
        style={{ paddingLeft: '1.6rem' }}
      />
    </div>
  );
}

/**
 * Who gets the email. Every address linked to the order with a tick box —
 * untick one to leave it off this send — and a box to link another address
 * (a second manager, the treasurer). The ticks are for this visit; the linked
 * addresses are saved on the order.
 */
function Recipients({
  orderId, recipients, contactEmail, off, setOff,
}: {
  orderId: string;
  recipients: string[];
  contactEmail: string;
  off: ReadonlySet<string>;
  setOff: (next: ReadonlySet<string>) => void;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [adding, setAdding] = useState('');
  const [error, setError] = useState<string | null>(null);
  const main = contactEmail.trim().toLowerCase();
  const extras = recipients.filter((r) => r.toLowerCase() !== main);

  const save = (list: string[], after?: () => void) =>
    start(async () => {
      setError(null);
      const r = await setOrderExtraEmails(orderId, list);
      if (!r.ok) return setError(r.error ?? 'Could not save that address.');
      after?.();
      router.refresh();
    });

  return (
    <div className="rounded-xl border border-line bg-surface-2/60 p-3">
      <p className="text-xs font-bold uppercase tracking-wide text-muted">Send to</p>
      {recipients.length === 0 ? (
        <p className="mt-1 text-sm text-amber-200">No email address on this order yet. Add the contact&apos;s on the order form, or link one here.</p>
      ) : (
        <ul className="mt-1.5 space-y-1">
          {recipients.map((r) => {
            const isMain = r.toLowerCase() === main;
            return (
              <li key={r} className="flex flex-wrap items-center gap-2 text-sm">
                <label className="flex min-w-0 items-center gap-2">
                  <input
                    type="checkbox" checked={!off.has(r)}
                    onChange={(e) => { const next = new Set(off); if (e.target.checked) next.delete(r); else next.add(r); setOff(next); }}
                  />
                  <span className="break-all font-semibold">{r}</span>
                </label>
                {isMain ? (
                  <span className="text-xs text-muted">contact on the order</span>
                ) : (
                  <button type="button" disabled={pending} onClick={() => save(extras.filter((x) => x !== r))} className="text-xs font-semibold text-muted hover:text-red-300 disabled:opacity-50">Unlink</button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {recipients.length > 0 && recipients.every((r) => off.has(r)) && <p className="mt-1 text-xs font-semibold text-amber-200">Tick at least one address to send.</p>}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <input
          type="email" value={adding} onChange={(e) => setAdding(e.target.value)} placeholder="Link another email address" aria-label="Link another email address"
          onKeyDown={(e) => { if (e.key === 'Enter' && adding.trim()) save([...extras, adding], () => setAdding('')); }}
          className="min-w-0 flex-1 text-sm"
        />
        <button type="button" disabled={pending || !adding.trim()} onClick={() => save([...extras, adding], () => setAdding(''))} className="rounded-lg border border-line px-3 py-1.5 text-xs font-semibold hover:border-ppc-gold/60 hover:text-ppc-gold disabled:opacity-50">
          {pending ? 'Saving…' : 'Link it'}
        </button>
      </div>
      {error && <p className="mt-1 text-xs font-semibold text-red-300">{error}</p>}
      <p className="mt-1.5 text-xs text-muted">Ticked addresses get the emails you send from here. The automatic ones (the sign-off receipt, the finished photos) go to every linked address.</p>
    </div>
  );
}
