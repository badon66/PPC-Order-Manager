'use client';

import { useEffect, type ReactNode } from 'react';

/**
 * A small pop-up that asks before something is put aside. The choices are
 * the caller's buttons; Esc or a click outside is "never mind".
 */
export function ConfirmDialog({ title, children, actions, onClose }: { title: string; children?: ReactNode; actions: ReactNode; onClose: () => void }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center bg-black/70 p-3 sm:items-center" onClick={(e) => { e.stopPropagation(); onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()} className="w-full max-w-md rounded-xl border border-ppc-gold/60 bg-surface p-4 shadow-2xl">
        <p className="text-base font-bold">{title}</p>
        {children && <div className="mt-1.5 text-sm text-muted">{children}</div>}
        <div className="mt-4 flex flex-col gap-2">{actions}</div>
        <button type="button" onClick={onClose} className="mt-3 w-full text-center text-xs font-semibold text-muted hover:text-ppc-gold">
          Cancel — leave it where it is
        </button>
      </div>
    </div>
  );
}
