import type {
  Captaincy, ClientLinkSections, ExtraJersey, RosterAnswer, SubmittedContact, SubmittedInspiration, SubmittedLogo,
  SubmittedCaptainPatches, SubmittedPlayer, SubmittedRosterFile,
} from '@/lib/types';
import { cleanCaptainAnswer } from '@/lib/captain-patches';

/** A file in our own storage: `artwork/<uuid>.ext` in the bucket, `/uploads/<uuid>.ext` locally. */
export const STORED_FILE = /^(artwork\/|\/uploads\/)[A-Za-z0-9._-]+$/;

/**
 * What the customer's form posts, and what the server keeps of it.
 *
 * Pure: the action in `src/app/roster/[token]/actions.ts` looks the link up
 * and hands it here, so the rules can be tested without a store.
 */

export interface SubmitPayload {
  extras?: Array<{
    number?: string;
    size?: string;
    sockSize?: string;
    sockOnly?: boolean;
    notes?: string;
  }>;
  players: SubmittedPlayer[];
  /** Their answer to "Is your roster ready?" — only sent when the roster section is shown. */
  rosterAnswer?: RosterAnswer | null;
  rosterFiles?: SubmittedRosterFile[];
  /** The file the rows were converted from, when the form turned their upload into rows. */
  convertedFrom?: SubmittedRosterFile | null;
  logos: SubmittedLogo[];
  inspiration: SubmittedInspiration[];
  /** "Your colours", typed on the design page. */
  colours?: string;
  /** Captain patches: attached or loose, how many — only sent when the order has them and the roster section is shown. */
  captainPatches?: unknown;
  contact?: SubmittedContact;
  confirmed: boolean;
  /**
   * The sections the form on the customer's screen showed. Read by the
   * submit action (submittableSections in logic.ts) to refuse a form opened
   * before production, not by cleanSubmission.
   */
  sectionsShown?: ClientLinkSections;
}

/** The parts of the link the rules depend on. */
export interface SubmitLink {
  sections: ClientLinkSections;
  includesSocks: boolean;
  includesPantShells: boolean;
  extraJerseys: number;
  /** The order has captain patches, so the answer is wanted. */
  captainPatches?: boolean;
}

export interface CleanSubmission {
  sections: ClientLinkSections;
  players: SubmittedPlayer[];
  rosterAnswer?: RosterAnswer;
  rosterFiles: SubmittedRosterFile[];
  /** Only alongside typed rows: the file they were converted from, which the team then checked. */
  convertedFrom?: SubmittedRosterFile | null;
  extras: ExtraJersey[];
  logos: SubmittedLogo[];
  inspiration: SubmittedInspiration[];
  /** "Your colours", typed on the design page. */
  colours: string;
  captainPatches?: SubmittedCaptainPatches;
  contact?: SubmittedContact;
  confirmed: true;
}

const clean = (s: unknown) => (typeof s === 'string' ? s.trim() : '');

const ANSWERS: readonly RosterAnswer[] = ['typed', 'file', 'later'];

/**
 * Keep what was asked for, drop the rest.
 *
 * The form only shows the ticked sections, but a stale tab from before Keenan
 * changed the config could still post them; this is where the rule holds.
 *
 * The roster answer decides which roster shape survives: typed rows for
 * "typed", the uploaded list for "file", neither for "not yet". A submission
 * from before the question existed has no answer and keeps its rows, as it
 * always did.
 */
