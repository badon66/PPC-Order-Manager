'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { setSheetNoteArchived } from '@/app/orders/actions';
import { approveSheetNote, removeApprovedLine, suggestForNote } from '@/app/orders/note-actions';
import { ARCHIVE_REASON_LABEL, NOTE_FROM_LABEL, isOpenNote, type ArchiveReason, type PageNote } from '@/lib/page-notes';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { INSTRUCTION_MAX, sectionForTitle, type ChangeView } from '@/lib/note-proposals';
import { COMMENT_SECTIONS, type CommentSection } from '@/lib/types';
import { formatTimestamp } from '@/lib/dates';

/**
 * Keenan's inbox for the notes pinned on this order's sheets.
 *
 * Three tabs. OPEN: each note with what to do about it — the AI's suggestion
 * (the note rewritten as one clear line for the sheets, the section it goes
 * in, any direct fix like a roster spelling), which Keenan can edit, untick,
 * send back with his own words (Dispute), or APPROVE. Nothing changes until
 * he approves. APPROVED: what was asked, when, when it was approved, and
 * exactly what that wrote and changed. ARCHIVED: put aside without action.
 */

type Tab = 'open' | 'approved' | 'archived';
type Views = Record<string, ChangeView[]>;

const where = (n: PageNote) => [n.where.section, n.where.label].filter((x, i, a) => x && a.indexOf(x) === i).join(' › ') || 'The sheet';

function Head({ n, url }: { n: PageNote; url: string | null }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <p className="text-xs text-muted">
          <span className={`font-bold ${n.from === 'team' ? 'text-sky-300' : 'text-amber-300'}`}>{NOTE_FROM_LABEL[n.from]}</span>
          {' · '}
          {formatTimestamp(n.at)}
        </p>
        <p className="mt-0.5 text-sm font-semibold">{where(n)}</p>
        {n.where.quote && <p className="mt-0.5 text-xs italic text-muted">“{n.where.quote}”</p>}
      </div>
      {url && (
        <a href={url} target="_blank" rel="noreferrer" className="shrink-0 text-xs font-semibold text-ppc-gold hover:underline">
          See it on the sheet
        </a>
      )}
    </div>
  );
}

