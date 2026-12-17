import type { ChangeLogEntry, Order, OrderAsset } from './types';

/**
 * Finished photos, and the customer's OK on them (Keenan, 2026-12-10).
 *
 * When a job is done the factory doesn't just tap "Completed": it uploads a
 * photo for every garment on the order (each set's jersey front and back, its
 * socks, its pant shells), presses Submit photos, and that is what moves the
 * order to Waiting for Final Approval and emails the customer. The customer
 * opens their sheet and either approves or says something looks wrong. The
 * factory can only mark the job Shipped once the customer has approved — or
 * Keenan has released it himself.
 *
 * Photos are `finished_photo` assets whose `groupId` is the slot they fill.
 * Everything else is APPEND-ONLY HISTORY, worked out here (`finalPhotosOf`):
 *   final_photo_skip        a slot marked "not needed"   field = slot key, toValue '1' | ''
 *   final_photos_submitted  the factory pressed Submit   toValue = how many photos
 *   final_photos_approved   the customer's OK            field = the submission's entry id
 *   final_photos_flagged    "something looks wrong"      field = submission id, fromValue = their note
 *   final_ship_released     Keenan: ship without the OK
 *   final_tracking_later    the factory: tracking number to follow   toValue '1' | ''
 */

export const FINAL_PHOTO_ACTIONS = [
  'final_photo_skip', 'final_photos_submitted', 'final_photos_approved', 'final_photos_flagged', 'final_ship_released', 'final_tracking_later',
] as const;

export interface PhotoSlot {
  /** Stable id: `<set index>:<what>` — also the photo asset's groupId. */
  key: string;
  /** "Home jersey — front". Shown to the factory and, under the picture, to the customer. */
  label: string;
}

const count = (...n: Array<number | undefined>) => n.reduce<number>((t, v) => t + (v || 0), 0);

/** What the slots are worked out from: the sets, and the order's jersey type (a later set may carry its own). */
export type PhotoOrder = Pick<Order, 'sets'> & { jerseyType?: Order['jerseyType'] };

/**
 * The photos an order asks for: for each set, the jersey front and back, the
 * socks, the pant shells — only what that set actually has. A one-set order
 * drops the set's name ("Jersey — front").
 *
 * A REVERSIBLE jersey is two jerseys in one (Keenan, 2026-12-17): it gets
 * four photos — front and back of each side. Side 1 keeps the plain keys, so
 * photos uploaded before this still sit where they were. The type is each
 * set's own (the same rule as `setBuilds`: a later set's type when it has
 * one, else the order's).
 */
export function photoSlotsOf(o: PhotoOrder): PhotoSlot[] {
  const sets = o.sets ?? [];
  const out: PhotoSlot[] = [];
  sets.forEach((s, i) => {
    const name = sets.length > 1 ? `${(s.label || `Set ${i + 1}`).replace(/\s+set$/i, '')} ` : '';
    const cap = (t: string) => (name ? `${name}${t}` : t.charAt(0).toUpperCase() + t.slice(1));
    if (count(s.playerJerseys, s.goalieJerseys, s.extraJerseys) > 0) {
      const type = i > 0 && s.jerseyType ? s.jerseyType : o.jerseyType ?? null;
      if (type === 'reversible_sublimated') {
        out.push({ key: `${i}:jersey_front`, label: `${cap('jersey')}, side 1 — front` });
        out.push({ key: `${i}:jersey_back`, label: `${cap('jersey')}, side 1 — back` });
        out.push({ key: `${i}:jersey2_front`, label: `${cap('jersey')}, side 2 — front` });
        out.push({ key: `${i}:jersey2_back`, label: `${cap('jersey')}, side 2 — back` });
      } else {
        out.push({ key: `${i}:jersey_front`, label: `${cap('jersey')} — front` });
        out.push({ key: `${i}:jersey_back`, label: `${cap('jersey')} — back` });
      }
    }
    if (count(s.sockPairs, s.extraSockPairs) > 0) out.push({ key: `${i}:socks`, label: cap('socks') });
    if (count(s.pantShells, s.extraPantShells) > 0) out.push({ key: `${i}:shells`, label: cap('pant shells') });
  });
  return out;
}

export type PhotoAnswer = 'approved' | 'flagged' | null;

export interface FinalPhotosState {
  /** Slots the factory marked "not needed". */
  skipped: string[];
  /** The latest Submit photos. null = not submitted yet. */
  submission: { id: string; at: string; by: string } | null;
  /** The customer's answer to THAT submission. */
  answer: PhotoAnswer;
  answeredAt: string | null;
  /** What they wrote when they flagged a problem. */
  note: string;
  /** Keenan said ship anyway. */
  released: boolean;
  /** The factory said the tracking number will follow. */
  trackingLater: boolean;
}

