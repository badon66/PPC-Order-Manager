'use client';

import { CAPTAIN_PATCH_STYLE_META } from '@/lib/constants';
import { CAPTAIN_PLACEMENT_META, assignWearer, wearerLabel, wearersOf } from '@/lib/captain-patches';
import { formatLong, timestampDay } from '@/lib/dates';
import type { CaptainPatchStyle, CaptainPlacement, Order, OrderAsset, RosterEntry, ViewableAsset } from '@/lib/types';
import { AssetGroup } from './assets';
import { ChoiceGroup, NumberField, TextArea, TextField, Toggle } from './fields';

/**
 * Captain patches on the order form (Keenan, 2026-12-16; rules in
 * lib/captain-patches.ts). On for a new order at 1 C + 3 A's. Asks where they
 * go (sewn on / loose in the box), how many, and — when sewn on — who wears
 * them: a box for the C and one for each A, each a pick from the roster. A
 * pick IS that player's Captain / Alternate mark on the roster, so the roster
 * table, the sheets and the factory all read the same thing. Until there is
 * a roster the names are typed.
 */
export function CaptainPatches({
  draft, set, roster, onRoster, assets, onAdd, onRemove,
}: {
  draft: Order;
  set: <K extends keyof Order>(key: K, value: Order[K]) => void;
  roster: RosterEntry[];
  onRoster: (next: RosterEntry[]) => void;
  assets: ViewableAsset[];
  onAdd: (asset: Omit<OrderAsset, 'id'>) => Promise<void>;
  onRemove: (assetId: string) => Promise<void>;
}) {
  const homeAway = draft.orderMode === 'home_away_set';
  const eligible = roster.filter((r) => !r.sockOnly);
  const worn = wearersOf(roster);
  // One squad wears both sets: the boxes follow the larger of home and away.
  const cSlots = Math.max(draft.captainCQuantity || 0, homeAway ? draft.captainAwayCQuantity || 0 : 0, worn.c.length);
  const aSlots = Math.max(draft.captainAQuantity || 0, homeAway ? draft.captainAwayAQuantity || 0 : 0, worn.a.length);

  const pick = (letter: 'C' | 'A', index: number, rowId: string) => {
    const changes = assignWearer(roster, letter, index, rowId);
    if (changes.size === 0) return;
    onRoster(roster.map((r) => (changes.has(r.id) ? { ...r, captaincy: changes.get(r.id)! } : r)));
  };

  const slot = (letter: 'C' | 'A', index: number, total: number) => {
    const current = (letter === 'C' ? worn.c : worn.a)[index] ?? '';
    const name = letter === 'C' ? 'Captain (C)' : 'Alternate (A)';
    return (
      <label key={`${letter}${index}`} className="block w-56">
        <span className="text-xs font-medium text-muted">{name}{total > 1 ? ` ${index + 1}` : ''}</span>
        <select className="mt-1 block w-full" value={current} onChange={(e) => pick(letter, index, e.target.value)} aria-label={`${name} ${index + 1}`}>
          <option value="">Not picked yet</option>
          {eligible.map((r) => {
            // Someone already wearing a letter in another box isn't offered twice.
            const taken = r.captaincy && r.id !== current;
            return <option key={r.id} value={r.id} disabled={Boolean(taken)}>{wearerLabel(r)}{taken ? ` (${r.captaincy})` : ''}</option>;
          })}
        </select>
      </label>
    );
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <Toggle className="w-full sm:w-80" label="Captain Patches (C's / A's)" checked={draft.hasCaptainPatches} onChange={(v) => set('hasCaptainPatches', v)} />
        {draft.hasCaptainPatches && draft.captainPatchAnsweredAt && (
          <span className="rounded-full border border-emerald-500/50 bg-emerald-500/10 px-2.5 py-1 text-xs font-semibold text-emerald-300">
            The team answered this on their form · {formatLong(timestampDay(draft.captainPatchAnsweredAt))}
          </span>
        )}
      </div>
      {draft.hasCaptainPatches && (
        <div className="space-y-4 rounded-lg border border-line bg-surface-2 p-3">
          <div className="grid gap-4 xl:grid-cols-2">
            <ChoiceGroup<CaptainPlacement>
              label="Where do they go?" value={draft.captainPatchPlacement} columns={2} allowClear
              onChange={(v) => set('captainPatchPlacement', v)}
              choices={(Object.keys(CAPTAIN_PLACEMENT_META) as CaptainPlacement[]).map((v) => ({ value: v, label: CAPTAIN_PLACEMENT_META[v].label, blurb: CAPTAIN_PLACEMENT_META[v].blurb }))}
            />
            <ChoiceGroup<CaptainPatchStyle>
              label="Captain Patch Style" value={draft.captainPatchStyle} columns={2}
              onChange={(v) => set('captainPatchStyle', v)}
              choices={(Object.keys(CAPTAIN_PATCH_STYLE_META) as CaptainPatchStyle[]).map((v) => ({
                value: v, label: CAPTAIN_PATCH_STYLE_META[v].label, blurb: CAPTAIN_PATCH_STYLE_META[v].blurb,
              }))}
            />
          </div>

          {/* Home and away are different designs, so each set has its own count. Standard is 1 C and 3 A's. */}
          <div className="flex flex-wrap items-end gap-x-5 gap-y-3">
            {homeAway ? (
              <>
                <NumberField label="Home C's" value={draft.captainCQuantity} onChange={(v) => set('captainCQuantity', v)} />
                <NumberField label="Home A's" value={draft.captainAQuantity} onChange={(v) => set('captainAQuantity', v)} />
                <NumberField label="Away C's" value={draft.captainAwayCQuantity ?? 0} onChange={(v) => set('captainAwayCQuantity', v)} />
                <NumberField label="Away A's" value={draft.captainAwayAQuantity ?? 0} onChange={(v) => set('captainAwayAQuantity', v)} />
              </>
            ) : (
              <>
                <NumberField label="C's (Captain)" value={draft.captainCQuantity} onChange={(v) => set('captainCQuantity', v)} />
                <NumberField label="A's (Alternate)" value={draft.captainAQuantity} onChange={(v) => set('captainAQuantity', v)} />
              </>
            )}
            <p className="pb-2 text-xs text-muted">Standard is 1 C and 3 A&apos;s{homeAway ? ' per set' : ''}.</p>
          </div>

          {draft.captainPatchPlacement === 'attached' && (
            <div data-testid="captain-wearers">
              <p className="text-xs font-bold uppercase tracking-wide text-ppc-gold">Who wears them</p>
              {eligible.length > 0 ? (
                <>
                  <div className="mt-2 flex flex-wrap gap-3">
                    {Array.from({ length: cSlots }, (_, i) => slot('C', i, cSlots))}
                    {Array.from({ length: aSlots }, (_, i) => slot('A', i, aSlots))}
                  </div>
                  <p className="mt-1.5 text-xs text-muted">Picking a player marks them Captain or Alternate on the roster, which is what the factory reads.</p>
                </>
              ) : (
                <>
                  <div className="mt-2 flex flex-wrap gap-3">
                    <TextField className="w-56" label="Captain (C)" value={draft.captainWearerC ?? ''} onChange={(v) => set('captainWearerC', v)} placeholder="Name or number" />
                    <TextField className="w-full max-w-xl" label="Alternates (A)" value={draft.captainWearerA ?? ''} onChange={(v) => set('captainWearerA', v)} placeholder="Names or numbers, with commas" />
                  </div>
                  <p className="mt-1.5 text-xs text-muted">No roster yet, so type them. Once the roster is in, these become picks from it.</p>
                </>
              )}
            </div>
          )}

          {draft.captainPatchStyle === 'custom_design' && (
            <div className="grid gap-3 sm:grid-cols-2">
              <AssetGroup orderId={draft.id} role="captain_c" title="C Design" max={2} slotLabels={homeAway ? ['Home C', 'Away C'] : undefined} assets={assets} onAdd={onAdd} onRemove={onRemove} />
              <AssetGroup orderId={draft.id} role="captain_a" title="A Design" max={2} slotLabels={homeAway ? ['Home A', 'Away A'] : undefined} assets={assets} onAdd={onAdd} onRemove={onRemove} />
            </div>
          )}
          <TextArea label="Notes" rows={2} value={draft.captainPatchNotes} onChange={(v) => set('captainPatchNotes', v)} />
        </div>
      )}
    </div>
  );
}

