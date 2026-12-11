'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { answerFinalPhotos } from '@/app/share/[token]/actions';
import { FLAG_NOTE_MAX } from '@/lib/final-photos';

/**
 * The customer's two buttons under their finished photos: approve them, or
 * say something looks wrong (with a note). Answering once settles it — the
 * page then shows what they answered.
 */
export function FinalPhotosAnswer({ token, submissionId }: { token: string; submissionId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [flagging, setFlagging] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);

  const send = (answer: 'approve' | 'flag') =>
    start(async () => {
      setError(null);
      const r = await answerFinalPhotos(token, submissionId, answer, note);
      if (!r.ok) return setError(r.error ?? 'That did not go through. Try again.');
      router.refresh();
    });

  return (
    <div className="mt-4">
      {!flagging ? (
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={pending} onClick={() => send('approve')} className="rounded-lg bg-ppc-gold px-5 py-3 text-base font-bold text-black hover:bg-ppc-gold-dim disabled:opacity-50">
            {pending ? 'Sending…' : 'They look great — approve'}
          </button>
          <button type="button" disabled={pending} onClick={() => setFlagging(true)} className="rounded-lg border border-line px-5 py-3 text-base font-semibold hover:border-red-400/60 hover:text-red-200 disabled:opacity-50">
            Something looks wrong
          </button>
        </div>
      ) : (
        <div className="rounded-lg border border-line p-3">
          <label htmlFor="final-flag-note" className="text-sm font-semibold">What looks wrong?</label>
          <textarea id="final-flag-note" rows={3} maxLength={FLAG_NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} className="mt-1 w-full !text-base" placeholder="e.g. The number on the away jersey should be white, not grey." />
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" disabled={pending || !note.trim()} onClick={() => send('flag')} className="rounded-lg bg-red-500/80 px-4 py-2 text-sm font-bold text-white hover:bg-red-500 disabled:opacity-50">
              {pending ? 'Sending…' : 'Send to Powerplay'}
            </button>
            <button type="button" disabled={pending} onClick={() => setFlagging(false)} className="rounded-lg border border-line px-4 py-2 text-sm font-semibold text-muted">Back</button>
          </div>
        </div>
      )}
      {error && <p className="mt-2 text-sm font-semibold text-red-300">{error}</p>}
    </div>
  );
}
