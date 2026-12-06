'use client';

import { useState, useTransition } from 'react';
import { putRosterInUse, setRosterVersionArchived } from '@/app/orders/actions';
import { formatShort, formatTimestamp, timestampDay } from '@/lib/dates';
import { ConfirmDialog } from '@/components/confirm-dialog';
import type { RosterVersionSummary } from '@/lib/roster-versions';

/**
 * The rosters on an order — Roster 1, Roster 2… — with the one in use marked.
 *
 * Shown once there's more than one, or when the only one came from a file
 * (so the original is a click away). Switching or archiving goes through the
 * server and then reloads whatever is showing the roster: the form holds its
 * rows in local state, so `afterChange` decides how it catches up.
 *
 * A roster is never deleted (Keenan, 2026-12-03): Archive puts it aside with
 * its players kept, under "archived" with the time, and it can be brought
 * back or put in use from there.
 */
export function RosterVersions({
  orderId, versions, fileLinks, beforeChange, afterChange,
}: {
  orderId: string;
  versions: RosterVersionSummary[];
  /** Roster id → a signed link to the file it was read from. */
  fileLinks: Record<string, string>;
  /** Save anything pending on the roster in use before it stops being in use. */
  beforeChange?: () => Promise<void>;
  afterChange: () => void;
}) {
  const [pending, start] = useTransition();
  const [confirmArchive, setConfirmArchive] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (versions.length === 0 || (versions.length === 1 && !fileLinks[versions[0].id])) return null;

  function run(action: () => Promise<{ ok: true } | { ok: false; error: string }>) {
    setError(null);
    start(async () => {
      await beforeChange?.();
      const res = await action();
      if (res.ok) afterChange();
      else setError(res.error);
    });
  }

  const newestFirst = [...versions].sort((a, b) => b.number - a.number);
  const live = newestFirst.filter((v) => !v.archivedAt);
  const archived = newestFirst.filter((v) => v.archivedAt);
  const asking = versions.find((v) => v.id === confirmArchive) ?? null;

  const row = (v: RosterVersionSummary) => (
    <li key={v.id} className={`flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm ${v.archivedAt ? 'opacity-75' : ''}`}>
      <span className="font-bold">{v.label}</span>
      {v.inUse && <span className="rounded bg-ppc-gold px-1.5 py-0.5 text-[0.7rem] font-bold uppercase tracking-wide text-black">In use</span>}
      <span className="text-muted">
        {v.rows} player{v.rows === 1 ? '' : 's'}
        {v.note ? ` · ${v.note}` : ''}
        {v.createdAt ? ` · ${formatShort(timestampDay(v.createdAt))}` : ''}
        {v.archivedAt ? ` · archived ${formatTimestamp(v.archivedAt)}` : ''}
      </span>
      <span className="ml-auto flex flex-wrap items-center gap-3 text-xs font-semibold">
        {fileLinks[v.id] && (
          <a href={fileLinks[v.id]} target="_blank" rel="noreferrer" className="text-ppc-gold hover:underline">Original file</a>
        )}
        <a href={`/api/orders/${orderId}/roster.csv?roster=${encodeURIComponent(v.id)}`} className="text-ppc-gold hover:underline">CSV</a>
        {!v.inUse && (
          <button type="button" disabled={pending} className="text-ppc-gold hover:underline disabled:opacity-40"
            onClick={() => run(() => putRosterInUse(orderId, v.id))}>
            Use this one
          </button>
        )}
        {v.archivedAt ? (
          <button type="button" disabled={pending} className="text-muted hover:text-ppc-gold disabled:opacity-40"
            onClick={() => run(() => setRosterVersionArchived(orderId, v.id, false))}>
            Bring back
          </button>
        ) : !v.inUse ? (
          <button type="button" disabled={pending} className="text-muted hover:text-ppc-gold disabled:opacity-40" onClick={() => setConfirmArchive(v.id)}>Archive</button>
        ) : null}
      </span>
    </li>
  );

  return (
    <div className="rounded-lg border border-line bg-surface-2 p-3">
      <p className="text-xs font-bold uppercase tracking-wide text-ppc-gold">Rosters on this order</p>
      <ul className="mt-2 divide-y divide-line/60">{live.map(row)}</ul>
      {archived.length > 0 && (
        <div className="mt-1">
          <button type="button" onClick={() => setShowArchived((x) => !x)} className="text-xs font-semibold text-muted hover:text-ppc-gold">
            {showArchived ? '▾' : '▸'} {archived.length} archived
          </button>
          {showArchived && <ul className="divide-y divide-line/60">{archived.map(row)}</ul>}
        </div>
      )}
      {pending && <p className="mt-1 text-xs text-muted">Saving…</p>}
      {error && <p className="mt-1 text-xs font-semibold text-red-300">{error}</p>}
      <p className="mt-1 text-xs text-muted">
        Only the roster in use is on the share sheet, the factory sheet, the totals and the CSV. Nothing here is ever deleted: Archive puts a roster aside with its players kept.
      </p>
      {asking && (
        <ConfirmDialog
          title={`Archive ${asking.label}?`}
          onClose={() => setConfirmArchive(null)}
          actions={
            <button
              type="button"
              className="rounded-lg bg-ppc-gold px-4 py-2.5 text-sm font-bold text-black hover:bg-ppc-gold-dim"
              onClick={() => { const id = asking.id; setConfirmArchive(null); run(() => setRosterVersionArchived(orderId, id, true)); }}
            >
              Yes, archive it
            </button>
          }
        >
          <p>{asking.rows} player{asking.rows === 1 ? '' : 's'}{asking.note ? ` · ${asking.note}` : ''}.</p>
          <p className="mt-2">It moves under “archived” with the time. Its players are kept, and you can bring it back or put it in use any time. Nothing is deleted.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
