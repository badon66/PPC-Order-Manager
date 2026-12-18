import Link from 'next/link';
import { notFound } from 'next/navigation';
import { repo } from '@/lib/data';
import { formatLong, formatShort } from '@/lib/dates';
import {
  BRANDING_ADDONS, CAPTAIN_PATCH_STYLE_META, JERSEY_TYPE_LABELS, LACES_LABELS, NAME_STYLE_LABELS,
  PANT_TOGGLES, SHOULDER_CUT_LABELS, STATUS_META,
  addonHint, buildAddonsForJerseyType, matchesTier, tierById,
} from '@/lib/constants';
import { approvalOpen, computeTotals, contactFullName, describeOrderTotals, describeSet, formattedAddress, offersGoaliePantOption } from '@/lib/order-utils';
import { resolveAll } from '@/lib/storage';
import { asDownload, downloadName } from '@/lib/download';
import { baseUrl, isLocalUrl } from '@/lib/base-url';
import { wearersLine } from '@/lib/captain-patches';
import { ArtworkGallery } from '@/components/artwork-gallery';
import { Button, Card, Field, Section, Stat, StatusBadge, Warning, WebsiteBadge, YesNo } from '@/components/ui';
import { EnquiryCard } from '@/components/enquiry-card';
import { CopyButton, OperationalControls } from '@/components/order-controls';
import { FactoryLink } from '@/components/factory-link';
import { CUSTOM_BRANDING_ROLES, CaptainCountFields, CaptainPlacementLine, InnerCollarBlock, CustomBrandingList, KeeperBadge, OwnerSectionComments, SetAddonsColumns, SetBuildsList, typesBySet } from '@/components/build-sheet';
import { buildsDiffer, jerseyTypesInUse } from '@/lib/order-utils';
import { keepersOfSet } from '@/lib/keepers';
import { SubmissionReview } from '@/components/submission-review';
import { SignatureProof } from '@/components/signature-proof';
import { CaptaincyBadge, GoalieBadge } from '@/components/captaincy';
import { ApproveBlock } from '@/app/share/[token]/approve';
import { Timeline } from '@/components/timeline';
import { SendUpdatePanel } from '@/components/send-update-panel';
import { dueUpdates, recipientOf, recipientsOf } from '@/lib/data/customer-updates-logic';
import { timelineOf } from '@/lib/data/timeline';
import { stagePagePaths } from '@/lib/data/stage-pages';
import { mailInputFor } from '@/lib/customer-updates';
import type { Order } from '@/lib/types';
import { isNoName } from '@/lib/roster-edit';
import { importContextOf } from '@/lib/roster-import/analyze';
import { rosterChangedSinceSignOff } from '@/lib/roster-versions';
import { OrderRosterTools } from '@/components/roster-import/order-roster-tools';
import { formatCad, isOverridden, listPrice, orderValueOf } from '@/lib/pricing';
import { paymentsOn } from '@/lib/payments';
import { stageSummary } from '@/lib/data/stage-track';
import { DateLadder, StageNow, StageTrack } from '@/components/stage-track';
import { today } from '@/lib/dates';
import type { AssetRole } from '@/lib/types';
import { SheetNotesInbox } from '@/components/sheet-notes-inbox';
import { isOpenNote, pageNotesOf } from '@/lib/page-notes';
import { isPendingSubmission } from '@/lib/data/logic';
import { viewChange } from '@/lib/note-proposals';
import { sizeLabel } from '@/lib/constants';
import { FactoryAdminPanel } from '@/components/factory/admin-panel';
import { factoryActivityOf, isFactoryJob } from '@/lib/factory/steps';
import { jobCardOf } from '@/lib/factory/board';
import { balanceRowOf } from '@/lib/factory/balance';
import { FactoryMoneySummary } from '@/components/factory/money-summary';
import { loadPool } from '@/lib/factory/pool-load';
import { finalPhotosOf } from '@/lib/final-photos';

/** Shown with Number Details, hidden from the gallery below. Same split as the share sheet. */
const NUMBER_ROLES: AssetRole[] = ['number_reference', 'number_reference_home', 'number_reference_away'];

export const dynamic = 'force-dynamic';
// Sending the final-payment email downloads and attaches finished-jersey
// photos, which can take longer than the platform's default function timeout.
export const maxDuration = 60;

