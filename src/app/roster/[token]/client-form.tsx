'use client';

import { useMemo, useRef, useState } from 'react';
import {
  ARTWORK_ACCEPT, CONTACT_EMAIL, PANT_SHELL_SIZES, PLAYER_JERSEY_SIZES, SIZING_CHART_URL,
  SOCK_SIZES, VECTOR_FORMATS, jerseySizesFor,
} from '@/lib/constants';
import type {
  ClientLinkSections, ExtraJersey, RosterAnswer, SubmittedContact, SubmittedInspiration, SubmittedLogo,
  SubmittedPlayer, SubmittedRosterFile,
} from '@/lib/types';
// Type-only, so nothing of the server-side storage module reaches the browser bundle.
import type { UploadPurpose } from '@/lib/storage';
import { CAPTAIN_NOTE_MAX, CAPTAIN_PLACEMENT_META, MAX_CAPTAIN_PATCHES } from '@/lib/captain-patches';
import type { CaptainPlacement, SubmittedCaptainPatches } from '@/lib/types';
import { CaptaincyPicker } from '@/components/captaincy';
import { FilePreview } from '@/components/file-preview';
import { submitClientForm } from './actions';
import { ROUTE_COPY } from '@/lib/route-copy';
import type { RouteVariant } from '@/lib/types';
import type { StagePage } from '@/lib/data/stage-pages';
import { readableCopy, requestRead } from '@/lib/roster-import/client';
import { noAnswers, teamFill, type RowFlag, type TeamAnswers, type TeamFill } from '@/lib/roster-import/team';
import { FIELD_LABELS, type ImportAnalysis, type ImportField } from '@/lib/roster-import/types';
import type { ImportContext } from '@/lib/roster-import/build';
import { sizeLabel } from '@/lib/constants';

/**
 * The customer's form. Written for a team manager on their phone at 10pm the
 * night before the deadline — big targets, plain wording, one thing at a time.
 *
 * Only the sections Keenan ticked render. Sizes are the same controlled lists
 * as the admin side, because this form is where most of the "Goalie XL in the
 * size column" mess in the old app came from.
 */

export interface PreviousSubmission {
  revision: number;
  players: SubmittedPlayer[];
  rosterAnswer?: RosterAnswer;
  rosterFiles: SubmittedRosterFile[];
  /** The file their rows were converted from last time, if they were. */
  convertedFrom?: SubmittedRosterFile | null;
  extras?: ExtraJersey[];
  logos: SubmittedLogo[];
  inspiration: SubmittedInspiration[];
  /** "Your colours", typed on the design page. */
  colours?: string;
  captainPatches?: SubmittedCaptainPatches;
  contact?: SubmittedContact;
  submittedAt: string;
}

type Props = {
  token: string;
  teamName: string;
  sections: ClientLinkSections;
  variant: RouteVariant | null;
  existingRosterCount: number;
  includesSocks: boolean;
  includesPantShells: boolean;
  /** The order has captain patches: what's on it now. null = none, so nothing is asked. */
  captainPatches?: { placement: CaptainPlacement | null; c: number; a: number } | null;
  jerseyCount: number;
  extraJerseys: number;
  extraJerseyDetails: ExtraJersey[];
  /** Their last submission, pre-filled so a revisit is an edit. */
  previous: PreviousSubmission | null;
  /**
   * The roster in use, when they have no submission waiting for Keenan: what
   * they send replaces it, so the rows start from it rather than from blank.
   */
  currentRoster?: SubmittedPlayer[];
  /** Signed links for the files in that previous submission, so a revisit
   *  shows thumbnails rather than broken images. */
  previousPreviews: Record<string, string>;
  /** Which stage page rendered this form, if any — passed straight through
   *  to the submit action so it sends only that stage's fixed sections. */
  stage?: StagePage | null;
  /**
   * What the details step starts from: their own unaccepted details, else
   * what's on the order (see load.ts). Absent = blank, as before.
   */
  contactOnFile?: SubmittedContact;
};

const blankPlayer = (): SubmittedPlayer => ({
  playerNameAsPrinted: '', number: '', isGoalie: false, captaincy: '', sockOnly: false,
  jerseySize: '', sockSize: '', pantShellSize: '', notes: '',
});
const blankLogo = (): SubmittedLogo => ({
  fileUrl: '', fileName: '', logoName: '', placementNotes: '', description: '',
});
const blankInspiration = (): SubmittedInspiration => ({ fileUrl: '', fileName: '', notes: '' });
const blankRosterFile = (): SubmittedRosterFile => ({ fileUrl: '', fileName: '', notes: '' });
const blankContact = (): SubmittedContact => ({
  firstName: '', lastName: '', email: '', phone: '',
  street: '', secondary: '', city: '', province: '', postal: '',
});

type Uploaded = { fileUrl: string; fileName: string; previewUrl: string };

/** What a marked field is called in "Check the …". */
const FLAG_LABELS: Record<RowFlag['field'], string> = {
  playerNameAsPrinted: 'name', number: 'number', isGoalie: 'goalie tick', captaincy: 'captain letter',
  jerseySize: 'jersey size', sockSize: 'sock size', pantShellSize: 'pant shell size',
};

/** The column choices, in a team's words rather than ours. */
const TEAM_FIELD_LABELS: Partial<Record<ImportField, string>> = {
  name: 'Name on the back of the jersey',
  fullName: 'Full name (first and last)',
  position: 'Position (F, D, G…)',
  goalie: 'Goalie (yes / no)',
  letter: 'Captain letter (C or A)',
  notes: 'Notes',
  ignore: "Something we don't need",
};

/**
 * Upload straight to storage, not through the app.
 *
 * A customer photographing a crest on a phone produces a file well past
 * Vercel's ~4.5 MB request-body cap, which no setting raises — so posting it
 * through this app failed before our code ran. The server signs a URL for one
 * key, the browser PUTs to it, then asks for a preview link.
 *
 * 409 means local dev with no bucket to sign against; the old POST still works
 * there and has no such limit.
 */
async function upload(token: string, file: File, purpose: UploadPurpose): Promise<Uploaded> {
  const signed = await fetch(`/api/public-upload/${token}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: file.name, size: file.size, type: file.type, purpose }),
  });

  if (signed.status === 409) return uploadThroughServer(token, file, purpose);

  const info = await signed.json();
  if (!signed.ok) throw new Error(info.error ?? 'Upload failed');

  const put = await fetch(info.uploadUrl, {
    method: 'PUT',
    headers: { 'content-type': file.type || 'application/octet-stream' },
    body: file,
  });
  if (!put.ok) throw new Error(`Upload failed (${put.status}). Check your connection and try again.`);

  const preview = await fetch(`/api/public-upload/${token}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ fileUrl: info.fileUrl }),
  });
  const { previewUrl } = preview.ok ? await preview.json() : { previewUrl: '' };

  return { fileUrl: info.fileUrl, fileName: info.fileName, previewUrl };
}

