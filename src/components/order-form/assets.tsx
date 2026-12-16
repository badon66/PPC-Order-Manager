'use client';

import { createContext, useContext, useRef, useState } from 'react';
import { ARTWORK_ACCEPT_WITH_FONTS, MAX_FILES_PER_REFERENCE_GROUP } from '@/lib/constants';
import { SlotCounter, useStretchableMax } from './slot-counter';
import { FilePreview } from '@/components/file-preview';
import { RotateButtons } from '@/components/rotate-buttons';
import type { AssetRole, OrderAsset, ViewableAsset } from '@/lib/types';
import type { UploadPurpose } from '@/lib/storage';

/**
 * Artwork slots.
 *
 * The old schema had ~28 individually-numbered file columns (main_crest_file_2,
 * left_shoulder_logo_file_4, ...). Here every file is a row with a role and a
 * slot, so "allow a fifth reference image" is a number change, not a migration.
 */

export interface AssetGroupProps {
  orderId: string;
  role: AssetRole;
  title: string;
  hint?: string;
  max?: number;
  /**
   * A name per slot, used when a group has one file per something — the design
   * reference on a home/away order is two images, and "Home Set" / "Away Set"
   * says which is which without anyone typing it.
   */
  slotLabels?: readonly string[];
  /**
   * Only the files of one group within the role — one custom branding logo
   * among several. New uploads get this groupId. `includeUngrouped` also
   * claims files from before groups existed (the first logo does).
   */
  group?: { id: string; includeUngrouped?: boolean };
  assets: ViewableAsset[];
  notes?: string;
  onNotesChange?: (v: string) => void;
  onAdd: (asset: Omit<OrderAsset, 'id'>) => Promise<void>;
  onRemove: (assetId: string) => Promise<void>;
}

/**
 * `fileUrl` is the key we store; `previewUrl` is a signed link that works right
 * now, for the thumbnail shown the instant the upload lands.
 *
 * TWO PATHS, AND WHY
 *
 * Hosted, the browser uploads straight to Supabase Storage: ask the server to
 * sign a URL, PUT the bytes to it, then ask for a preview link. Three requests
 * where one would do — but Vercel caps a serverless function's request body at
 * about 4.5 MB, and no setting raises it. Sending the file through the app
 * meant anything larger was rejected before our code ran, which is why a big
 * crest failed with no error worth reading.
 *
 * On a laptop with no Supabase credentials there is no bucket to sign against
 * and no function limit to dodge, so it posts to /api/upload as before. The
 * 409 is that case announcing itself rather than an error.
 */
/**
 * How a photo turned in an upload group gets back into the form's own list of
 * assets (the form holds them in state). Provided by the order form; outside
 * it the page is refreshed instead.
 */
export const AssetSwapContext = createContext<((next: ViewableAsset) => void) | null>(null);

/** The lowest slot number not taken. */
export function firstFreeSlot(used: ReadonlySet<number>): number {
  let n = 0;
  while (used.has(n)) n++;
  return n;
}

export async function uploadFile(
  file: File,
  /** 'roster' for a roster file to import: spreadsheets and documents allowed, not just artwork. */
  purpose: UploadPurpose = 'artwork',
): Promise<{ fileUrl: string; fileName: string; previewUrl: string }> {
  const signed = await fetch('/api/upload/sign', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: file.name, size: file.size, type: file.type, purpose }),
  });

  if (signed.status === 409) return uploadThroughServer(file, purpose);

  const info = await signed.json();
  if (!signed.ok) throw new Error(info.error ?? 'Upload failed');

  const put = await fetch(info.uploadUrl, {
    method: 'PUT',
    headers: { 'content-type': file.type || 'application/octet-stream' },
    body: file,
  });
  if (!put.ok) {
    throw new Error(
      `Upload failed (${put.status}). If the file is very large, check your connection and try again.`,
    );
  }

  const preview = await fetch('/api/upload/sign', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ fileUrl: info.fileUrl }),
  });
  const { previewUrl } = preview.ok ? await preview.json() : { previewUrl: '' };

  return { fileUrl: info.fileUrl, fileName: info.fileName, previewUrl };
}