export default async function OrderDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // None of these waits on another: the history and settings are read while
  // the order is, not after it.
  // Request-scoped, so the base URL can't be a module constant. See lib/base-url.ts.
  const [bundle, history, settings, BASE_URL] = await Promise.all([
    repo.getOrder(id), repo.getHistory(id), repo.getSettings(), baseUrl(),
  ]);
  if (!bundle) notFound();

  const { order, roster, submissions } = bundle;

  const shareLink = `${BASE_URL}/share/${order.shareToken}`;
  const rosterLink = `${BASE_URL}/roster/${order.rosterToken}`;
  // Empty on orders from before the factory sheet; the button below mints one.
  // The factory's page for this job. Their dashboard is the way in (the per-job token links are retired).
  const factoryLink = isFactoryJob(order) ? `${BASE_URL}/factory/jobs/${order.id}` : null;
  const keepers = order.keeperJerseys ?? [];

  /*
   * Artwork is a key in a private bucket, so every link on this page has to be
   * signed first. Submitted logos and inspiration images are signed too — they
   * went through the same upload path — and handed down as a lookup so the
   * review panel doesn't need to know where files live.
   */
  const submittedFiles = submissions.flatMap((s) => [
    ...s.logos.map((l) => ({ fileUrl: l.fileUrl })),
    ...(s.inspiration ?? []).map((i) => ({ fileUrl: i.fileUrl })),
    ...(s.rosterFiles ?? []).map((f) => ({ fileUrl: f.fileUrl })),
    ...(s.convertedFrom ? [{ fileUrl: s.convertedFrom.fileUrl }] : []),
  ]);
  // All three lots signed side by side rather than one after another.
  const [signedAssets, signedSubmitted, signedRosterFiles] = await Promise.all([
    resolveAll(bundle.assets),
    resolveAll(submittedFiles),
    resolveAll(bundle.rosters.filter((v) => v.fileUrl).map((v) => ({ id: v.id, fileUrl: v.fileUrl! }))),
  ]);
  const assets = signedAssets.map((a) => ({
    ...a,
    viewUrl: a.resolvedUrl,
    placementViewUrl: a.placementResolvedUrl,
  }));
  const signedUrls = Object.fromEntries(
    signedSubmitted.map((f) => [f.fileUrl, f.resolvedUrl]),
  );
  /*
   * Roster files the team uploaded instead of typing the names — newest first,
   * one entry per file even when a revisit re-sent the same list. Shown under
   * Player Roster because that is where they get typed up; a file that only
   * lived inside an accepted submission was, in practice, lost.
   */
  const rosterFilesFromTeam = (() => {
    const seen = new Set<string>();
    const out: Array<{ fileUrl: string; fileName: string; notes: string; submittedAt: string }> = [];
    for (const s of [...submissions].sort((a, b) => b.submittedAt.localeCompare(a.submittedAt))) {
      for (const f of s.rosterFiles ?? []) {
        if (seen.has(f.fileUrl)) continue;
        seen.add(f.fileUrl);
        out.push({ ...f, submittedAt: s.submittedAt });
      }
    }
    return out;
  })();
  /*
   * The font is pulled out of the artwork gallery and shown up top.
   *
   * It isn't reference material you look at — it's a file someone needs to
   * download before they can do anything, and burying it under the crest and
   * the shoulder logos meant scrolling past everything to reach the one thing
   * that's actually a download.
   */
  const fonts = assets.filter((a) => a.role === 'font');
  // The customer ticked "I've checked the roster" at sign-off: has it changed since?
  const rosterSinceSignOff = rosterChangedSinceSignOff(order, roster);
  const rosterChangedNote = rosterSinceSignOff?.changed
    ? `The roster has changed since ${order.approvedBy || 'the customer'} checked it at sign-off ` +
      `(Roster ${rosterSinceSignOff.verified.rosterNumber}, ${rosterSinceSignOff.verified.rows} player${rosterSinceSignOff.verified.rows === 1 ? '' : 's'}). ` +
      'Tell them what changed and have them check it again — what gets made should be what they approved.'
    : null;
  // The file each imported roster was read from.
  const rosterFileLinks = Object.fromEntries(
    signedRosterFiles
      .filter((v) => v.resolvedUrl)
      .map((v) => [v.id, v.resolvedUrl]),
  );

  const totals = computeTotals(order, roster);
  // Notes pinned on the team's and factory's sheets — from the same history, no second read.
  const sheetNotes = pageNotesOf(history);
  // What the factory has done on this job, from the same history.
  const factory = factoryActivityOf(history);
  // What this job costs at the factory and what's been paid — Keenan's eyes only.
  // Payments are one pot paying the oldest order first, so this order's share depends on the others.
  const factoryMoney = factoryLink ? balanceRowOf(order, jobCardOf(order, roster, history, (await loadPool()).shares.get(order.id) ?? 0), settings) : null;
  const openSheetNotes = sheetNotes.filter(isOpenNote).length;
  // Each open note's proposed changes, read against the order as it is right now.
  const noteViews = Object.fromEntries(
    sheetNotes.filter(isOpenNote).map((n) => [n.id, (n.proposal?.changes ?? []).map((c) => viewChange(c, order, roster))]),
  );
  // Same stage-page links the customer's own timeline points at — see
  // stagePagePaths in stage-pages.ts. Without these the compact timeline here
  // renders with no links at all, even on the current step.
  const stagePaths = stagePagePaths(order.rosterToken);
  const timeline = timelineOf(order, history, { designUrl: stagePaths.design, detailsUrl: stagePaths.details });
  const due = dueUpdates(order, history);
  const stage = stageSummary(order, history, today());
  const finishedPhotos = assets.filter((a) => a.role === 'finished_photo');
  const showPhotos = STATUS_META[order.status].order >= STATUS_META.waiting_for_final_approval.order;
  const preview = mailInputFor(order, history, settings, BASE_URL, {});
  const pendingSubs = submissions.filter(isPendingSubmission);
  // Tracking only exists once there's a parcel. Same threshold the editable
  // control uses — see OperationalControls.
  const showTracking = STATUS_META[order.status].order >= STATUS_META.in_production.order;

  const hasPantShells =
    order.sets.some((s) => (s.pantShells || 0) + (s.extraPantShells || 0) > 0) ||
    order.pantShellType !== null ||
    // A pant size typed on any row shows the column whatever the totals say.
    roster.some((r) => (r.pantShellSize ?? '').trim() !== '');

  return (
    // ppc-photos-75: Keenan's screens show uploaded pictures a quarter smaller (globals.css).
    <div className="ppc-photos-75 space-y-5">
      <Link href="/orders" className="text-sm font-semibold text-muted hover:text-ppc-gold">
        ← Back to Orders
      </Link>

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">{order.teamName || 'Untitled order'}</h1>
          <p className="text-sm text-muted">Order Details</p>
        </div>
        <div className="flex items-center gap-2">
          {order.source === 'website' && <WebsiteBadge size="lg" />}
          <StatusBadge status={order.status} size="lg" />
          <Button href={`/orders/${order.id}/edit`} variant="primary">
            Edit Order
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        <CopyButton label="Copy Address" value={formattedAddress(order)} />
        <CopyButton label="Copy Share Link" value={shareLink} />
        <CopyButton label="Copy Client Form Link" value={rosterLink} />
        {factoryLink && <FactoryLink orderId={order.id} link={factoryLink} />}
        <Button href={`/api/orders/${order.id}/roster.csv`}>Download CSV Roster</Button>
      </div>
      <p className="-mt-3 text-xs text-muted">
        Share link: the customer, no code. Factory link: this job on the factory&apos;s dashboard (it asks
        for their passcode), there once the order is sent to the factory. Neither shows a price.
      </p>

      {order.enquiry && <EnquiryCard enquiry={order.enquiry} />}

      <Section id="factory" title={`Factory${factory.state.pending ? ' — needs your approval' : factory.unread ? ` (${factory.unread} new)` : ''}`}>
        <FactoryAdminPanel orderId={order.id} state={factory.state} items={factory.items} unread={factory.unread} jobUrl={factoryLink} photos={finalPhotosOf(history)} customerEmail={recipientOf(order)} shareUrl={shareLink} />
        {factoryMoney && (
          <div className="mt-4 space-y-3 border-t border-line pt-4">
            <FactoryMoneySummary row={factoryMoney} usdToCad={settings.usdToCad} />
          </div>
        )}
      </Section>

      <Section
        id="sheet-notes"
        title={`Notes on the sheets${openSheetNotes ? ` (${openSheetNotes} open)` : ''}`}
      >
        <SheetNotesInbox orderId={order.id} notes={sheetNotes} views={noteViews} linesOnSheet={(order.approvedNotes ?? []).map((n) => n.noteId)} shareUrl={shareLink} factoryUrl={factoryLink} />
      </Section>

      {/*
        * Only ever appears on a laptop. A localhost link works perfectly for
        * the person who copied it and for nobody else, so the moment to say so
        * is before it's pasted into an email — not after a customer replies
        * that the link is broken.
        */}
      {isLocalUrl(BASE_URL) && (
        <p className="text-xs text-amber-400">
          These links point at <code>{BASE_URL}</code> and will only open on this computer. Set{' '}
          <code>NEXT_PUBLIC_BASE_URL</code> to the live site before sending one to a customer.
        </p>
      )}

      {totals.mismatch && <Warning>{totals.mismatchDetail}</Warning>}

      {pendingSubs.length > 0 && (
        <Warning>
          {pendingSubs.length} client submission{pendingSubs.length === 1 ? '' : 's'} waiting for
          review. Nothing is added to the roster until you accept it.
        </Warning>
      )}

      {/*
        * In-person sign-off. Same block, same record, same server action as
        * the customer's page — it just isn't always convenient to send a
        * link. A team manager standing at the rink can read this screen and
        * sign on the phone in front of them, and it counts exactly the same.
        *
        * Up top and outlined while it's open, so it's the first thing on the
        * page at "ready for sign-off". Once signed, the signature lives in
        * Notes & Approval below, and a second one is refused by the server.
        */}
      {approvalOpen(order) && !order.approvedDate && !order.approvalRecord && (
        <div className="rounded-xl ring-2 ring-ppc-gold">
          <Section title="Ready for sign-off">
            <p className="mb-3 text-sm text-muted">
              Walk them through the sheet below first. This is exactly what the factory sees.
            </p>
            <ApproveBlock token={order.shareToken} teamName={order.teamName} audience="staff" rosterCount={roster.length} />
          </Section>
        </div>
      )}

      {/*
        * The order's position, first. The track reads left to right; the four
        * cards under it say what's happening, what's next, when, and what on
        * this order needs a hand. See components/stage-track.tsx.
        */}
      <Section title="Where it’s at">
        <StageTrack summary={stage} />
        <div className="mt-5">
          <StageNow
            summary={stage}
            payments={paymentsOn(order)}
            valueLabel={formatCad(orderValueOf(order, settings.salePrices))}
            productionStart={order.productionStartDate}
            productionFinish={order.productionFinishDate}
          />
        </div>
      </Section>

      <Section title="Operational">
        <OperationalControls
          orderId={order.id}
          status={order.status}
          estimatedFinishDate={order.estimatedFinishDate}
          productionStartDate={order.productionStartDate}
          productionFinishDate={order.productionFinishDate}
          jerseyType={order.jerseyType}
          trackingCode={order.trackingCode}
        />
        <div className="mt-5 grid gap-5 lg:grid-cols-2">
          <div className="space-y-4">
            <div>
              <p className="mb-2 text-xs font-medium text-muted">Dates</p>
              <DateLadder
                rungs={[
                  ['Created', order.createdAt.slice(0, 10)],
                  ['Signed off', order.approvedDate],
                  ['Sent to factory', order.sentToFactoryAt],
                  ['Production start', order.productionStartDate],
                  ['Production finished', order.productionFinishDate],
                  ['Estimated finish', order.estimatedFinishDate],
                  ['Paid in full', order.datePaid],
                  ['Shipped / completed', order.completedAt],
                ]}
              />
            </div>
          {/*
            * The team's version of the same track, folded. The admin track
            * above has replaced it as the thing to read; this stays one click
            * away for "what exactly are they being told right now".
            */}
          <details className="self-start rounded-lg border border-line bg-surface-2 p-3">
            <summary className="cursor-pointer select-none text-xs font-medium text-muted hover:text-ppc-gold">
              What the customer sees
            </summary>
            <div className="mt-3">
              <Timeline steps={timeline} compact />
            </div>
          </details>
          </div>
          <div id="customer-emails" className="scroll-mt-24">
            <p className="mb-2 text-xs font-medium text-muted">Customer emails</p>
            <SendUpdatePanel
              orderId={order.id}
              recipients={recipientsOf(order)}
              contactEmail={order.contactEmail ?? ''}
              due={due}
              sent={order.customerEmails}
              preview={preview}
              finishedPhotos={finishedPhotos}
              showPhotos={showPhotos}
            />
          </div>
        </div>
      </Section>

      <Section title="Order Information">
        <OwnerSectionComments comments={order.sectionComments} sections={['team']} />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Team Name">{order.teamName}</Field>
          <Field label="Invoice Number">{order.invoiceNumber}</Field>
          {/* Keenan's page only. Never on /share. */}
          <Field label={isOverridden(order) ? 'Order Value (set by hand)' : 'Order Value (list price)'}>
            <span title={listPrice(order, settings.salePrices)?.lines.map((l) => `${l.qty} × ${l.label} @ ${formatCad(l.unit)}`).join('\n')}>
              {formatCad(orderValueOf(order, settings.salePrices))}
            </span>
          </Field>
          <Field label="Date Paid">{formatLong(order.datePaid)}</Field>
          <Field label="Production Start">{formatLong(order.productionStartDate)}</Field>
          <Field label="Estimated Finish">{formatLong(order.estimatedFinishDate)}</Field>
          <Field label="Production Finished">{formatLong(order.productionFinishDate)}</Field>
          {/* Same rule as the editable field: no parcel, no tracking. */}
          {showTracking && <Field label="Tracking Code">{order.trackingCode}</Field>}
          <Field label="Google Drive">
            {order.googleDriveLink ? (
              <a
                href={order.googleDriveLink}
                target="_blank"
                rel="noreferrer"
                className="text-ppc-gold hover:underline"
              >
                View Files →
              </a>
            ) : null}
          </Field>
        </div>

        {fonts.length > 0 && (
          <div className="mt-4 border-t border-line/60 pt-4">
            <p className="text-xs font-medium text-muted">
              {fonts.length === 1 ? 'Font' : 'Fonts'}
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              {fonts.map((f) => (
                <a
                  key={f.id}
                  /*
                   * Same trick as the artwork tiles: `download` alone is
                   * ignored cross-origin, and the font lives on Supabase.
                   */
                  href={asDownload(f.viewUrl, downloadName([order.teamName, 'font'], f.fileName, f.viewUrl))}
                  download={downloadName([order.teamName, 'font'], f.fileName, f.viewUrl)}
                  className="inline-flex items-center gap-2 rounded-lg border border-line bg-surface-2 px-3.5 py-2 text-sm font-semibold hover:border-ppc-gold/60 hover:text-ppc-gold"
                >
                  ↓ {f.displayName?.trim() || f.fileName || 'Download font'}
                </a>
              ))}
            </div>
          </div>
        )}
      </Section>

      <Section title="Contact & Shipping">
        <OwnerSectionComments comments={order.sectionComments} sections={['contact']} />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Contact">{contactFullName(order)}</Field>
          <Field label="Email">{order.contactEmail}</Field>
          <Field label="Phone">{order.contactPhone}</Field>
          <Field label="Street">{order.shippingStreet}</Field>
          <Field label="City">{order.shippingCity}</Field>
          <Field label="Province/State">{order.shippingProvince}</Field>
          <Field label="Postal Code">{order.shippingPostal}</Field>
        </div>
        <p className="mt-4 text-xs text-muted">
          Also shown on the customer&apos;s share link so they can check it&apos;s right, and on the
          factory sheet as the ship-to address.
        </p>
      </Section>

      <Section title="Order Totals">
        <OwnerSectionComments comments={order.sectionComments} sections={['mode', 'totals']} />
        {/* Zeros are dropped, not printed — see Stat. */}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="Total Jerseys" value={totals.totalJerseys} accent hideWhenZero />
          <Stat label="Sock Pairs" value={totals.totalSockPairs} hideWhenZero />
          <Stat label="Pant Shells" value={totals.totalPantShells} hideWhenZero />
          {/* Ours, not theirs: outside the team's totals, and never on their sheet or bill. */}
          {keepers.length > 0 && <Stat label="Kept by Powerplay" value={keepers.length} accent />}
        </div>
        {describeOrderTotals(totals) && (
          <p className="mt-3 text-sm font-semibold text-ppc-gold">{describeOrderTotals(totals)}</p>
        )}
        {keepers.length > 0 && (
          <p className="mt-1 text-sm text-amber-300">
            Plus {keepers.length} keeper jersey{keepers.length === 1 ? '' : 's'} for Powerplay — the factory makes{' '}
            {keepers.length === 1 ? 'it' : 'them'} with the run and holds {keepers.length === 1 ? 'it' : 'them'} at the
            facility. Not on the customer&apos;s sheet, not priced.
          </p>
        )}

        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {order.sets.map((s, i) => (
            <Card key={i} className="p-3">
              <div className="text-sm font-bold text-ppc-gold">{s.label}</div>
              <dl className="mt-2 space-y-1 text-sm">
                <SetRow label="Player Jerseys" value={s.playerJerseys} />
                <SetRow label="Goalie Jerseys" value={s.goalieJerseys} />
                <SetRow label="Socks (Pairs)" value={s.sockPairs} />
                <SetRow label="Pant Shells" value={s.pantShells} />
                {s.extraJerseys > 0 && <SetRow label="Extra Jerseys" value={s.extraJerseys} accent />}
                {s.extraSockPairs > 0 && <SetRow label="Extra Sock Pairs" value={s.extraSockPairs} accent />}
                {s.extraPantShells > 0 && <SetRow label="Extra Pant Shells" value={s.extraPantShells} accent />}
                {keepersOfSet(keepers, i).length > 0 && (
                  <div className="flex items-baseline justify-between">
                    <dt className="text-amber-300">Kept by Powerplay</dt>
                    <dd className="font-semibold tabular-nums text-amber-300">{keepersOfSet(keepers, i).length}</dd>
                  </div>
                )}
              </dl>
              {describeSet(s) && (
                <p className="mt-2 border-t border-line pt-2 text-xs font-semibold text-ppc-gold">
                  {describeSet(s)}
                </p>
              )}
              {s.extrasNotes && (
                <p className="mt-1 text-xs text-muted">Extras: {s.extrasNotes}</p>
              )}
              {s.notes && <p className="mt-2 text-xs text-muted">{s.notes}</p>}
            </Card>
          ))}
        </div>
      </Section>

      <Section title="Build Type">
        <OwnerSectionComments comments={order.sectionComments} sections={['build', 'numbers', 'pants']} />
        <SetBuildsList order={order} />
        <div className="grid gap-4 sm:grid-cols-3">
          {!buildsDiffer(order) && (
            <Field label="Jersey Type">
              {order.jerseyType ? JERSEY_TYPE_LABELS[order.jerseyType] : ''}
            </Field>
          )}
          <Field label="Sock Type">
            {typesBySet(order, 'socks')}
            {order.sockType && order.multiPanelSocks && (
              <span className="ml-2 rounded border border-ppc-gold/60 bg-ppc-gold/10 px-1.5 py-0.5 text-xs font-semibold text-ppc-gold">Pro cut multi-panel</span>
            )}
          </Field>
          <Field label="Pant Shell Type">
            {typesBySet(order, 'shells')}
          </Field>
        </div>
        {order.numberDetails && (
          <div className="mt-4">
            <Field label="Number Details">{order.numberDetails}</Field>
          </div>
        )}
        {assets.some((a) => NUMBER_ROLES.includes(a.role)) && (
          <div className="mt-4">
            <div className="mb-2 text-xs font-medium text-muted">Number Reference Photos</div>
            <ArtworkGallery assets={assets.filter((a) => NUMBER_ROLES.includes(a.role))} teamName={order.teamName} rotatable />
          </div>
        )}
      </Section>

      <Section title="Add-Ons & Customization">
        <OwnerSectionComments comments={order.sectionComments} sections={['addons']} />
        {/* Sets built differently: each set's build add-ons, side by side. */}
        <SetAddonsColumns order={order} />
        {(() => {
          const tier = tierById(order.jerseyTier);
          if (!tier) return null;
          const stock = matchesTier(order, tier);
          return (
            <div
              className={`mb-4 inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm font-bold ${
                stock
                  ? 'border-ppc-gold/60 bg-ppc-gold/10 text-ppc-gold'
                  : 'border-amber-500/60 bg-amber-500/10 text-amber-200'
              }`}
            >
              {tier.label} build
              {!stock && <span className="text-xs font-semibold">(modified)</span>}
            </div>
          );
        })()}
        <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
          {/* Same filter the form uses — an embroidered order shouldn't list
              a sublimated-only option just to say "No" to it. Build add-ons
              only; the branding has its own block below. */}
          {(buildsDiffer(order) ? [] : buildAddonsForJerseyType(jerseyTypesInUse(order))).map((a) => (
            <div key={a.key} className="flex items-center justify-between border-b border-line/60 py-1.5 text-sm" title={addonHint(a)}>
              <span className="text-muted">{a.label}</span>
              <YesNo value={Boolean(order[a.key as keyof Order])} />
            </div>
          ))}
          {hasPantShells &&
            PANT_TOGGLES.map(({ key, label }) => (
              <div key={key} className="flex items-center justify-between border-b border-line/60 py-1.5 text-sm">
                <span className="text-muted">{label}</span>
                <YesNo value={Boolean(order[key as keyof Order])} />
              </div>
            ))}
          {offersGoaliePantOption(order) && (
            <div className="flex items-center justify-between border-b border-line/60 py-1.5 text-sm">
              <span className="text-muted">Reversed Logos on Goalie Pant Shells</span>
              <YesNo value={order.goaliePantReversedLogos} />
            </div>
          )}
          <LabelRow label="Laces Style" value={LACES_LABELS[order.lacesStyle]} />
          <LabelRow label="Shoulder Cut" value={SHOULDER_CUT_LABELS[order.shoulderCut]} />
          <div className="flex items-center justify-between border-b border-line/60 py-1.5 text-sm">
            <span className="text-muted">Stitch-on Shoulder Trim</span>
            <YesNo value={order.stitchedShoulderTrim} />
          </div>
          <LabelRow label="Name Style" value={NAME_STYLE_LABELS[order.nameStyle]} />
          <div className="flex items-center justify-between border-b border-line/60 py-1.5 text-sm">
            <span className="text-muted">Shoulder Logos</span>
            <span className={order.hasShoulderLogos ? 'font-semibold text-ppc-gold' : 'text-muted'}>
              {order.hasShoulderLogos
                ? order.shoulderLogosSame
                  ? 'Same both sides'
                  : 'Left / right differ'
                : 'None'}
            </span>
          </div>
        </div>

        <div className="mt-4 rounded-lg border border-line bg-surface-2 p-3">
          <div className="text-sm font-bold text-ppc-gold">Powerplay Branding</div>
          <div className="mt-2"><OwnerSectionComments comments={order.sectionComments} sections={['branding']} /></div>
          <div className="mt-2 grid gap-x-6 gap-y-2 sm:grid-cols-3">
            {BRANDING_ADDONS.map((a) => (
              <div key={a.key} className="flex items-center justify-between border-b border-line/60 py-1.5 text-sm">
                <span className="text-muted">{a.label}</span>
                <YesNo value={Boolean(order[a.key as keyof Order])} />
              </div>
            ))}
          </div>
          {order.brandingNotes && (
            <p className="mt-2 whitespace-pre-wrap text-sm"><span className="text-xs font-medium text-muted">Changes: </span>{order.brandingNotes}</p>
          )}
          {order.customBranding && order.customBrandingItems.length > 0 && (
            <div className="mt-3 border-t border-line/60 pt-3">
              <CustomBrandingList
                items={order.customBrandingItems}
                assets={assets.filter((a) => CUSTOM_BRANDING_ROLES.includes(a.role))}
                teamName={order.teamName}
              />
            </div>
          )}
        </div>

        {order.hasCaptainPatches && (
          <div className="mt-4 rounded-lg border border-line bg-surface-2 p-3">
            <div className="text-sm font-bold text-ppc-gold">Captain Patches</div>
            <div className="mt-2 grid gap-4 sm:grid-cols-3">
              <Field label="Style">
                {order.captainPatchStyle ? CAPTAIN_PATCH_STYLE_META[order.captainPatchStyle].label : ''}
              </Field>
              <CaptainCountFields order={order} />
            </div>
            <CaptainPlacementLine placement={order.captainPatchPlacement ?? null} wearers={wearersLine(order, roster)} />
            {order.captainPatchNotes && (
              <p className="mt-2 text-sm text-muted">{order.captainPatchNotes}</p>
            )}
          </div>
        )}
      </Section>

      <Section
        title={
          pendingSubs.length > 0
            ? `Client Submissions (${pendingSubs.length} to review)`
            : 'Client Submissions'
        }
      >
        <SubmissionReview
          signedUrls={signedUrls} orderId={order.id} submissions={submissions} currentRoster={roster} />
      </Section>

      {/*
        * Spares belong in this table, same as on the customer's page.
        *
        * "Is #99 on this order?" gets answered by scanning the roster. A spare
        * listed somewhere else reads as absent, and the answer is wrong.
        */}
      <Section
        title={`Player Roster (${roster.length}${
          order.extraJerseyDetails.length ? ` + ${order.extraJerseyDetails.length} spare` : ''
        }${order.extraJerseyDetails.length > 1 ? 's' : ''}${
          keepers.length ? ` + ${keepers.length} kept by Powerplay` : ''
        })`}
      >
        <OwnerSectionComments comments={order.sectionComments} sections={['roster']} />
        {rosterChangedNote && (
          <p className="mb-4 rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">
            {rosterChangedNote}
          </p>
        )}
        <OrderRosterTools
          orderId={order.id}
          ctx={importContextOf(order)}
          versions={bundle.rosters}
          numbersUsed={order.rosterNumbersUsed ?? 0}
          fileLinks={rosterFileLinks}
          teamFiles={rosterFilesFromTeam.map((f) => ({ ...f, viewUrl: signedUrls[f.fileUrl] ?? '' }))}
          signedOff={Boolean(order.approvedDate || order.approvalRecord)}
        />
        {roster.length === 0 && order.extraJerseyDetails.length === 0 && keepers.length === 0 ? (
          <p className="text-sm text-muted">No players added yet.</p>
        ) : (
          <div className="-mx-4 overflow-x-auto px-4">
            <table className="w-full min-w-[36rem] text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
                  <th className="py-2 pr-3">Name</th>
                  <th className="py-2 pr-3">#</th>
                  <th className="py-2 pr-3">Jersey</th>
                  <th className="py-2 pr-3">Sock</th>
                  {hasPantShells && <th className="py-2 pr-3">Pant Shell</th>}
                  <th className="py-2 pr-3">Jerseys</th>
                  <th className="py-2 pr-3">Socks</th>
                  <th className="py-2">Notes</th>
                </tr>
              </thead>
              <tbody>
                {roster.map((r) => (
                  <tr key={r.id} className="border-b border-line/50">
                    <td className="py-2 pr-3 font-semibold">
                      {isNoName(r, order.nameStyle) ? (
                        <span className="font-normal italic text-muted">No name</span>
                      ) : (
                        r.playerNameAsPrinted || <span className="text-muted">—</span>
                      )}
                      {r.isGoalie && <GoalieBadge />}
                      <CaptaincyBadge value={r.captaincy} />
                      {r.sockOnly && (
                        <span className="ml-2 rounded bg-surface-2 px-1.5 py-0.5 text-[0.65rem] text-muted">
                          SOCK ONLY
                        </span>
                      )}
                    </td>
                    <td className="py-2 pr-3 tabular-nums">{r.number || '—'}</td>
                    <td className="py-2 pr-3">{sizeLabel(r.jerseySize) || '—'}</td>
                    <td className="py-2 pr-3">{sizeLabel(r.sockSize) || '—'}</td>
                    {hasPantShells && <td className="py-2 pr-3">{sizeLabel(r.pantShellSize) || '—'}</td>}
                    <td className="py-2 pr-3 tabular-nums">{r.jerseysPerPlayer}</td>
                    <td className="py-2 pr-3 tabular-nums">{r.socksPerPlayer}</td>
                    <td className="py-2 text-muted">{r.notes || '—'}</td>
                  </tr>
                ))}

                {order.extraJerseyDetails.map((x, i) => (
                  <tr key={`spare-${i}`} className="border-b border-line/50 bg-ppc-gold/5">
                    <td className="py-2 pr-3">
                      <span className="rounded border border-ppc-gold/50 px-1.5 py-0.5 text-[0.65rem] font-bold uppercase tracking-wide text-ppc-gold">
                        Spare
                      </span>
                      {x.sockOnly && (
                        <span className="ml-2 rounded bg-surface-2 px-1.5 py-0.5 text-[0.65rem] text-muted">
                          SOCK ONLY
                        </span>
                      )}
                    </td>
                    <td className="py-2 pr-3 tabular-nums">{x.number || '—'}</td>
                    <td className="py-2 pr-3">{x.sockOnly ? '—' : sizeLabel(x.size) || '—'}</td>
                    <td className="py-2 pr-3">{sizeLabel(x.sockSize) || '—'}</td>
                    {hasPantShells && <td className="py-2 pr-3">—</td>}
                    <td className="py-2 pr-3 tabular-nums">{x.sockOnly ? 0 : 1}</td>
                    <td className="py-2 pr-3 tabular-nums">{x.sockSize ? 1 : 0}</td>
                    <td className="py-2 text-muted">{x.notes || '—'}</td>
                  </tr>
                ))}

                {/* Keepers: same table, same reason as the spares, marked as ours. Never on the customer's page. */}
                {keepers.map((k) => (
                  <tr key={`keeper-${k.id}`} className="border-b border-line/50 bg-amber-400/5">
                    <td className="py-2 pr-3">
                      <KeeperBadge />
                      {k.name.trim() && <span className="ml-2 font-semibold">{k.name.trim()}</span>}
                    </td>
                    <td className="py-2 pr-3 tabular-nums">{k.number || '—'}</td>
                    <td className="py-2 pr-3">{sizeLabel(k.size) || '—'}</td>
                    <td className="py-2 pr-3">—</td>
                    {hasPantShells && <td className="py-2 pr-3">—</td>}
                    <td className="py-2 pr-3 tabular-nums">1</td>
                    <td className="py-2 pr-3 tabular-nums">0</td>
                    <td className="py-2 text-amber-200">
                      {order.sets.length > 1 ? `Copy of the ${order.sets[k.setIndex]?.label ?? 'set'}. ` : ''}
                      Held at the facility for Powerplay.
                      {k.notes?.trim() && <span className="mt-0.5 block whitespace-pre-wrap text-foreground">Note: {k.notes.trim()}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section title="Logos & Artwork">
        <OwnerSectionComments comments={order.sectionComments} sections={['artwork']} />
        <ArtworkGallery assets={assets} hideRoles={['font', 'finished_photo', ...NUMBER_ROLES, ...CUSTOM_BRANDING_ROLES]} teamName={order.teamName} rotatable />
        {(order.designReferenceNotes || order.collarReferenceNotes || order.mainCrestNotes) && (
          <div className="mt-4 grid gap-4 sm:grid-cols-3">
            <Field label="Design Reference Notes">{order.designReferenceNotes}</Field>
            <Field label="Collar Reference Notes">{order.collarReferenceNotes}</Field>
            <Field label="Main Crest Notes">{order.mainCrestNotes}</Field>
          </div>
        )}
        <InnerCollarBlock sheet={{ innerCollar: order.innerCollar ?? 'none', innerCollarText: order.innerCollarText ?? '', innerCollarColor: order.innerCollarColor ?? '', innerCollarNotes: order.innerCollarNotes ?? '' }} />
      </Section>

      <Section title="Notes & Approval">
        <OwnerSectionComments comments={order.sectionComments} sections={['notes']} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Approved By">{order.approvedBy}</Field>
          <Field label="Approval Date">{formatLong(order.approvedDate)}</Field>
        </div>
        {/* Two boxes, two readers — same split as the form. */}
        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          <div className="rounded-lg border border-line bg-surface-2 p-3">
            <p className="text-xs font-bold uppercase tracking-wide text-muted">Order notes · customer sheet and factory sheet</p>
            <p className="mt-1 whitespace-pre-wrap text-sm">{order.specialNotes || <span className="text-muted">None</span>}</p>
          </div>
          <div className="rounded-lg border border-ppc-gold/50 bg-ppc-gold/5 p-3">
            <p className="text-xs font-bold uppercase tracking-wide text-ppc-gold">Factory-only notes · never the customer</p>
            <p className="mt-1 whitespace-pre-wrap text-sm">{order.factoryNotes || <span className="text-muted">None</span>}</p>
          </div>
        </div>
        {order.approvedDate && (
          <p className="mt-4 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
            Signed off {formatLong(order.approvedDate)}. Order is locked — changes after this point
            are recorded in the history below.
          </p>
        )}
        {order.approvalRecord && <SignatureProof record={order.approvalRecord} />}
        {rosterChangedNote && (
          <p className="mt-3 rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            {rosterChangedNote}
          </p>
        )}
      </Section>

      <Section title={`History (${history.length})`}>
        {history.length === 0 ? (
          <p className="text-sm text-muted">Nothing recorded yet.</p>
        ) : (
          <ol className="space-y-2 text-sm">
            {history.slice(0, 20).map((h) => (
              <li key={h.id} className="flex flex-wrap items-baseline gap-x-3 border-b border-line/50 pb-2">
                <span className="font-semibold">{h.summary}</span>
                <span className="text-xs text-muted">
                  {h.actorName} · {formatShort(h.at.slice(0, 10))}
                </span>
              </li>
            ))}
          </ol>
        )}
        {/*
          * Always offered, not only when the list is truncated: this summary
          * shows dates but not times, and "when exactly" is the question that
          * matters once a customer disputes a change.
          */}
        <Link
          href={`/orders/${order.id}/history`}
          className="mt-3 inline-block text-sm font-semibold text-ppc-gold hover:underline"
        >
          View full history
          {history.length > 20 && ` — all ${history.length} entries, with times`}
          {history.length <= 20 && ' — with exact times and what changed'} →
        </Link>
      </Section>
    </div>
  );
}

function SetRow({ label, value, accent = false }: { label: string; value: number; accent?: boolean }) {
  return (
    <div className="flex items-baseline justify-between">
      <dt className={accent ? 'text-ppc-gold' : 'text-muted'}>{label}</dt>
      <dd className={`font-semibold tabular-nums ${accent ? 'text-ppc-gold' : ''}`}>{value}</dd>
    </div>
  );
}

function LabelRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between border-b border-line/60 py-1.5 text-sm">
      <span className="text-muted">{label}</span>
      <span className="font-semibold">{value}</span>
    </div>
  );
}