async function uploadThroughServer(token: string, file: File, purpose: UploadPurpose): Promise<Uploaded> {
  const body = new FormData();
  body.append('file', file);
  body.append('purpose', purpose);
  const res = await fetch(`/api/public-upload/${token}`, { method: 'POST', body });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error ?? 'Upload failed');
  return json as Uploaded;
}

/**
 * Options for a size dropdown, keeping a value the list doesn't contain.
 *
 * The size lists changed — the imported orders carry sizes like "YM" and
 * "Goalie XL" from the old free-text column. A <select> whose value isn't
 * among its options renders blank, and the next save writes that blank back:
 * a customer opening their form to fix a phone number would silently wipe
 * every size we already had. So an unrecognised value is offered as its own
 * option, marked, and survives untouched unless they deliberately change it.
 */
function sizeOptions(options: readonly string[], current: string) {
  const unknown = current !== '' && !options.includes(current);
  return (
    <>
      {options.map((s) => (
        <option key={s} value={s}>{sizeLabel(s)}</option>
      ))}
      {unknown && <option value={current}>{sizeLabel(current)} (as previously entered)</option>}
    </>
  );
}

export function ClientForm({
  token, teamName, sections, existingRosterCount, includesSocks, includesPantShells, captainPatches = null,
  jerseyCount, extraJerseys, extraJerseyDetails, previous, previousPreviews, variant, stage, currentRoster = [],
  contactOnFile,
}: Props) {
  /*
   * Spares are their own list, not extra roster rows.
   *
   * Nobody's name goes on a spare, so putting them in the roster would mean
   * fifteen rows with names and three without and no way to tell which is
   * which. They still need a number and a size, and the team is better placed
   * than we are to say what those should be.
   *
   * Seeded from whatever Keenan already filled in, so the customer is
   * correcting rather than starting blank.
   */
  const [extras, setExtras] = useState<ExtraJersey[]>(() => {
    const seed = previous?.extras?.length ? previous.extras : extraJerseyDetails;
    return Array.from({ length: extraJerseys }, (_, i) => {
      const x = seed[i] ?? { number: '', size: '', sockSize: '', sockOnly: false, notes: '' };
      // No socks on the order means no socks-only spare: a flag left over from
      // before socks came off the order would hide the jersey size with no way to undo it.
      return includesSocks ? x : { ...x, sockOnly: false };
    });
  });
  /*
   * Open with one slot per PLAYER on the order.
   *
   * A single blank row and a plus button tells a team nothing about how many
   * names we need; fifteen rows tells them immediately, and the count of
   * empties left is then a visible to-do rather than something they have to
   * remember.
   *
   * Players, not jerseys — home/away means two shirts each, and summing the
   * sets asked a 20-player team for 40 names. Spares aren't counted either;
   * they're numbered in their own section, since nobody's name goes on one.
   *
   * A returning customer keeps exactly what they sent. Padding their nine
   * submitted players back up to fifteen would look like we lost some.
   */
  const [players, setPlayers] = useState<SubmittedPlayer[]>(() => {
    // What they're revising, else the roster we have; same rule as the spares
    // either way: a socks-only row can't exist on an order without socks.
    const seed = previous?.players.length ? previous.players : currentRoster;
    if (seed.length) return includesSocks ? seed : seed.map((p) => ({ ...p, sockOnly: false }));
    if (!sections.roster) return [];
    return Array.from({ length: Math.max(1, jerseyCount) }, blankPlayer);
  });

  /*
   * "Is your roster ready?" — the answer decides which shape of roster the
   * form collects. A team that ordered before (and an order Keenan set up by
   * hand) lands on the rows, since the roster is the point of their visit; a
   * design-first team gets the question first, because most of them don't
   * have the names yet and shouldn't scroll past fifteen empty rows to say so.
   */
  const [rosterAnswer, setRosterAnswer] = useState<RosterAnswer | null>(() => {
    if (previous?.rosterAnswer) return previous.rosterAnswer;
    if (previous?.players.length || currentRoster.length) return 'typed';
    return variant === 'ready' || variant === 'scratch' ? null : 'typed';
  });
  const [rosterFiles, setRosterFiles] = useState<SubmittedRosterFile[]>(previous?.rosterFiles ?? []);

  /*
   * Converting their roster file into these rows (lib/roster-import/team.ts).
   * The file is read on the server; the rows come back here for the team to
   * check, with anything uncertain left blank and marked. Nothing is sent to
   * Powerplay until they submit, same as typed rows.
   */
  const [convertedFrom, setConvertedFrom] = useState<SubmittedRosterFile | null>(previous?.convertedFrom ?? null);
  /** Per player, what to double-check: same order as `players`. */
  const [flags, setFlags] = useState<RowFlag[][]>([]);
  const [conversion, setConversion] = useState<null | {
    file: SubmittedRosterFile; analysis: ImportAnalysis; ctx: ImportContext; answers: TeamAnswers;
  }>(null);
  const [converting, setConverting] = useState<string | null>(null);
  const [convertError, setConvertError] = useState<string | null>(null);
  /** What the rows were before converting, so it can be undone. */
  const [beforeConvert, setBeforeConvert] = useState<{ players: SubmittedPlayer[]; answer: RosterAnswer | null } | null>(null);
  const [convertNote, setConvertNote] = useState<{ fileName: string; leftOut: string[]; otherText: string[] } | null>(null);
  /** A finished conversion waiting for "yes, replace what I typed". */
  const [pendingFill, setPendingFill] = useState<{ file: SubmittedRosterFile; fill: TeamFill } | null>(null);
  /** The files picked on this visit, so converting doesn't download them again. */
  const pickedFiles = useRef(new Map<string, File>());

  const conversionFill = useMemo(
    () => (conversion ? teamFill(conversion.analysis, conversion.ctx, conversion.answers) : null),
    [conversion],
  );

  /** One player's fields changed: and whatever was marked to check on those fields has been seen to. */
  const edit = (i: number, patch: Partial<SubmittedPlayer>) => {
    setPlayers((ps) => ps.map((x, j) => (j === i ? { ...x, ...patch } : x)));
    setFlags((fs) => fs.map((f, j) => (j === i ? f.filter((x) => !(x.field in patch)) : f)));
  };

  /** An amber edge on an input the converted file left uncertain. */
  const flagged = (i: number, field: RowFlag['field']) =>
    (flags[i] ?? []).some((f) => f.field === field) ? 'border-amber-400' : '';

  async function convert(item: SubmittedRosterFile) {
    setConvertError(null);
    setConverting(item.fileUrl);
    try {
      let blob: Blob | null = pickedFiles.current.get(item.fileUrl) ?? null;
      if (!blob && previews[item.fileUrl]) {
        try {
          blob = await (await fetch(previews[item.fileUrl])).blob();
        } catch {
          blob = null;
        }
      }
      if (!blob) {
        setConvertError("We couldn't open that file again. Remove it and upload it once more.");
        return;
      }
      const copy = await readableCopy(blob, item.fileName);
      if (!copy) {
        setConvertError("That file is too big to convert here. Send it as it is and we'll type it up.");
        return;
      }
      const res = await requestRead(`/api/roster-read/${token}`, { copy, fileName: item.fileName, fileUrl: item.fileUrl });
      if (!res.ok || !res.context) {
        setConvertError(res.ok ? "Something went wrong reading that file. Send it as it is and we'll type it up." : res.error);
        return;
      }
      const next = { file: item, analysis: res.analysis, ctx: res.context, answers: noAnswers() };
      const fill = teamFill(next.analysis, next.ctx, next.answers);
      if (fill.questions.length) setConversion(next);
      else offerFill(item, fill);
    } finally {
      setConverting(null);
    }
  }

  function offerFill(file: SubmittedRosterFile, fill: TeamFill) {
    setConversion(null);
    const typed = players.filter((p) => p.playerNameAsPrinted.trim() || p.number.trim()).length;
    if (typed > 0) setPendingFill({ file, fill });
    else applyFill(file, fill);
  }

  function applyFill(file: SubmittedRosterFile, fill: TeamFill) {
    setBeforeConvert({ players, answer: rosterAnswer });
    setPlayers(fill.players.length ? fill.players : [blankPlayer()]);
    setFlags(fill.flags);
    setConvertedFrom(file);
    setConvertNote({ fileName: file.fileName, leftOut: fill.leftOut, otherText: fill.otherText });
    setRosterAnswer('typed');
    setPendingFill(null);
  }

  function undoConvert() {
    setPlayers(beforeConvert?.players ?? players);
    setRosterAnswer(beforeConvert?.answer === 'typed' ? 'typed' : 'file');
    setFlags([]);
    setConvertedFrom(null);
    setConvertNote(null);
    setBeforeConvert(null);
  }

  /** Which row is awaiting a "yes, remove it" — null when nothing is. */
  const [confirmRemove, setConfirmRemove] = useState<number | null>(null);

  const patchExtra = (i: number, patch: Partial<ExtraJersey>) =>
    setExtras((xs) => xs.map((y, j) => (j === i ? { ...y, ...patch } : y)));

  const filled = players.filter(
    (p) => p.playerNameAsPrinted.trim() !== '' || p.number.trim() !== '',
  ).length;
  const [logos, setLogos] = useState<SubmittedLogo[]>(previous?.logos ?? []);
  const [inspiration, setInspiration] = useState<SubmittedInspiration[]>(previous?.inspiration ?? []);
  const [colours, setColours] = useState(previous?.colours ?? '');
  // Captain patches: starts from what they last sent, else what's on the order. Sent only once they pick where the patches go.
  const [captain, setCaptain] = useState<{ placement: CaptainPlacement | null; c: number; a: number; notes: string }>(() =>
    previous?.captainPatches
      ? { ...previous.captainPatches }
      : { placement: captainPatches?.placement ?? null, c: captainPatches?.c ?? 1, a: captainPatches?.a ?? 3, notes: '' },
  );
  const askCaptain = Boolean(captainPatches) && sections.roster;
  const [contact, setContact] = useState<SubmittedContact>(contactOnFile ?? previous?.contact ?? blankContact());
  const [previews, setPreviews] = useState<Record<string, string>>(previousPreviews);
  const addPreview = (fileUrl: string, url: string) =>
    setPreviews((p) => ({ ...p, [fileUrl]: url }));
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const stepNums = (() => {
    let n = 0;
    return {
      logos: sections.logos ? ++n : 0,
      inspiration: sections.inspiration ? ++n : 0,
      roster: sections.roster ? ++n : 0,
      personalDetails: sections.personalDetails ? ++n : 0,
    };
  })();

  async function handleSubmit() {
    setError(null);
    setBusy(true);
    // A server or network failure says so and lets them try again, with
    // everything they typed still on the page — never a stuck "Sending…".
    let res: Awaited<ReturnType<typeof submitClientForm>>;
    try {
      res = await submitClientForm(
      token,
      {
        players: rosterAnswer === 'typed' ? players : [],
        extras, logos, inspiration, colours,
        captainPatches: askCaptain && captain.placement ? captain : undefined,
        rosterAnswer: sections.roster ? rosterAnswer : undefined,
        rosterFiles: rosterAnswer === 'file' ? rosterFiles : [],
        convertedFrom: rosterAnswer === 'typed' ? convertedFrom : null,
        contact: sections.personalDetails ? contact : undefined,
        confirmed,
        // What this form shows, so a page opened before production can't
        // send the roster afterwards and be told it went through.
        sectionsShown: sections,
      },
      stage ?? undefined,
      );
    } catch {
      res = { ok: false, error: "That didn't go through — check your connection and press Send again. Nothing you entered is lost." };
    } finally {
      setBusy(false);
    }
    if (res.ok) setDone(true);
    else setError(res.error);
  }

  if (done) {
    return (
      <div className="rounded-xl border border-emerald-500/50 bg-emerald-500/10 p-6 text-center">
        <div className="text-2xl">✓</div>
        <h2 className="mt-2 text-lg font-bold">Got it — thanks!</h2>
        <p className="mt-1 text-sm text-muted">
          Powerplay Customs has your {previous ? 'update' : 'submission'} for {teamName}. Nothing
          else you need to do — if anything looks off we&apos;ll be in touch.
        </p>
        <p className="mt-3 text-xs text-muted">
          Need to change something later? Open this same link again — it&apos;ll have everything
          you entered, ready to edit.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {sections.logos && (
        <Step n={stepNums.logos} title="Logos" hint={variant ? ROUTE_COPY[variant].logosHint : 'Team logo, sponsor logos, crest files.'}>
          {/*
            * Promoted out of the 12px hint and into the body on purpose. This
            * is the single most common thing that goes wrong on an order, and
            * important information in muted small text does not get read.
            */}
          <div className="mb-4 rounded-lg border border-ppc-gold/40 bg-ppc-gold/5 p-3.5">
            <p className="text-sm font-bold text-ppc-gold">
              Logos need to be vector files ({VECTOR_FORMATS.join(', ')})
            </p>
            <p className="mt-1.5 text-sm text-muted">
              A vector file redraws itself at any size and stays sharp, whether it&apos;s a
              3&quot; shoulder patch or a full chest crest. A JPG or PNG saved off a website,
              or a screenshot, goes fuzzy the moment it&apos;s blown up to jersey size — so
              those unfortunately can&apos;t be used for the print, even a big one.
            </p>
            <p className="mt-2 text-sm text-muted">
              Not sure what you&apos;ve got, or can&apos;t find the original? No stress — upload
              whatever you have and{' '}
              <a href={`mailto:${CONTACT_EMAIL}`} className="font-semibold text-ppc-gold hover:underline">
                get in touch
              </a>{' '}
              and we&apos;ll sort it out with you. We can usually track down or rebuild a logo.
            </p>
            <p className="mt-2 text-xs text-muted">
              AI and EPS files can&apos;t be shown in a browser, so you&apos;ll just see the file
              type after uploading rather than a picture. That&apos;s normal — it uploaded fine.
            </p>
          </div>
          <FileList<SubmittedLogo>
            accept={ARTWORK_ACCEPT}
            previews={previews}
            onPreview={addPreview}
            token={token}
            items={logos}
            blank={blankLogo}
            onChange={setLogos}
            addLabel="+ Add a logo"
            emptyHint="No logos yet."
            render={(item, patch) => (
              <div className="grid gap-2 sm:grid-cols-2">
                <input placeholder="What is this logo? (e.g. Main crest, Sponsor)"
                  value={item.logoName} onChange={(e) => patch({ logoName: e.target.value })} />
                <input placeholder="Where should it go? (e.g. Left shoulder)"
                  value={item.placementNotes} onChange={(e) => patch({ placementNotes: e.target.value })} />
                <input className="sm:col-span-2" placeholder="Anything else about it (optional)"
                  value={item.description} onChange={(e) => patch({ description: e.target.value })} />
              </div>
            )}
          />
        </Step>
      )}

      {sections.inspiration && (
        <Step n={stepNums.inspiration} title="Design Inspiration" hint={variant ? ROUTE_COPY[variant].inspirationHint : 'Pictures of looks you like — other jerseys, colour combos, anything. Tell us what you like about each one.'}>
          <FileList<SubmittedInspiration>
            previews={previews}
            onPreview={addPreview}
            token={token}
            items={inspiration}
            blank={blankInspiration}
            onChange={setInspiration}
            addLabel="+ Add an image"
            emptyHint="No images yet."
            render={(item, patch) => (
              <input placeholder="What do you like about this one?"
                value={item.notes} onChange={(e) => patch({ notes: e.target.value })} />
            )}
          />
        </Step>
      )}

      {(sections.logos || sections.inspiration) && (
        <details className="rounded-xl border border-line bg-surface">
          <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-ppc-gold">Add your colours (optional)</summary>
          <div className="border-t border-line p-4">
            <p className="text-xs text-muted">Team colours, or a look to match. &quot;Navy and gold, like our old set&quot; is plenty.</p>
            <textarea className="mt-2 w-full" rows={2} value={colours} onChange={(e) => setColours(e.target.value)} maxLength={500} />
          </div>
        </details>
      )}

      {sections.roster && (
        <Step
          n={stepNums.roster}
          title="Player Roster"
          hint={
            existingRosterCount > 0
              ? `We have ${existingRosterCount} player${existingRosterCount === 1 ? '' : 's'} on file for this order${currentRoster.length ? ' — they’re below' : ''}. Fix anything that's wrong and add anyone who's missing: the list you send becomes your roster once we've checked it, so send the whole team.`
              : variant
                ? ROUTE_COPY[variant].rosterHint
                : "Names exactly as they should be printed on the jersey. Double-check spelling — it's what goes on the back."
          }
        >
          <RosterQuestion value={rosterAnswer} onChange={setRosterAnswer} />

          {askCaptain && <CaptainQuestion value={captain} onChange={setCaptain} typed={rosterAnswer === 'typed'} />}

          {rosterAnswer === 'typed' && (
          <div className="mt-4">
          {convertedFrom && (
            <div className="mb-4 rounded-lg border border-amber-400/60 bg-amber-500/10 p-3.5">
              {convertNote ? (
                <>
                  <p className="text-sm font-bold text-amber-200">
                    We&apos;ve converted your file into our roster — just double-check it.
                  </p>
                  <p className="mt-1 text-sm text-muted">
                    Go through every name, number and size below before you send it. Anything we couldn&apos;t
                    read for sure from {convertNote.fileName || 'your file'} is left blank and marked in yellow.
                  </p>
                  {convertNote.leftOut.length > 0 && (
                    <p className="mt-2 text-xs text-muted">
                      Not added as players: {convertNote.leftOut.map((t) => `"${t}"`).join(', ')}. Add anyone who
                      should be on the roster.
                    </p>
                  )}
                  {convertNote.otherText.length > 0 && (
                    <p className="mt-1 text-xs text-muted">
                      Your file also says: {convertNote.otherText.map((t) => `"${t}"`).join(' · ')} — nothing was
                      changed because of it, so make sure the rows below match.
                    </p>
                  )}
                  <button type="button" onClick={undoConvert} className="mt-2 text-xs font-semibold text-ppc-gold hover:underline">
                    Undo — send the file as it is instead
                  </button>
                </>
              ) : (
                <p className="text-sm text-muted">
                  These players came from your file {convertedFrom.fileName}. Check them over before you send.
                </p>
              )}
            </div>
          )}
          <p className="mb-3 text-sm">
            <span className="text-muted">Don&apos;t know what size you guys need? </span>
            <a
              href={SIZING_CHART_URL}
              target="_blank"
              rel="noreferrer"
              className="font-semibold text-ppc-gold hover:underline"
            >
              Check out the sizing chart for the in-depth guide →
            </a>
          </p>

          <p className="mb-3 text-sm text-muted">
            Got a captain and alternates? Hit <span className="font-bold text-fg">C</span> or{' '}
            <span className="font-bold text-fg">A</span> beside their name and we&apos;ll know whose
            jersey gets the letter. Tap it again to clear it.
          </p>

          <div className="space-y-3">
            {players.map((p, i) => (
              <div key={i} className={`rounded-lg border bg-surface-2 p-3 ${(flags[i] ?? []).length ? 'border-amber-400/70' : 'border-line'}`}>
                {/* Wraps on a phone: Goalie, Socks only, C/A and Remove don't fit one 390px row. */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold uppercase tracking-wide text-muted">Player {i + 1}</span>
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <Chip active={p.isGoalie} label="Goalie"
                      onClick={() => edit(i, { isGoalie: !p.isGoalie, sockOnly: false })} />
                    {includesSocks && (
                      <Chip active={p.sockOnly} label="Socks only"
                        onClick={() => edit(i, { sockOnly: !p.sockOnly, isGoalie: false, jerseySize: '', captaincy: '' })} />
                    )}
                    {/*
                      * Hidden on a socks-only row: there's no jersey for a
                      * letter to go on, and offering it there just invites a
                      * tap that quietly means nothing.
                      */}
                    {!p.sockOnly && (
                      <CaptaincyPicker
                        value={p.captaincy}
                        onChange={(v) => edit(i, { captaincy: v })}
                      />
                    )}
                    {players.length > 1 && (
                      /*
                       * Two taps to remove, never one.
                       *
                       * These rows are hand-typed on a phone by someone who
                       * may have collected the names off a group chat, and an
                       * accidental tap on the wrong row silently loses a
                       * player's name, number and sizes with no undo.
                       */
                      confirmRemove === i ? (
                        <span className="flex items-center gap-2 text-xs">
                          <span className="text-muted">Remove?</span>
                          <button
                            type="button"
                            className="font-bold text-red-300 hover:underline"
                            onClick={() => {
                              setPlayers(players.filter((_, j) => j !== i));
                              setFlags((fs) => fs.filter((_, j) => j !== i));
                              setConfirmRemove(null);
                            }}
                          >
                            Yes
                          </button>
                          <button
                            type="button"
                            className="font-bold text-muted hover:underline"
                            onClick={() => setConfirmRemove(null)}
                          >
                            No
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="text-xs text-muted hover:text-red-300"
                          onClick={() => setConfirmRemove(i)}
                        >
                          Remove
                        </button>
                      )
                    )}
                  </div>
                </div>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <input className={`col-span-2 ${flagged(i, 'playerNameAsPrinted')}`} placeholder={p.sockOnly ? 'Name (optional for socks only)' : 'Name as printed on jersey'}
                    value={p.playerNameAsPrinted}
                    onChange={(e) => edit(i, { playerNameAsPrinted: e.target.value })} />
                  <input className={flagged(i, 'number')} placeholder="Number" inputMode="numeric" disabled={p.sockOnly}
                    value={p.number}
                    onChange={(e) => edit(i, { number: e.target.value })} />
                  {!p.sockOnly && (
                    <select className={flagged(i, 'jerseySize')} value={p.jerseySize}
                      onChange={(e) => edit(i, { jerseySize: e.target.value })}>
                      <option value="">{p.isGoalie ? 'Goalie jersey size' : 'Jersey size'}</option>
                      {sizeOptions(jerseySizesFor(p.isGoalie), p.jerseySize)}
                    </select>
                  )}
                  {includesSocks && (
                    <select className={flagged(i, 'sockSize')} value={p.sockSize}
                      onChange={(e) => edit(i, { sockSize: e.target.value })}>
                      <option value="">Sock size</option>
                      {sizeOptions(SOCK_SIZES, p.sockSize)}
                    </select>
                  )}
                  {includesPantShells && !p.sockOnly && (
                    <select className={flagged(i, 'pantShellSize')} value={p.pantShellSize}
                      onChange={(e) => edit(i, { pantShellSize: e.target.value })}>
                      <option value="">Pant shell size</option>
                      {sizeOptions(PANT_SHELL_SIZES, p.pantShellSize)}
                    </select>
                  )}
                  <input className="col-span-2" placeholder="Notes (optional)"
                    value={p.notes}
                    onChange={(e) => edit(i, { notes: e.target.value })} />
                </div>
                {(flags[i] ?? []).length > 0 && (
                  <ul className="mt-2 space-y-1 text-xs font-semibold text-amber-300">
                    {flags[i].map((f) => (
                      <li key={f.field}>Check the {FLAG_LABELS[f.field]}: {f.message}</li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
            <button type="button" onClick={() => setPlayers([...players, blankPlayer()])}
              className="w-full rounded-lg border border-dashed border-line py-3 text-sm font-semibold text-muted hover:border-ppc-gold/60 hover:text-ppc-gold">
              + Add another player
            </button>

            {/*
              * Says where they're up to, and never blocks sending.
              *
              * A team missing one player's size on a Sunday night should be
              * able to send us the other fourteen and finish later — the form
              * stays open until the order goes into production. Going over is
              * allowed too and simply flagged: it's a conversation about an
              * extra jersey, not an error, and refusing it would just move
              * that conversation to a text message.
              */}
            {extraJerseys > 0 && (
              <div className="mt-4 rounded-lg border border-ppc-gold/40 bg-ppc-gold/5 p-3">
                <p className="text-xs font-bold uppercase tracking-wide text-ppc-gold">
                  Extra Jersey Numbers
                </p>
                <p className="mt-1 text-xs text-muted">
                  Your order includes {extraJerseys} spare{extraJerseys === 1 ? '' : 's'} with no
                  name on the back. Tell us what number and size each one should be.
                  {includesSocks && (
                    <> Tick &quot;socks only&quot; for any that are a spare pair of socks rather than a jersey.</>
                  )}
                </p>
                <div className="mt-3 space-y-2">
                  {extras.map((x, i) => (
                    <div key={i} className="grid grid-cols-2 gap-2">
                      <input
                        placeholder={`Spare ${i + 1} number`}
                        inputMode="numeric"
                        value={x.number}
                        onChange={(e) => patchExtra(i, { number: e.target.value })}
                      />
                      {x.sockOnly ? (
                        <span className="self-center text-xs text-muted">No jersey</span>
                      ) : (
                        <select
                          value={x.size}
                          onChange={(e) => patchExtra(i, { size: e.target.value })}
                        >
                          <option value="">Jersey size</option>
                          {sizeOptions(PLAYER_JERSEY_SIZES, x.size)}
                        </select>
                      )}
                      {includesSocks && (
                        <select
                          value={x.sockSize}
                          onChange={(e) => patchExtra(i, { sockSize: e.target.value })}
                        >
                          <option value="">Sock size</option>
                          {sizeOptions(SOCK_SIZES, x.sockSize)}
                        </select>
                      )}
                      {includesSocks && (
                        <label className="flex items-center gap-2 self-center text-xs text-muted">
                          <input
                            type="checkbox"
                            checked={x.sockOnly}
                            onChange={(e) =>
                              patchExtra(i, {
                                sockOnly: e.target.checked,
                                size: e.target.checked ? '' : x.size,
                              })
                            }
                          />
                          Socks only
                        </label>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {jerseyCount > 0 && (
              <p className="text-xs text-muted">
                {filled < jerseyCount &&
                  `${filled} of ${jerseyCount} players filled in — send what you have and finish the rest later if you need to.`}
                {filled === jerseyCount && `All ${jerseyCount} players filled in.`}
                {filled > jerseyCount && (
                  <span className="text-amber-400">
                    That&apos;s {filled} players against the {jerseyCount} we have on your order. Send
                    it anyway and we&apos;ll be in touch about the extra
                    {filled - jerseyCount === 1 ? ' one' : ` ${filled - jerseyCount}`}.
                  </span>
                )}
              </p>
            )}
          </div>
          </div>
          )}

          {rosterAnswer === 'file' && (
            <div className="mt-4 space-y-2">
              <FileList<SubmittedRosterFile>
                previews={previews}
                onPreview={addPreview}
                token={token}
                purpose="roster"
                onPicked={(file, fileUrl) => pickedFiles.current.set(fileUrl, file)}
                accept=".csv,.xlsx,.xls,.numbers,.ods,.doc,.docx,.odt,.rtf,.txt,.pdf,image/*"
                items={rosterFiles}
                blank={blankRosterFile}
                onChange={setRosterFiles}
                addLabel="+ Upload the roster"
                emptyHint="No file yet. A spreadsheet, a PDF, a Word file or a photo of the list all work."
                render={(item, patch) => (
                  <input placeholder="Anything we should know about reading it? (optional)"
                    value={item.notes} onChange={(e) => patch({ notes: e.target.value })} />
                )}
              />
              {rosterFiles.length > 0 && !conversion && !pendingFill && (
                <div className="rounded-lg border border-ppc-gold/40 bg-ppc-gold/5 p-3">
                  <p className="text-sm font-semibold">Want it done now?</p>
                  <p className="mt-1 text-xs text-muted">
                    We can turn your file into the roster rows right here, for you to check before you send.
                    A spreadsheet takes a few seconds; a PDF or a photo, about half a minute.
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {rosterFiles.map((f) => (
                      <button key={f.fileUrl} type="button" disabled={converting !== null} onClick={() => convert(f)}
                        className="rounded-lg bg-ppc-gold px-3 py-2 text-sm font-bold text-black hover:bg-ppc-gold-dim disabled:opacity-40">
                        {converting === f.fileUrl ? 'Reading your file…' : `Turn ${f.fileName || 'it'} into the roster`}
                      </button>
                    ))}
                  </div>
                  {convertError && <p className="mt-2 text-xs font-semibold text-red-300">{convertError}</p>}
                </div>
              )}
              {conversion && conversionFill && (
                <ConversionQuestions
                  fill={conversionFill}
                  answers={conversion.answers}
                  onAnswer={(a) => setConversion((c) => (c ? { ...c, answers: { ...c.answers, ...a } } : c))}
                  onFill={() => offerFill(conversion.file, conversionFill)}
                  onCancel={() => setConversion(null)}
                />
              )}
              {pendingFill && (
                <div className="rounded-lg border border-amber-400/60 bg-amber-500/10 p-3 text-sm">
                  <p>
                    Your file has {pendingFill.fill.players.length} player{pendingFill.fill.players.length === 1 ? '' : 's'}.
                    Putting them in replaces the players on this form now.
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button type="button" onClick={() => applyFill(pendingFill.file, pendingFill.fill)}
                      className="rounded-lg bg-ppc-gold px-3 py-2 text-sm font-bold text-black hover:bg-ppc-gold-dim">
                      Replace them
                    </button>
                    <button type="button" onClick={() => setPendingFill(null)}
                      className="rounded-lg border border-line px-3 py-2 text-sm font-semibold text-muted hover:text-fg">
                      Keep what I typed
                    </button>
                  </div>
                </div>
              )}
              <p className="text-xs text-muted">
                Or just send the file — we&apos;ll type it up and send it back for you to check before anything is made.
              </p>
            </div>
          )}

          {rosterAnswer === 'later' && (
            <p className="mt-4 rounded-lg border border-line bg-surface-2 p-3 text-sm text-muted">
              No problem. Send the rest now — this link stays open until your order goes into
              production, so come back with the names whenever you have them.
            </p>
          )}
        </Step>
      )}

      {sections.personalDetails && (
        <Step n={stepNums.personalDetails} title="Your Details" hint="Who we should contact, and where the order ships.">
          <div className="grid gap-2 sm:grid-cols-2">
            <input placeholder="First name" value={contact.firstName} onChange={(e) => setContact({ ...contact, firstName: e.target.value })} />
            <input placeholder="Last name" value={contact.lastName} onChange={(e) => setContact({ ...contact, lastName: e.target.value })} />
            <input placeholder="Email" type="email" value={contact.email} onChange={(e) => setContact({ ...contact, email: e.target.value })} />
            <input placeholder="Phone" type="tel" value={contact.phone} onChange={(e) => setContact({ ...contact, phone: e.target.value })} />
            <input className="sm:col-span-2" placeholder="Street address" value={contact.street} onChange={(e) => setContact({ ...contact, street: e.target.value })} />
            <input className="sm:col-span-2" placeholder="Unit / suite (optional)" value={contact.secondary} onChange={(e) => setContact({ ...contact, secondary: e.target.value })} />
            <input placeholder="City" value={contact.city} onChange={(e) => setContact({ ...contact, city: e.target.value })} />
            <input placeholder="Province / State" value={contact.province} onChange={(e) => setContact({ ...contact, province: e.target.value })} />
            <input placeholder="Postal code" value={contact.postal} onChange={(e) => setContact({ ...contact, postal: e.target.value })} />
          </div>
        </Step>
      )}

      <div className="rounded-xl border border-line bg-surface p-4">
        <label className="flex cursor-pointer items-start gap-3">
          <input type="checkbox" className="mt-0.5 shrink-0" checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)} />
          <span className="min-w-0 flex-1 text-sm leading-relaxed">
            {previous ? "I've checked everything above and it's correct." : "I've checked everything above and it's correct."}
            {sections.roster && rosterAnswer === 'typed' && ' Names, numbers, and sizes are what should go on the jerseys.'}
          </span>
        </label>
        {error && <p className="mt-3 text-sm font-semibold text-red-300">{error}</p>}
        <button type="button" disabled={!confirmed || busy} onClick={handleSubmit}
          className="mt-4 w-full rounded-lg bg-ppc-gold py-3 text-sm font-bold text-black hover:bg-ppc-gold-dim disabled:opacity-40">
          {busy ? 'Sending…' : previous ? 'Send updated details' : 'Submit to Powerplay Customs'}
        </button>
      </div>
    </div>
  );
}

/* ---------- pieces ---------- */

function Step({ n, title, hint, children }: { n: number; title: string; hint: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-line bg-surface">
      <div className="flex items-start gap-3 border-b border-line px-4 py-3">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-ppc-gold text-sm font-black text-black">{n}</span>
        <div>
          <h2 className="text-base font-bold">{title}</h2>
          <p className="text-xs text-muted">{hint}</p>
        </div>
      </div>
      <div className="p-4">{children}</div>
    </section>
  );
}

/**
 * The one question the roster section opens with. Three answers, one tap
 * each, so "we don't have the names yet" is as easy to say as sending them.
 */
/**
 * Captain patches: sewn on or loose, and how many. Who wears them is the
 * Captain / Alternate picker on each player's row — the same marks the
 * factory reads on the roster.
 */
function CaptainQuestion({
  value, onChange, typed,
}: {
  value: { placement: CaptainPlacement | null; c: number; a: number; notes: string };
  onChange: (v: { placement: CaptainPlacement | null; c: number; a: number; notes: string }) => void;
  typed: boolean;
}) {
  const num = (raw: string) => Math.max(0, Math.min(MAX_CAPTAIN_PATCHES, Math.floor(Number(raw)) || 0));
  return (
    <div className="mt-4 rounded-lg border border-line bg-surface-2 p-3.5" data-testid="captain-question">
      <p className="text-sm font-semibold">Captain patches (C and A)</p>
      <p className="text-xs text-muted">Your order includes them. Tell us where they go and how many you need.</p>
      <div className="mt-2 grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Where do the captain patches go?">
        {(Object.keys(CAPTAIN_PLACEMENT_META) as CaptainPlacement[]).map((p) => {
          const on = value.placement === p;
          return (
            <button
              key={p} type="button" role="radio" aria-checked={on} onClick={() => onChange({ ...value, placement: p })}
              className={`rounded-lg border px-3 py-2.5 text-left transition-colors ${on ? 'border-ppc-gold bg-ppc-gold/10' : 'border-line bg-surface hover:border-ppc-gold/50'}`}
            >
              <span className={`block text-sm font-semibold ${on ? 'text-ppc-gold' : ''}`}>{CAPTAIN_PLACEMENT_META[p].label}</span>
              <span className="block text-xs text-muted">{CAPTAIN_PLACEMENT_META[p].blurb}</span>
            </button>
          );
        })}
      </div>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <label className="block">
          <span className="text-xs font-medium text-muted">Captains (C)</span>
          <input type="number" min={0} max={MAX_CAPTAIN_PATCHES} inputMode="numeric" value={value.c} onChange={(e) => onChange({ ...value, c: num(e.target.value) })} className="mt-1 block w-20" />
        </label>
        <label className="block">
          <span className="text-xs font-medium text-muted">Alternates (A)</span>
          <input type="number" min={0} max={MAX_CAPTAIN_PATCHES} inputMode="numeric" value={value.a} onChange={(e) => onChange({ ...value, a: num(e.target.value) })} className="mt-1 block w-20" />
        </label>
        <label className="block min-w-[12rem] flex-1">
          <span className="text-xs font-medium text-muted">Anything else about them (optional)</span>
          <input type="text" maxLength={CAPTAIN_NOTE_MAX} value={value.notes} onChange={(e) => onChange({ ...value, notes: e.target.value })} className="mt-1 block w-full" placeholder="e.g. the C rotates, leave it loose" />
        </label>
      </div>
      <p className="mt-2 text-xs text-muted">Most teams take 1 C and 3 A&apos;s. That&apos;s per set if you have home and away.</p>
      {value.placement === 'attached' && (
        <p className="mt-2 rounded border border-ppc-gold/40 bg-ppc-gold/5 px-2.5 py-1.5 text-xs">
          {typed
            ? 'Pick who wears them on the roster below: choose Captain or Alternate on those players’ rows.'
            : 'Tell us who wears them: type your roster in (choose Captain or Alternate on those players), or put the names in the box above.'}
        </p>
      )}
    </div>
  );
}

function RosterQuestion({ value, onChange }: { value: RosterAnswer | null; onChange: (v: RosterAnswer) => void }) {
  const options: Array<{ v: RosterAnswer; title: string; sub: string }> = [
    { v: 'typed', title: "Yes — I'll type it in", sub: 'Names, numbers and sizes, one player at a time.' },
    { v: 'file', title: 'Yes — I have a file', sub: 'A spreadsheet, a photo of the list, anything.' },
    { v: 'later', title: 'Not yet', sub: 'Send the rest now and come back to this link.' },
  ];
  return (
    <div role="radiogroup" aria-label="Is your roster ready?">
      <p className="text-sm font-semibold">Is your roster ready?</p>
      <div className="mt-2 grid gap-2 sm:grid-cols-3">
        {options.map((o) => {
          const on = value === o.v;
          return (
            <button
              key={o.v}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => onChange(o.v)}
              className={`rounded-lg border px-3 py-2.5 text-left transition-colors ${
                on ? 'border-ppc-gold bg-ppc-gold/10' : 'border-line bg-surface-2 hover:border-ppc-gold/50'
              }`}
            >
              <span className={`block text-sm font-semibold ${on ? 'text-ppc-gold' : ''}`}>{o.title}</span>
              <span className="block text-xs text-muted">{o.sub}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * The few things that have to be known before their file can become rows:
 * which column is which (only when that isn't certain), which part of a full
 * name goes on the back, and whether plain S/M/L sizes are youth or adult.
 * Answering one can raise the next, so the list is worked out fresh each time.
 */
function ConversionQuestions({ fill, answers, onAnswer, onFill, onCancel }: {
  fill: TeamFill;
  answers: TeamAnswers;
  onAnswer: (a: Partial<TeamAnswers>) => void;
  onFill: () => void;
  onCancel: () => void;
}) {
  const btn = 'rounded-md border border-line px-2.5 py-1.5 text-xs font-semibold hover:border-ppc-gold/60';
  return (
    <div className="rounded-lg border border-ppc-gold/40 bg-ppc-gold/5 p-3">
      <p className="text-sm font-semibold">
        {fill.questions.length ? 'We read your file. A quick question first:' : 'All set.'}
      </p>
      <div className="mt-2 space-y-3">
        {fill.questions.map((q) => {
          if (q.kind === 'column') {
            return (
              <label key={`c${q.col}`} className="block text-sm">
                <span>
                  What&apos;s in the column {q.header ? `"${q.header}"` : `number ${q.col + 1}`}
                  {q.sample.length ? ` (${q.sample.slice(0, 3).join(', ')}…)` : ''}?
                </span>
                <select className="mt-1" value="" onChange={(e) => e.target.value && onAnswer({ columns: { ...answers.columns, [q.col]: e.target.value as ImportField } })}>
                  <option value="">Choose…</option>
                  {q.options.map((f) => <option key={f} value={f}>{TEAM_FIELD_LABELS[f] ?? FIELD_LABELS[f]}</option>)}
                </select>
              </label>
            );
          }
          if (q.kind === 'nameFormat') {
            return (
              <div key="nameFormat" className="text-sm">
                <p>Your file has full names{q.sample ? ` ("${q.sample}")` : ''}. What goes on the back of the jersey?</p>
                <div className="mt-1.5 flex flex-wrap gap-2">
                  <button type="button" className={btn} onClick={() => onAnswer({ nameFormat: 'last' })}>Last name — {q.examples.last}</button>
                  <button type="button" className={btn} onClick={() => onAnswer({ nameFormat: 'full' })}>Full name — {q.examples.full}</button>
                  <button type="button" className={btn} onClick={() => onAnswer({ nameFormat: 'first' })}>First name — {q.examples.first}</button>
                </div>
              </div>
            );
          }
          return (
            <div key={`b${q.col}`} className="text-sm">
              <p>
                The sizes in {q.header ? `"${q.header}"` : 'that column'} are plain letters (S, M, L…). Are they youth or
                adult sizes?
              </p>
              <div className="mt-1.5 flex flex-wrap gap-2">
                <button type="button" className={btn} onClick={() => onAnswer({ bare: { ...answers.bare, [q.col]: 'senior' } })}>Adult sizes</button>
                <button type="button" className={btn} onClick={() => onAnswer({ bare: { ...answers.bare, [q.col]: 'youth' } })}>Youth sizes</button>
              </div>
            </div>
          );
        })}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" disabled={fill.questions.length > 0} onClick={onFill}
          className="rounded-lg bg-ppc-gold px-3 py-2 text-sm font-bold text-black hover:bg-ppc-gold-dim disabled:opacity-40">
          Fill in the roster
        </button>
        <button type="button" onClick={onCancel} className="rounded-lg border border-line px-3 py-2 text-sm font-semibold text-muted hover:text-fg">
          Cancel
        </button>
      </div>
    </div>
  );
}

function Chip({ active, label, onClick }: { active: boolean; label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick}
      className={`rounded px-2 py-1 text-[0.7rem] font-bold uppercase tracking-wide ${active ? 'bg-ppc-gold text-black' : 'bg-surface text-muted'}`}>
      {label}
    </button>
  );
}

function FileList<T extends { fileUrl: string; fileName: string }>({
  token, items, blank, onChange, addLabel, emptyHint, render, previews, onPreview,
  accept = ARTWORK_ACCEPT, purpose = 'artwork', onPicked,
}: {
  token: string;
  /** Told about each file picked, with where it was stored. */
  onPicked?: (file: File, fileUrl: string) => void;
  /** What the file picker offers; the server's allow-list is what actually decides. */
  accept?: string;
  /** Artwork by default; 'roster' lets spreadsheets and documents through. */
  purpose?: UploadPurpose;
  items: T[];
  blank: () => T;
  /** A list setter: takes the next list, or an update of the latest one (uploads land while they type). */
  onChange: (next: T[] | ((prev: T[]) => T[])) => void;
  addLabel: string;
  emptyHint: string;
  render: (item: T, patch: (p: Partial<T>) => void) => React.ReactNode;
  /**
   * Stored fileUrl → a link that loads. What gets submitted is the stored
   * value; uploads live in a private bucket, so the thumbnail needs the signed
   * one the upload endpoint hands back.
   */
  previews: Record<string, string>;
  onPreview: (fileUrl: string, url: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function handleFiles(files: FileList) {
    setErr(null); setBusy(true);
    try {
      // Each file is added the moment it lands, onto the LATEST list: a note
      // typed meanwhile survives, and if file 3 fails, files 1 and 2 are kept.
      for (const f of Array.from(files)) {
        const stored = await upload(token, f, purpose);
        onPreview(stored.fileUrl, stored.previewUrl);
        onPicked?.(f, stored.fileUrl);
        const item = { ...blank(), fileUrl: stored.fileUrl, fileName: stored.fileName };
        onChange((prev) => [...prev, item]);
      }
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      {items.length === 0 && <p className="text-sm text-muted">{emptyHint}</p>}
      {items.map((item, i) => (
        <div key={i} className="rounded-lg border border-line bg-surface-2 p-3">
          {/* What they uploaded, whole: a photo of a crest or a list is checked by seeing all of it. */}
          <FilePreview url={previews[item.fileUrl] ?? item.fileUrl} fileName={item.fileName} />
          <div className="mt-2 flex items-center gap-3">
            <span className="min-w-0 flex-1 truncate text-sm font-semibold">{item.fileName}</span>
            <button type="button" className="text-xs text-muted hover:text-red-300"
              onClick={() => onChange(items.filter((_, j) => j !== i))}>Remove</button>
          </div>
          <div className="mt-2">
            {render(item, (p) => onChange(items.map((x, j) => j === i ? { ...x, ...p } : x)))}
          </div>
        </div>
      ))}
      <input ref={inputRef} type="file" multiple hidden accept={accept}
        onChange={(e) => { if (e.target.files?.length) handleFiles(e.target.files); e.target.value = ''; }} />
      <button type="button" disabled={busy} onClick={() => inputRef.current?.click()}
        className="w-full rounded-lg border border-dashed border-line py-3 text-sm font-semibold text-muted hover:border-ppc-gold/60 hover:text-ppc-gold disabled:opacity-40">
        {busy ? 'Uploading…' : addLabel}
      </button>
      {err && <p className="text-xs font-semibold text-red-300">{err}</p>}
    </div>
  );
}

