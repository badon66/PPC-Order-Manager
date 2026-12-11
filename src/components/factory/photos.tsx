'use client';

import { useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { attachFactoryPhoto, removeFactoryPhoto, setFactoryPhotoSkipped, setFactoryTracking, submitFactoryPhotos } from '@/app/factory/actions';
import type { PhotoAnswer } from '@/lib/final-photos';

/**
 * Finished photos on a job page: one box for each garment on the order, then
 * Submit photos — which finishes the job and emails the customer the photos
 * to approve. Nothing is sent until Submit is pressed (and confirmed: these go
 * straight to the customer).
 */

export interface PhotoSlotView {
  key: string;
  label: string;
  has: boolean;
  skipped: boolean;
  /** A link that loads now, when there's a photo. */
  url: string;
}

/** Sign → PUT → preview, against the factory's own upload route. The local (no-bucket) path posts the file itself. */
async function uploadPhoto(orderId: string, file: File): Promise<{ fileUrl: string; fileName: string }> {
  const endpoint = `/api/factory/jobs/${orderId}/upload`;
  const signed = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: file.name, size: file.size, type: file.type }) });
  if (signed.status === 409) {
    const body = new FormData();
    body.append('file', file);
    const res = await fetch(endpoint, { method: 'POST', body });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error ?? 'Upload failed.');
    return json;
  }
  const info = await signed.json();
  if (!signed.ok) throw new Error(info.error ?? 'Upload failed.');
  const put = await fetch(info.uploadUrl, { method: 'PUT', headers: { 'content-type': file.type || 'application/octet-stream' }, body: file });
  if (!put.ok) throw new Error(`Upload failed (${put.status}). Check your connection and try again.`);
  return { fileUrl: info.fileUrl, fileName: info.fileName };
}

/** Runs it; the error's message if it threw, null if it didn't. (Outside the component: see CLAUDE.md, React Compiler.) */
async function attempt(run: () => Promise<{ ok: boolean; error?: string }>): Promise<string | null> {
  try {
    const r = await run();
    return r.ok ? null : r.error ?? 'That did not go through.';
  } catch (e) {
    return (e as Error).message;
  }
}

function Slot({ orderId, slot, open, onError }: { orderId: string; slot: PhotoSlotView; open: boolean; onError: (m: string | null) => void }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  async function run(fn: () => Promise<{ ok: boolean; error?: string }>) {
    setBusy(true);
    onError(null);
    const err = await attempt(fn);
    if (err) onError(`${slot.label}: ${err}`);
    router.refresh();
    setBusy(false);
  }
  const pick = (file: File | undefined) => {
    if (!file) return;
    run(async () => attachFactoryPhoto(orderId, slot.key, await uploadPhoto(orderId, file)));
  };

  return (
    <li className={`rounded-lg border p-2 ${slot.has ? 'border-emerald-500/50' : slot.skipped ? 'border-line opacity-70' : 'border-ppc-gold/60 bg-ppc-gold/[0.04]'}`}>
      <p className="flex items-center justify-between gap-2 text-xs font-bold">
        <span>{slot.label}</span>
        <span className={slot.has ? 'text-emerald-300' : slot.skipped ? 'text-muted' : 'text-ppc-gold'}>{slot.has ? '✓' : slot.skipped ? 'not needed' : 'needed'}</span>
      </p>
      {slot.has && slot.url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={slot.url} alt={slot.label} className="mt-1.5 block h-auto max-h-56 w-full rounded object-contain" />
      ) : (
        !slot.skipped && open && (
          <button type="button" disabled={busy} onClick={() => input.current?.click()} className="mt-1.5 flex h-24 w-full items-center justify-center rounded border border-dashed border-ppc-gold/60 text-sm font-semibold text-ppc-gold hover:bg-ppc-gold/10 disabled:opacity-50">
            {busy ? 'Uploading…' : '＋ Add photo'}
          </button>
        )
      )}
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
      {open && (
        <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-xs font-semibold">
          {slot.has && <button type="button" disabled={busy} onClick={() => input.current?.click()} className="text-ppc-gold hover:underline disabled:opacity-50">{busy ? 'Uploading…' : 'Replace'}</button>}
          {slot.has && <button type="button" disabled={busy} onClick={() => run(() => removeFactoryPhoto(orderId, slot.key))} className="text-muted hover:text-red-300 disabled:opacity-50">Remove</button>}
          {!slot.has && (
            <button type="button" disabled={busy} onClick={() => run(() => setFactoryPhotoSkipped(orderId, slot.key, !slot.skipped))} className="text-muted hover:text-ppc-gold disabled:opacity-50">
              {slot.skipped ? 'Needed after all' : 'Not needed'}
            </button>
          )}
        </div>
      )}
    </li>
  );
}

