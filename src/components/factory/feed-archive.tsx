'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { setFeedArchived } from '@/app/factory/actions';

/** Archive / Bring back on one "What's new" line. Archived, never deleted. */
export function FeedArchiveButton({ orderId, changeId, archived = false }: { orderId: string; changeId: string; archived?: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          start(async () => {
            setError(null);
            const r = await setFeedArchived(orderId, changeId, !archived);
            if (!r.ok) return setError(r.error);
            router.refresh();
          })
        }
        className="shrink-0 rounded border border-line px-1.5 py-0.5 text-[0.7rem] font-semibold text-muted hover:border-ppc-gold/60 hover:text-ppc-gold disabled:opacity-40"
      >
        {pending ? '…' : archived ? 'Bring back' : 'Archive'}
      </button>
      {error && <span className="block text-[0.7rem] font-semibold text-red-300">{error}</span>}
    </>
  );
}