function OpenCard({ orderId, n, url, views }: { orderId: string; n: PageNote; url: string | null; views: ChangeView[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const p = n.proposal ?? null;
  const [useLine, setUseLine] = useState(p ? Boolean(p.instruction) : true);
  const [section, setSection] = useState<CommentSection>(p?.instruction?.section ?? sectionForTitle(n.where.section));
  const [text, setText] = useState(p?.instruction?.text ?? (p ? '' : n.text));
  const [ticked, setTicked] = useState<boolean[]>(() => views.map((v) => !v.same && !v.missing));
  const [disputing, setDisputing] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  /** The pop-up Archive opens: did he make the change himself, or leave it? */
  const [archiving, setArchiving] = useState(false);
  const archive = (reason: ArchiveReason) => {
    setArchiving(false);
    run('archive', async () => { await setSheetNoteArchived(orderId, n.id, true, reason); return { ok: true }; });
  };

  const run = (label: string, fn: () => Promise<{ ok: boolean; error?: string; message?: string }>) =>
    start(async () => {
      setMsg(null);
      setWorking(label);
      const r = await fn();
      setWorking(null);
      if (!r.ok) setMsg({ text: r.error ?? 'That did not go through.', ok: false });
      else router.refresh();
    });

  const changes = (p?.changes ?? []).filter((_, i) => ticked[i]);
  const nothing = !(useLine && text.trim()) && changes.length === 0;

  return (
    <li className="rounded-lg border border-ppc-gold/50 bg-ppc-gold/[0.05] p-3">
      <Head n={n} url={url} />
      <p className="mt-2 whitespace-pre-wrap text-sm">{n.text}</p>

      <div className="mt-3 rounded-lg border border-line bg-surface p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-bold uppercase tracking-wide text-ppc-gold">{p ? (p.by === 'ai' ? 'AI suggestion' : 'Suggestion') : 'What to do about it'}</p>
          {!p && (
            <button type="button" disabled={pending} onClick={() => run('ai', () => suggestForNote(orderId, n.id))} className="rounded border border-ppc-gold/60 px-2 py-1 text-xs font-semibold text-ppc-gold hover:bg-ppc-gold/10 disabled:opacity-50">
              {working === 'ai' ? 'Reading the note…' : 'Ask the AI'}
            </button>
          )}
        </div>
        {p?.summary && <p className="mt-1 text-sm text-muted">{p.summary}</p>}
        {!p && <p className="mt-1 text-xs text-muted">No AI suggestion yet (it usually arrives within a minute of the note). You can write the line yourself below.</p>}
        {p?.question && (
          <p className="mt-2 rounded border border-amber-400/50 bg-amber-400/10 px-2.5 py-1.5 text-sm text-amber-100">
            <span className="font-bold">The AI is unsure: </span>{p.question} <span className="text-amber-200/80">Answer it with Dispute, or fix the suggestion yourself.</span>
          </p>
        )}

        {views.length > 0 && (
          <div className="mt-3">
            <p className="text-xs font-medium text-muted">Change on the order</p>
            <ul className="mt-1 space-y-1">
              {views.map((v, i) => (
                <li key={i}>
                  <label className={`flex items-start gap-2 rounded border border-line px-2.5 py-1.5 text-sm ${v.same || v.missing ? 'opacity-60' : ''}`}>
                    <input
                      type="checkbox" className="mt-0.5" checked={Boolean(ticked[i])} disabled={v.same || v.missing}
                      onChange={(e) => setTicked((t) => t.map((x, j) => (j === i ? e.target.checked : x)))}
                    />
                    <span className="min-w-0">
                      <span className="font-semibold">{v.label}</span>
                      <span className="block break-words">
                        <span className="text-muted line-through">{v.from}</span> → <span className="font-bold text-ppc-gold">{v.to}</span>
                        {v.same && <span className="ml-2 text-xs text-muted">already done</span>}
                        {v.missing && <span className="ml-2 text-xs text-red-300">no longer on the order</span>}
                      </span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="mt-3">
          <label className="flex items-center gap-2 text-xs font-medium text-muted">
            <input type="checkbox" checked={useLine} onChange={(e) => setUseLine(e.target.checked)} />
            Put this instruction on the customer&apos;s sheet and the factory&apos;s
          </label>
          {useLine && (
            <div className="mt-1.5 space-y-1.5">
              <select value={section} onChange={(e) => setSection(e.target.value as CommentSection)} className="w-full text-sm sm:w-auto" aria-label="Section it goes in">
                {(Object.keys(COMMENT_SECTIONS) as CommentSection[]).map((k) => (
                  <option key={k} value={k}>In: {COMMENT_SECTIONS[k]}</option>
                ))}
              </select>
              <textarea rows={3} maxLength={INSTRUCTION_MAX} value={text} onChange={(e) => setText(e.target.value)} className="w-full" placeholder="The instruction, as the factory should read it." />
            </div>
          )}
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button" disabled={pending || nothing}
            onClick={() => run('approve', () => approveSheetNote(orderId, n.id, { instruction: useLine && text.trim() ? { section, text } : null, changes }))}
            className="rounded-lg bg-ppc-gold px-4 py-2 text-sm font-bold text-black hover:bg-ppc-gold-dim disabled:opacity-50"
          >
            {working === 'approve' ? 'Approving…' : 'Approve'}
          </button>
          <button type="button" disabled={pending} onClick={() => setDisputing((v) => !v)} className="rounded-lg border border-line px-3 py-2 text-sm font-semibold text-muted hover:border-ppc-gold/60 hover:text-ppc-gold disabled:opacity-50">
            Dispute
          </button>
          <button type="button" disabled={pending} onClick={() => setArchiving(true)} className="rounded-lg border border-line px-3 py-2 text-sm font-semibold text-muted hover:border-ppc-gold/60 hover:text-ppc-gold disabled:opacity-50">
            Archive
          </button>
        </div>
        {disputing && (
          <div className="mt-2">
            <label className="text-xs font-medium text-muted" htmlFor={`dispute-${n.id}`}>Tell the AI what&apos;s wrong, or answer its question. It will suggest again.</label>
            <textarea id={`dispute-${n.id}`} rows={2} maxLength={1000} value={feedback} onChange={(e) => setFeedback(e.target.value)} className="mt-1 w-full" placeholder="e.g. That’s the away set only, and the colour is cream, not tan." />
            <button type="button" disabled={pending || !feedback.trim()} onClick={() => run('dispute', () => suggestForNote(orderId, n.id, feedback))} className="mt-1.5 rounded-lg border border-ppc-gold/60 px-3 py-1.5 text-sm font-semibold text-ppc-gold hover:bg-ppc-gold/10 disabled:opacity-50">
              {working === 'dispute' ? 'Thinking again…' : 'Send back to the AI'}
            </button>
          </div>
        )}
        {msg && <p className={`mt-2 text-sm font-semibold ${msg.ok ? 'text-emerald-300' : 'text-red-300'}`}>{msg.text}</p>}
      </div>
      {archiving && (
        <ConfirmDialog
          title="Archive this note — what happened with it?"
          onClose={() => setArchiving(false)}
          actions={
            <>
              <button type="button" onClick={() => archive('done')} className="rounded-lg bg-ppc-gold px-4 py-2.5 text-sm font-bold text-black hover:bg-ppc-gold-dim">
                I made the change
              </button>
              <button type="button" onClick={() => archive('ignored')} className="rounded-lg border border-line px-4 py-2.5 text-sm font-semibold hover:border-ppc-gold/60 hover:text-ppc-gold">
                I ignored it — no change needed
              </button>
            </>
          }
        >
          <p className="line-clamp-3 italic">“{n.text}”</p>
          <p className="mt-2">Nothing is deleted. It moves to Archived with the time and your answer, and nothing is added to the sheets.</p>
        </ConfirmDialog>
      )}
    </li>
  );
}

function ApprovedCard({ orderId, n, url, onSheet }: { orderId: string; n: PageNote; url: string | null; onSheet: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const o = n.outcome;
  return (
    <li className="rounded-lg border border-emerald-500/40 bg-emerald-500/[0.05] p-3">
      <Head n={n} url={url} />
      <p className="mt-2 text-xs font-medium text-muted">What they wrote</p>
      <p className="whitespace-pre-wrap text-sm">{n.text}</p>
      <div className="mt-3 rounded-lg border border-line bg-surface p-3 text-sm">
        <p className="text-xs text-muted">
          Sent <span className="font-semibold text-foreground">{formatTimestamp(n.at)}</span> · Approved{' '}
          <span className="font-semibold text-emerald-300">{n.approvedAt ? formatTimestamp(n.approvedAt) : ''}</span>
        </p>
        {o?.instruction && (
          <div className="mt-2">
            <p className="text-xs font-medium text-muted">
              Added to both sheets, in {COMMENT_SECTIONS[o.instruction.section]}
              {!onSheet && <span className="ml-1 text-amber-200">(since taken off)</span>}
            </p>
            <p className="mt-0.5 whitespace-pre-wrap font-semibold">{o.instruction.text}</p>
          </div>
        )}
        {o && o.applied.length > 0 && (
          <div className="mt-2">
            <p className="text-xs font-medium text-muted">Changed on the order</p>
            <ul className="mt-0.5 space-y-0.5">
              {o.applied.map((a, i) => (
                <li key={i}>
                  <span className="font-semibold">{a.label}:</span> <span className="text-muted line-through">{a.from}</span> → <span className="font-bold text-ppc-gold">{a.to}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {o?.instruction && onSheet && (
          <button type="button" disabled={pending} onClick={() => start(async () => { await removeApprovedLine(orderId, n.id); router.refresh(); })} className="mt-3 rounded border border-line px-2 py-1 text-xs font-semibold text-muted hover:border-red-500/60 hover:text-red-300 disabled:opacity-50">
            Take this line off the sheets
          </button>
        )}
      </div>
    </li>
  );
}

function ArchivedCard({ orderId, n, url }: { orderId: string; n: PageNote; url: string | null }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <li className="rounded-lg border border-line bg-surface-2/40 p-3 opacity-80">
      <Head n={n} url={url} />
      <p className="mt-2 whitespace-pre-wrap text-sm">{n.text}</p>
      <p className="mt-2 text-xs text-muted">
        Archived <span className="font-semibold text-foreground">{n.archivedAt ? formatTimestamp(n.archivedAt) : ''}</span>
        {n.archiveReason && (
          <span className={`ml-2 rounded-full border px-2 py-0.5 font-semibold ${n.archiveReason === 'done' ? 'border-emerald-500/50 text-emerald-300' : 'border-line text-muted'}`}>
            {ARCHIVE_REASON_LABEL[n.archiveReason]}
          </span>
        )}
      </p>
      <button type="button" disabled={pending} onClick={() => start(async () => { await setSheetNoteArchived(orderId, n.id, false); router.refresh(); })} className="mt-2 rounded border border-line px-2 py-1 text-xs font-semibold text-muted hover:border-ppc-gold/60 hover:text-ppc-gold disabled:opacity-50">
        Bring back
      </button>
    </li>
  );
}

export function SheetNotesInbox({
  orderId,
  notes,
  views,
  linesOnSheet,
  shareUrl,
  factoryUrl,
}: {
  orderId: string;
  notes: PageNote[];
  /** Each open note's proposed changes, read against the order as it is now. */
  views: Views;
  /** Note ids whose approved line is still on the sheets. */
  linesOnSheet: string[];
  shareUrl: string | null;
  factoryUrl: string | null;
}) {
  const newest = [...notes].sort((a, b) => b.at.localeCompare(a.at));
  const open = newest.filter(isOpenNote);
  const approved = newest.filter((n) => n.approvedAt).sort((a, b) => (b.approvedAt ?? '').localeCompare(a.approvedAt ?? ''));
  const archived = newest.filter((n) => n.archivedAt && !n.approvedAt);
  const [tab, setTab] = useState<Tab>('open');
  const url = (n: PageNote) => (n.from === 'team' ? shareUrl : factoryUrl);

  if (notes.length === 0) {
    return (
      <p className="text-sm text-muted">
        No notes yet. The team and the factory can press <span className="font-semibold text-ppc-gold">Comment</span> on
        their sheet and pin a note on anything — a photo, a name, a size.
      </p>
    );
  }

  const tabs: Array<[Tab, string, number]> = [['open', 'Open', open.length], ['approved', 'Approved', approved.length], ['archived', 'Archived', archived.length]];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1.5" role="tablist">
        {tabs.map(([key, label, count]) => (
          <button
            key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}
            className={`rounded-lg px-3 py-1.5 text-xs font-bold ${tab === key ? 'bg-ppc-gold text-black' : 'border border-line text-muted hover:text-ppc-gold'}`}
          >
            {label} ({count})
          </button>
        ))}
      </div>
      {tab === 'open' &&
        (open.length === 0 ? (
          <p className="text-sm text-muted">Nothing open — every note has been approved or archived.</p>
        ) : (
          // Keyed by the proposal too, so a revised suggestion starts the card's boxes afresh.
          <ul className="space-y-2">{open.map((n) => <OpenCard key={`${n.id}:${JSON.stringify(n.proposal ?? null).length}:${n.proposal?.summary ?? ''}`} orderId={orderId} n={n} url={url(n)} views={views[n.id] ?? []} />)}</ul>
        ))}
      {tab === 'approved' &&
        (approved.length === 0 ? (
          <p className="text-sm text-muted">Nothing approved yet.</p>
        ) : (
          <ul className="space-y-2">{approved.map((n) => <ApprovedCard key={n.id} orderId={orderId} n={n} url={url(n)} onSheet={linesOnSheet.includes(n.id)} />)}</ul>
        ))}
      {tab === 'archived' &&
        (archived.length === 0 ? (
          <p className="text-sm text-muted">Nothing archived.</p>
        ) : (
          <ul className="space-y-2">{archived.map((n) => <ArchivedCard key={n.id} orderId={orderId} n={n} url={url(n)} />)}</ul>
        ))}
    </div>
  );
}