export function finalPhotosOf(history: ChangeLogEntry[]): FinalPhotosState {
  const s: FinalPhotosState = { skipped: [], submission: null, answer: null, answeredAt: null, note: '', released: false, trackingLater: false };
  const skipped = new Set<string>();
  for (const h of [...history].sort((a, b) => a.at.localeCompare(b.at))) {
    switch (h.action) {
      case 'final_photo_skip':
        if (h.field) (h.toValue === '1' ? skipped.add(h.field) : skipped.delete(h.field));
        break;
      case 'final_photos_submitted':
        // A new submission is a new question: the earlier answer no longer applies.
        s.submission = { id: h.id, at: h.at, by: h.actorName };
        s.answer = null;
        s.answeredAt = null;
        s.note = '';
        break;
      case 'final_photos_approved':
      case 'final_photos_flagged':
        // Only an answer to the submission that's current, and only the first one.
        if (s.submission && h.field === s.submission.id && s.answer === null) {
          s.answer = h.action === 'final_photos_approved' ? 'approved' : 'flagged';
          s.answeredAt = h.at;
          s.note = h.action === 'final_photos_flagged' ? (h.fromValue ?? '') : '';
        }
        break;
      case 'final_ship_released':
        s.released = h.toValue !== '';
        break;
      case 'final_tracking_later':
        s.trackingLater = h.toValue === '1';
        break;
    }
  }
  s.skipped = [...skipped];
  return s;
}

/** The finished photos by slot. A photo from before slots existed has no groupId and fills none. */
export function photosBySlot<A extends Pick<OrderAsset, 'role' | 'groupId'>>(assets: A[]): Map<string, A> {
  const map = new Map<string, A>();
  for (const a of assets) if (a.role === 'finished_photo' && a.groupId) map.set(a.groupId, a);
  return map;
}

export interface PhotoProgress {
  slots: Array<PhotoSlot & { has: boolean; skipped: boolean }>;
  /** Slots still needing a photo or a "not needed". */
  missing: number;
  photos: number;
  /** Every slot is answered and there's at least one photo: Submit is allowed. */
  ready: boolean;
  /**
   * Can the photos be changed? Yes until submitted; yes again once the
   * customer flags a problem (so they can be retaken and sent again); no
   * while the customer is looking, and no once approved.
   */
  open: boolean;
}

export function photoProgressOf(o: PhotoOrder, assets: Array<Pick<OrderAsset, 'role' | 'groupId'>>, state: FinalPhotosState): PhotoProgress {
  const have = photosBySlot(assets);
  const slots = photoSlotsOf(o).map((s) => ({ ...s, has: have.has(s.key), skipped: !have.has(s.key) && state.skipped.includes(s.key) }));
  const missing = slots.filter((s) => !s.has && !s.skipped).length;
  const photos = slots.filter((s) => s.has).length;
  return { slots, missing, photos, ready: slots.length > 0 && missing === 0 && photos > 0, open: !state.submission || state.answer === 'flagged' };
}

/** May the factory mark the job Shipped? Only with the customer's OK on the photos, or Keenan's release. */
export function canShip(state: FinalPhotosState): boolean {
  return state.released || (Boolean(state.submission) && state.answer === 'approved');
}

/** Why not, in the factory's words. '' when it can ship. */
export function shipBlockedReason(state: FinalPhotosState): string {
  if (canShip(state)) return '';
  if (!state.submission) return 'Upload the finished photos and press Submit photos first. The customer approves them before the job ships.';
  if (state.answer === 'flagged') return 'The customer flagged a problem with the photos. Wait for Powerplay before shipping.';
  return 'The customer has not approved the finished photos yet. You can ship as soon as they do, or when Powerplay releases it.';
}

/** What the customer's sheet shows of this: no factory names, no internal detail. */
export interface FinalPhotosPublic {
  submissionId: string;
  submittedAt: string;
  answer: PhotoAnswer;
  answeredAt: string | null;
  note: string;
  /** Asset ids, in slot order, with the caption for each. */
  photos: Array<{ assetId: string; label: string }>;
}

export function finalPhotosPublicOf(o: PhotoOrder, assets: Array<Pick<OrderAsset, 'id' | 'role' | 'groupId'>>, history: ChangeLogEntry[]): FinalPhotosPublic | null {
  const state = finalPhotosOf(history);
  if (!state.submission) return null;
  const have = photosBySlot(assets);
  const photos = photoSlotsOf(o).flatMap((s) => (have.has(s.key) ? [{ assetId: have.get(s.key)!.id, label: s.label }] : []));
  if (photos.length === 0) return null;
  return { submissionId: state.submission.id, submittedAt: state.submission.at, answer: state.answer, answeredAt: state.answeredAt, note: state.note, photos };
}

export const FLAG_NOTE_MAX = 600;