export function FactoryPhotos({
  orderId, slots, open, ready, missing, submitted, answer, note, canShip,
}: {
  orderId: string;
  slots: PhotoSlotView[];
  open: boolean;
  ready: boolean;
  missing: number;
  submitted: boolean;
  answer: PhotoAnswer;
  /** What the customer wrote when they flagged a problem. */
  note: string;
  canShip: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  function submit() {
    setError(null);
    start(async () => {
      const r = await submitFactoryPhotos(orderId);
      setConfirming(false);
      if (!r.ok) return setError(r.error);
      setDone(`Photos submitted. ${r.note}`);
      router.refresh();
    });
  }

  const status =
    answer === 'approved' ? { text: 'The customer approved the photos. You can ship.', tone: 'border-emerald-500/60 bg-emerald-500/10 text-emerald-200' }
    : answer === 'flagged' ? { text: 'The customer flagged a problem. Wait for Powerplay. You can replace photos and send them again.', tone: 'border-red-500/60 bg-red-500/10 text-red-200' }
    : submitted ? { text: canShip ? 'Powerplay released this job: you can ship.' : 'Sent to the customer. Waiting for them to approve.', tone: 'border-amber-400/60 bg-amber-400/10 text-amber-100' }
    : null;

  return (
    <section id="finished-photos" className={`scroll-mt-24 rounded-xl border bg-surface p-3 ${open && !submitted ? 'border-line' : 'border-line'}`}>
      <h2 className="text-sm font-bold uppercase tracking-wide text-ppc-gold">Finished photos</h2>
      {status && <p className={`mt-2 rounded-lg border px-3 py-2 text-sm font-semibold ${status.tone}`}>{status.text}</p>}
      {answer === 'flagged' && note && <p className="mt-2 rounded-lg border border-line px-3 py-2 text-sm"><span className="text-xs font-bold uppercase text-muted">The customer wrote: </span>“{note}”</p>}
      {!submitted && (
        <p className="mt-1 text-xs text-muted">
          When the job is done, add a photo for each item, then press Submit photos. That finishes the job and emails the customer to approve.
        </p>
      )}

      {slots.length === 0 ? (
        <p className="mt-2 text-sm text-muted">This order has no quantities yet, so there are no photos to add.</p>
      ) : (
        <ul className="mt-2 grid grid-cols-2 gap-2">
          {slots.map((s) => <Slot key={s.key} orderId={orderId} slot={s} open={open} onError={setError} />)}
        </ul>
      )}

      {open && slots.length > 0 && (
        <div className="mt-3">
          {confirming ? (
            <div className="rounded-lg border-2 border-ppc-gold bg-ppc-gold/10 p-3">
              <p className="text-sm font-bold">These go straight to the customer.</p>
              <p className="mt-1 text-xs">Make sure every photo is well lit, in focus and shows the whole item. The customer is emailed as soon as you send.</p>
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" disabled={pending} onClick={submit} className="rounded-lg bg-ppc-gold px-3.5 py-1.5 text-sm font-bold text-black hover:bg-ppc-gold-dim disabled:opacity-50">
                  {pending ? 'Sending…' : 'Yes, send to the customer'}
                </button>
                <button type="button" disabled={pending} onClick={() => setConfirming(false)} className="rounded-lg border border-line px-3.5 py-1.5 text-sm font-semibold text-muted">Check them again</button>
              </div>
            </div>
          ) : (
            <>
              <button type="button" disabled={!ready} onClick={() => { setConfirming(true); setError(null); setDone(null); }} className="w-full rounded-lg bg-ppc-gold px-4 py-2.5 text-sm font-bold text-black hover:bg-ppc-gold-dim disabled:opacity-40">
                {submitted ? 'Send the photos again' : 'Submit photos'}
              </button>
              {!ready && <p className="mt-1 text-xs text-muted">{missing > 0 ? `${missing} still to add (or mark “not needed”).` : 'Add at least one photo.'}</p>}
            </>
          )}
        </div>
      )}
      {error && <p className="mt-2 text-sm font-semibold text-red-300">{error}</p>}
      {done && !error && <p className="mt-2 text-sm font-semibold text-emerald-300">{done}</p>}
    </section>
  );
}

/** "Add the tracking number" — shown on the job page while a job is Shipped with the number still to come. */
export function TrackingBanner({ orderId }: { orderId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  return (
    <section id="tracking" className="scroll-mt-24 rounded-xl border-2 border-ppc-gold bg-ppc-gold/10 p-3">
      <h2 className="text-sm font-bold uppercase tracking-wide text-ppc-gold">Add the tracking number</h2>
      <p className="mt-1 text-xs">This job is marked Shipped with the tracking number to follow. Powerplay and the customer are waiting for it.</p>
      <div className="mt-2 flex gap-2">
        <input value={value} onChange={(e) => setValue(e.target.value)} maxLength={60} placeholder="e.g. 1Z999AA10123456784" aria-label="Tracking number" className="min-w-0 flex-1" />
        <button
          type="button" disabled={pending || !value.trim()}
          onClick={() => start(async () => { setError(null); const r = await setFactoryTracking(orderId, value); if (!r.ok) setError(r.error); else router.refresh(); })}
          className="rounded-lg bg-ppc-gold px-3.5 py-1.5 text-sm font-bold text-black hover:bg-ppc-gold-dim disabled:opacity-50"
        >
          {pending ? 'Saving…' : 'Save'}
        </button>
      </div>
      {error && <p className="mt-1 text-sm font-semibold text-red-300">{error}</p>}
    </section>
  );
}