export function cleanSubmission(
  link: SubmitLink,
  payload: SubmitPayload,
): { ok: true; value: CleanSubmission } | { ok: false; error: string } {
  if (!payload.confirmed) return { ok: false, error: 'Please confirm the details are correct.' };

  const sec = link.sections;

  const rosterAnswer: RosterAnswer | undefined =
    sec.roster && ANSWERS.includes(payload.rosterAnswer as RosterAnswer)
      ? (payload.rosterAnswer as RosterAnswer)
      : undefined;

  const keepRows = sec.roster && rosterAnswer !== 'file' && rosterAnswer !== 'later';

  // A socks-only row only exists on an order with socks; the form hides the
  // option otherwise, so a flag arriving here is stale.
  const sockOnlyRow = (flag: unknown) => link.includesSocks && Boolean(flag);

  const players: SubmittedPlayer[] = keepRows
    ? (payload.players ?? [])
        .map((p) => ({
          playerNameAsPrinted: clean(p.playerNameAsPrinted),
          number: clean(p.number),
          isGoalie: Boolean(p.isGoalie),
          // Only the two letters, and never on a row with no jersey. Anything
          // else arriving here didn't come from the form.
          captaincy: (sockOnlyRow(p.sockOnly) ? '' : p.captaincy === 'C' || p.captaincy === 'A' ? p.captaincy : '') as Captaincy,
          sockOnly: sockOnlyRow(p.sockOnly),
          jerseySize: clean(p.jerseySize),
          // Blanked rather than trusted when the order has no shells — the
          // form doesn't show the field, so anything arriving here is stale.
          sockSize: link.includesSocks ? clean(p.sockSize) : '',
          pantShellSize: link.includesPantShells ? clean(p.pantShellSize) : '',
          notes: clean(p.notes),
        }))
        // A row with nothing typed in it is noise, not a player.
        .filter((p) => p.playerNameAsPrinted || p.number || p.sockOnly)
    : [];

  // Where the rows came from, when the form converted the team's file into
  // them. Kept only with rows, and only a file in our own storage.
  /*
   * Every file a team sends must be one of ours: a key in our own storage,
   * nothing else (2026-11-12). A link typed into the payload — someone else's
   * site — would otherwise become an asset that shows straight on Keenan's
   * and the factory's sheets.
   */
  const ours = (u: unknown): u is string => typeof u === 'string' && STORED_FILE.test(u);
  const from = payload.convertedFrom;
  const convertedFrom: SubmittedRosterFile | null =
    players.length && from && ours(from.fileUrl)
      ? { fileUrl: from.fileUrl, fileName: clean(from.fileName).slice(0, 200), notes: '' }
      : null;

  const rosterFiles: SubmittedRosterFile[] =
    sec.roster && rosterAnswer === 'file'
      ? (payload.rosterFiles ?? [])
          .filter((f) => f && ours(f.fileUrl))
          .map((f) => ({ fileUrl: f.fileUrl, fileName: clean(f.fileName).slice(0, 200), notes: clean(f.notes) }))
      : [];

  const logos: SubmittedLogo[] = sec.logos
    ? (payload.logos ?? [])
        .filter((l) => l && ours(l.fileUrl))
        .map((l) => ({
          fileUrl: l.fileUrl,
          fileName: clean(l.fileName).slice(0, 200),
          logoName: clean(l.logoName),
          placementNotes: clean(l.placementNotes),
          description: clean(l.description),
        }))
    : [];

  const inspiration: SubmittedInspiration[] = sec.inspiration
    ? (payload.inspiration ?? [])
        .filter((i) => i && ours(i.fileUrl))
        .map((i) => ({ fileUrl: i.fileUrl, fileName: clean(i.fileName).slice(0, 200), notes: clean(i.notes) }))
    : [];

  const contact: SubmittedContact | undefined =
    sec.personalDetails && payload.contact
      ? {
          firstName: clean(payload.contact.firstName),
          lastName: clean(payload.contact.lastName),
          email: clean(payload.contact.email),
          phone: clean(payload.contact.phone),
          street: clean(payload.contact.street),
          secondary: clean(payload.contact.secondary),
          city: clean(payload.contact.city),
          province: clean(payload.contact.province),
          postal: clean(payload.contact.postal),
        }
      : undefined;

  // Asked with the roster, and only on an order that has patches.
  const captainPatches = sec.roster && link.captainPatches ? cleanCaptainAnswer(payload.captainPatches) : undefined;

  const contactHasAnything = Boolean(contact && Object.values(contact).some(Boolean));

  // Only kept when there's a logos or inspiration section to hang it off of —
  // a details-only submission has nowhere for "your colours" to go.
  const colours = sec.logos || sec.inspiration ? clean(payload.colours).slice(0, 500) : '';

  // "Not ready yet" on its own is worth sending: it tells Keenan where the
  // team is at, and the history line says so. So is a colours note on its
  // own — a team with no logo yet ("no logo yet is fine, tell us the idea")
  // is exactly who this field is for.
  if (
    !players.length && !rosterFiles.length && !logos.length && !inspiration.length &&
    !contactHasAnything && !colours && !captainPatches && rosterAnswer !== 'later'
  ) {
    return { ok: false, error: 'Add at least one thing before submitting.' };
  }

  return {
    ok: true,
    value: {
      sections: sec,
      players,
      rosterAnswer,
      rosterFiles,
      ...(convertedFrom ? { convertedFrom } : {}),
      // Trimmed to what the order actually has spares for, so a stale tab can't
      // submit numbers for jerseys that no longer exist.
      extras: keepRows
        ? (payload.extras ?? []).slice(0, link.extraJerseys).map((x) => ({
            number: clean(x.number ?? ''),
            // A socks-only spare has no jersey, so it can't carry a jersey size.
            size: sockOnlyRow(x.sockOnly) ? '' : clean(x.size ?? ''),
            sockSize: link.includesSocks ? clean(x.sockSize ?? '') : '',
            sockOnly: sockOnlyRow(x.sockOnly),
            notes: clean(x.notes ?? ''),
          }))
        : [],
      logos,
      inspiration,
      colours,
      ...(captainPatches ? { captainPatches } : {}),
      contact: contactHasAnything ? contact : undefined,
      confirmed: true,
    },
  };
}