/** Local dev, where the file lands in public/uploads. */
async function uploadThroughServer(
  file: File,
  purpose: UploadPurpose,
): Promise<{ fileUrl: string; fileName: string; previewUrl: string }> {
  const body = new FormData();
  body.append('file', file);
  body.append('purpose', purpose);
  const res = await fetch('/api/upload', { method: 'POST', body });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error ?? 'Upload failed');
  return json;
}

/** Runs it; the error's message if it threw, null if it didn't. */
export async function messageIfThrown(run: () => Promise<void>): Promise<string | null> {
  try {
    await run();
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}

export function AssetGroup({
  orderId,
  role,
  title,
  hint,
  max: baseMax = MAX_FILES_PER_REFERENCE_GROUP,
  slotLabels,
  group,
  assets,
  notes,
  onNotesChange,
  onAdd,
  onRemove,
}: AssetGroupProps) {
  const swap = useContext(AssetSwapContext);
  const mine = assets
    .filter((a) => a.role === role && (!group || a.groupId === group.id || (group.includeUngrouped && !a.groupId)))
    .sort((a, b) => a.slot - b.slot);
  const { max, stretched, stretch } = useStretchableMax(baseMax, mine.length);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  async function handleFiles(files: FileList) {
    setError(null);
    setBusy(true);
    // The loop is in a function of its own so there is no branching inside a
    // try/catch here, which the React Compiler can't optimise around.
    const upload = async () => {
      // The first free slot, not the file count: after removing the Home
      // reference, its replacement is Home again, not a second "Away Set".
      const used = new Set(mine.map((a) => a.slot));
      let added = 0;
      for (const file of Array.from(files)) {
        if (mine.length + added >= max) {
          setError(`${title} holds up to ${max} files.`);
          break;
        }
        const slot = firstFreeSlot(used);
        used.add(slot);
        const stored = await uploadFile(file);
        await onAdd({
          orderId,
          role,
          slot,
          fileUrl: stored.fileUrl,
          fileName: stored.fileName,
          displayName: slotLabels?.[slot] ?? '',
          notes: '',
          ...(group ? { groupId: group.id } : {}),
        });
        added++;
      }
    };
    const failed = await messageIfThrown(upload);
    if (failed !== null) setError(failed);
    setBusy(false);
  }

  return (
    <div className="rounded-lg border border-line bg-surface-2 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="text-sm font-semibold">{title}</span>
          <SlotCounter
            className="ml-2"
            used={mine.length}
            max={max}
            stretched={stretched}
            onStretch={stretch}
          />
          {hint && <p className="text-xs text-muted">{hint}</p>}
        </div>
        <input
          ref={inputRef}
          type="file"
          multiple
          hidden
          accept={ARTWORK_ACCEPT_WITH_FONTS}
          onChange={(e) => {
            if (e.target.files?.length) handleFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <button
          type="button"
          disabled={busy || mine.length >= max}
          onClick={() => inputRef.current?.click()}
          className="rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-semibold hover:border-ppc-gold/60 disabled:opacity-40"
        >
          {busy ? 'Uploading…' : '+ Upload'}
        </button>
      </div>

      {error && <p className="mt-2 text-xs font-semibold text-red-300">{error}</p>}

      {mine.length > 0 && (
        // Two to a row (Keenan, 2026-10-20: one per row made them far too
        // big), each picture still whole — scaled to its half, never cropped.
        <ul className="mt-3 grid items-start gap-2 sm:grid-cols-2">
          {mine.map((a) => (
            <li key={a.id} className="rounded border border-line bg-surface p-2">
              <FilePreview fileName={a.fileName} url={a.viewUrl} />
              <div className="mt-2 flex items-center gap-2">
                <RotateButtons asset={a} onRotated={swap ?? undefined} />
                <a
                  href={a.viewUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="min-w-0 flex-1 truncate text-xs font-semibold text-ppc-gold hover:underline"
                >
                  {a.fileName}
                </a>
                <button
                  type="button"
                  onClick={() => onRemove(a.id)}
                  aria-label="Remove file"
                  className="rounded px-1.5 py-1 text-xs text-muted hover:text-red-300"
                >
                  ✕
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {onNotesChange && (
        <textarea
          className="mt-3 block max-w-3xl"
          rows={2}
          placeholder={`${title} notes...`}
          value={notes ?? ''}
          onChange={(e) => onNotesChange(e.target.value)}
        />
      )}
    </div>
  );
}