const COLLAR_COLOURS = ['White', 'Black', 'Gold', 'Silver', 'Red', 'Navy'];

/**
 * Inside of the collar (Keenan, 2026-12-16). Most are a word in a colour;
 * some are a design, which is uploaded. Shown on both sheets.
 */
export function InnerCollar({
  draft, set, assets, onAdd, onRemove,
}: {
  draft: Order;
  set: <K extends keyof Order>(key: K, value: Order[K]) => void;
  assets: ViewableAsset[];
  onAdd: (asset: Omit<OrderAsset, 'id'>) => Promise<void>;
  onRemove: (assetId: string) => Promise<void>;
}) {
  const mode = draft.innerCollar ?? 'none';
  return (
    <div className="space-y-3" data-testid="inner-collar">
      <ChoiceGroup<Order['innerCollar']>
        className="max-w-3xl"
        label="Inside Collar" value={mode} columns={3}
        onChange={(v) => v && set('innerCollar', v)}
        choices={[
          { value: 'none', label: 'Nothing' },
          { value: 'text', label: 'A word', blurb: 'Text in a colour.' },
          { value: 'design', label: 'A design', blurb: 'Upload it.' },
        ]}
      />
      {mode === 'text' && (
        <div className="rounded-lg border border-line bg-surface-2 p-3">
          <div className="flex flex-wrap items-start gap-3">
            <TextField className="w-full sm:w-80" label="Word(s) inside the collar" value={draft.innerCollarText ?? ''} onChange={(v) => set('innerCollarText', v)} placeholder="e.g. FAMILY FIRST" />
            <div>
              <TextField className="w-44" label="Colour" value={draft.innerCollarColor ?? ''} onChange={(v) => set('innerCollarColor', v)} placeholder="e.g. Gold" />
              <div className="mt-1.5 flex flex-wrap gap-1">
                {COLLAR_COLOURS.map((c) => (
                  <button
                    key={c} type="button" onClick={() => set('innerCollarColor', c)}
                    className={`rounded border px-1.5 py-0.5 text-[0.7rem] font-semibold ${draft.innerCollarColor === c ? 'border-ppc-gold text-ppc-gold' : 'border-line text-muted hover:border-ppc-gold/50'}`}
                  >
                    {c}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
      {mode === 'design' && (
        <AssetGroup orderId={draft.id} role="inner_collar_design" title="Inside Collar Design" max={2} assets={assets} onAdd={onAdd} onRemove={onRemove} />
      )}
      {mode !== 'none' && (
        <TextArea label="Inside collar notes" rows={2} value={draft.innerCollarNotes ?? ''} onChange={(v) => set('innerCollarNotes', v)} placeholder="Font, size, placement — anything the factory should know" />
      )}
    </div>
  );
}
