# Powerplay Customs — Order Manager

Internal order-management app for a custom hockey jersey company. Replaces a
Base44 app. Owner: Keenan Huber. This file is for any Claude (Code or Cowork)
working in this repo — read it before changing anything.

@AGENTS.md

## What this is

Next.js 16 (App Router, `src/` layout) + TypeScript + Tailwind v4. No UI
library — components are hand-rolled in `src/components/ui.tsx`. Dark theme,
near-black background, gold accent (`--gold`). It gets used on a phone at a
rink, so mobile is not an afterthought.

Run: `npm install` then `npm run dev` → http://localhost:3000

Access code lives in `admin-code.txt` in the project root (gitignored). Change
it there and restart. `ADMIN_ACCESS_CODE` env var overrides it if set — and on
Vercel there is no file, so the env var IS the code. The factory's code works
the same way: `factory-code.txt` locally, `FACTORY_ACCESS_CODE` hosted. It
must differ from the admin code or the factory sheet refuses to open
(`configuredFactoryCode` in `src/lib/session.ts`).

**Two storage backends, chosen by environment.** Set `SUPABASE_URL` and
`SUPABASE_SERVICE_ROLE_KEY` and the app uses Postgres plus a private artwork
bucket; leave them unset and it uses `data/db.json` plus `public/uploads/`.
The switch is `src/lib/data/index.ts`. It keys off credentials rather than a
flag on purpose: a hosted app pointed at a JSON file writes to a disk that
disappears on the next deploy, and a laptop pointed at Supabase edits live
customer data.

**The website posts enquiries in.** `POST /api/intake` (public by Origin, not by
session — see `src/proxy.ts`) creates a Draft with `source: 'website'`, the raw
words in `order.enquiry`, and the client link on. The allowed origins are the
two site origins unless `INTAKE_ALLOWED_ORIGINS` (comma-separated) says
otherwise. Rules in `src/lib/data/intake-logic.ts`, the write in
`src/lib/data/intake.ts`, the per-route customer-page copy in
`src/lib/route-copy.ts`.

## Non-negotiables

- **Money is Keenan's and nobody else's.** Decided 2026-10-02, replacing the
  old "no money anywhere" rule. Money fields (`orderValue`, `completedAt`, the
  list prices in `lib/pricing.ts`, the board's Outgoing / YTD panel) live
  behind the access code. They must NEVER appear in `PublicOrderView` /
  `publicViewOf`, in `FactoryOrderView` / `factoryViewOf`, on `/share/<token>`,
  `/roster/<token>` or `/factory/<token>`, in the roster CSV (any route), or
  in `ApprovalRecord`. The client and the manufacturer never see a price —
  nor a payment date (`datePaid` is not on the factory view). `tests/money/leak.test.ts`
  checks every one of those surfaces by value AND by key name; a new money
  field means adding it to that test in the same commit.
  The payment-request emails still carry the amount Keenan types into the
  send panel, and that amount goes into that email and nowhere else.
- **Keeper jerseys are Powerplay's, not the team's.** `Order.keeperJerseys`
  (`KeeperJersey`, rules in `src/lib/keepers.ts`) are the "make an extra of
  this jersey for us to keep" rows: made with the run, held at the facility,
  never shipped with the order. They are never on the customer's sheet, never
  priced, never in `computeTotals` or the roster tally. Keenan's order page
  and the factory sheet show them marked *Keep for Powerplay*. The leak test
  checks the public view carries no `keeper*`/`factory*` key.
  Each keeper can carry a note (`KeeperJersey.notes`, 2026-12-18): a box under
  the keeper on the form, shown on the factory's banner and roster row and on
  Keenan's order page. Never the customer's.
- **Section comments say who reads them** (Keenan, 2026-10-20). "Add comment"
  beside each form section's tick (`SectionCard`/`WizardFrame` in
  `order-form/shell.tsx`) stores one `Order.sectionComments[section]` with an
  audience: `everyone` (customer + factory sheets), `factory` (factory sheet
  only) or `internal` (Keenan's order page only). New comments start as
  `internal`, and `cleanSectionComments` turns any unknown audience into
  `internal`, so nothing is published by accident. `buildSheetOf` carries NO
  comments; `publicViewOf` and `factoryViewOf` each add their own via
  `sheetComments(o, audiences)`, and the build-sheet sections show them at the
  top (`SectionComments`). Never fill comments in `buildSheetOf`.
- **Keepers from the board** (2026-12-11): the quick menu (double-click a
  card) has a counter per set and a tally (`KeeperPicker`,
  `setKeeperCounts` — the same `setKeeperCount` rule as the form). The
  factory's What's new spells it out with the number (`keeperLine` in
  changes.ts: "Make 2 EXTRA jerseys for Powerplay and KEEP them at the
  warehouse — do NOT ship…"), a To do line stays on the job while it is
  being made, and the dashboard row carries a badge.
- **Custom branding** sits in the Powerplay Branding section: `customBranding`
  (the switch) and `customBrandingItems` — any number of logos, each with a
  name, notes and two files (asset roles `custom_branding_logo` +
  `custom_branding_placement`, matched to the logo by `groupId`; files from
  before there could be several have no groupId and belong to the first —
  `customBrandingFiles`). `customBrandingNotes` is the old single description,
  healed into the first item. Shown with the branding on both sheets
  (`CustomBrandingList`), kept out of the logo gallery (`CUSTOM_BRANDING_ROLES`).
  Tier presets never touch it.
- **Sets can be different builds** (Keenan, 2026-10-20). The order's
  `jerseyType`/`jerseyTier` are the FIRST set's; a later set carries its own
  `jerseyType`/`jerseyTier` only when it differs. Read builds through
  `setBuilds` / `buildsDiffer` / `jerseyTypesInUse` (order-utils), never
  `order.jerseyType` alone: pricing goes set by set, add-ons are offered for
  every type in use, the sheets list each set's build (`SetBuildsList`).
  Socks and pant shells follow (2026-10-21): when the builds differ AND two
  or more sets have socks (shells), each set picks its own `sockType`
  (`pantShellType`) in its column (`perSetSockTypes`/`perSetShellTypes`);
  socks on one set is one pair a player, one type — the order's own. Priced
  per type; sheets show "Home: … · Away: …" (`typesBySet`). The build
  add-ons follow too (2026-10-21): Add-Ons splits into a column per set, each
  with its own tier preset and toggles; a later set's live in `set.addons`
  (BUILD_ADDON_KEYS only — branding, laces, shoulders, patches stay
  order-wide). Read them through `setAddons`; `buildPartOf` keeps a tier
  preset's branding out of a set. Sheets show `SetAddonsColumns`.
- **Spares are people, and they count in the roster** (Keenan, 2026-10-23).
  On a home/away order 2 extra home + 2 extra away jerseys are 2 spares, each
  with a home and an away jersey — `spareCount` takes the largest set there
  (other orders add the sets up), and `extraRowCount` is the spare list's
  length; `spareUnits` says how many garments a spare stands for. The spares
  numbered and sized in Order Totals show under the roster editor (Extras)
  and count in the Size Breakdown: `sizeCoverage(..., spares)` adds the
  extras to what's ordered and the sized spares to what's sized, so a sized
  spare is never "still to size". The breakdown counts PEOPLE, by the size
  dropdowns (2026-10-24): a sized player is one, a spare is one, and on
  home/away the ordered side is the largest set's count, not home + away —
  22 players + 4 spares is 26 to size, not 52. Ticks are the tally's business.
  A goalie cut is its own column by `isGoalieCut`: the goalie flag, or a
  goalie size on the row — a "Goalie 2XL" never lands under Senior XXL. Don't add spares as roster rows. A shorter
  spare count drops blank spares only — a filled-in one stays (clear it).
  The roster has a Pants tick on home/away (`shellsPerPlayer` 0/1 — shells
  aren't home or away) and a Shells count otherwise; the tick boxes are small.
- **Picked numbers are hockey numbers** (Keenan, 2026-10-23). Each spare
  has a Random button and the spare list a "Pick numbers" button (fills the
  blank ones only); keepers' Random and new keepers use the same picker,
  `goodFreeNumber` in keepers.ts: a free CLASSIC_NUMBERS one (2–28), then
  SECOND_NUMBERS, then any other 2–98 — never NEVER_PICKED (99, 66, 87, 69,
  0/00, goalie 1/30/31/35) and never a number already on the order
  (`takenNumbers`: roster, spares, keepers).
- **Sizes read without "Senior"** (Keenan, 2026-10-23): `sizeLabel` in
  order-form/fields.tsx strips it for display in dropdowns and the Size
  Breakdown chips — only youth says which. The STORED value keeps "Senior
  Large" (factory sheet, CSV, import all read it). The roster table's size
  columns are narrow and use `SizeSelect compact`: the chosen size is text
  that wraps to two lines, with the real select laid invisibly over it. The
  table's column headings are sticky under the page header from lg (the
  horizontal-scroll wrapper is `lg:overflow-visible` for that — sticky dies
  inside a scrolling box).
- **Hybrid** is a sublimated tier: Premier's add-ons plus stitched-on logos
  (`alsoOn` in TIER_DEFS — turned on by the preset, never turned off by the
  others). Priced as Premier + the $20 stitched-logo line.
- **Captain patches: on by default, where they go, who wears them** (Keenan,
  2026-12-16; `lib/captain-patches.ts`, pure, `tests/order/captain-patches.test.ts`).
  A NEW order (`blankOrder`) starts with patches on at 1 C + 3 A's (so its
  list price includes them); stored orders are untouched. `captainPatchPlacement`
  is `attached` / `loose` / null (not answered). WHO wears them, when attached,
  IS the roster's Captain / Alternate mark: the form's boxes (one C, one per A —
  `CaptainPatches` in order-form/captain-patches.tsx) pick from the roster and
  write `RosterEntry.captaincy` through `assignWearer`; `captainWearerC/A` are
  typed names used only until a roster says. The team's form asks the same
  question (`CaptainQuestion`, only when the order has patches and the roster
  section is shown): their answer rides on the submission (`captainPatches`,
  `cleanCaptainAnswer`) and reaches the order only when Keenan accepts
  (`captainPatchOf` in `planAcceptance`: placement, counts for both sets, their
  note appended once, `captainPatchAnsweredAt`). Both sheets say it in full
  (`CaptainPlacementLine`, `captainWearers` on the view).
- **Inside collar** (2026-12-16): `innerCollar` none / text / design, with
  `innerCollarText` + `innerCollarColor` (the usual: a word in a colour),
  `innerCollarNotes`, and asset role `inner_collar_design` for a picture.
  In Logos & Artwork on the form (`InnerCollar`) and on both sheets
  (`InnerCollarBlock`); a word left over from before a switch never shows.
- **Form boxes are sized to what goes in them** (2026-12-16): fields take a
  width (`className="w-full sm:w-40"`) inside a `flex flex-wrap` row, number
  boxes are capped, notes and choice groups have a max width, a switch on its
  own line is `sm:w-80`. Don't put a short field back in a half-page grid cell.
- **Keenan's screens show photos a quarter smaller** (2026-12-16): the order
  form and his order page carry `ppc-photos-75` (globals.css). The customer's
  and the factory's sheets don't, and stay full size.
- **Home/away captain patches are two designs**: `captainC/AQuantity` is the
  home set's and `captainAwayC/AQuantity` the away set's on a home/away order;
  read them through `captainCounts`. Priced in sets per design.
- **Socks have a design picture** (Keenan, 2026-11-26): asset role
  `sock_design`, an upload group under Sock Type whenever the order has
  socks — the same job `pant_design` does for the shells. Shown in Logos &
  Artwork on both sheets.
- **Pictures are two to a row** (2026-10-20) in the artwork galleries and the
  form's upload groups — still whole, scaled to their half.
- **Two note boxes, two readers.** `specialNotes` is on the customer's sheet
  AND the factory's; `factoryNotes` is on the factory's only. Don't merge them
  and don't put a factory-only note on `BuildSheet`.
- **Premier does not include stitched-on logos.** They're the $20-a-jersey
  add-on on any sublimated tier (`STITCHED_ON_SUBLIMATED_PER_JERSEY`); the
  Premier preset no longer ticks them (Keenan, 2026-10-15).
- **Customer update emails are offered, never sent, on a status change.** The
  panel on the order page asks first; only the approval receipt is automatic.
  Leaving the pre-production deposit gate in either direction counts as the
  deposit received (see `statusAfterApproval`).
- **"Payment received" is offered at every status, for all three payments.**
  Teams pay early — all of it during Design Talk happens (Keenan, 2026-10-16).
  The panel offers initial deposit, pre-production deposit (50%) and final
  payment as buttons whatever the status; the status only picks the default.
  The email's second line comes from `paymentReceivedNext(kind, status)`: an
  early payment says what it covers ("once the design is signed off, your
  order goes straight into production"), never a next step that isn't next.
- **"In production" can go out late** (Keenan, 2026-10-30). The email's
  card has a "Went into production" picker (Today, Yesterday, N days ago),
  defaulting from `productionDaysAgoOf` (production start, else the factory
  date). 1+ days reads "already in production … for N days now"
  (`productionDaysAgo` on UpdateMailInput / SendUpdateOptions, checked
  0–120 in `sendUpdateAction`). The quick edit's "Sent off to factory" takes
  a day (today by default, no future) and an already-stamped day can be
  changed there.
- **The customer's form locks by section, not all at once** (Keenan,
  2026-10-16). `openClientSections` in `data/logic.ts` is the one rule:
  before In Production everything ticked is open; from In Production the
  roster, logos and inspiration lock (`clientEditingLocked` — they're what's
  being made) but the personal details (contact + shipping address) stay open
  until Shipped (`clientDetailsLocked`), because production finishing before
  the address is in is normal. While anything is open the team page shows the
  form — never "your jerseys are done, everything's locked in" — with
  `detailsStillOpenMessage` on top: "check your shipping details" when what
  the form holds is complete (`contactComplete`), "we still need" when not.
  The details step starts from what we have (`contactOnFile` in
  `roster/[token]/load.ts`: their unaccepted details, else the order's). A
  stage page after production asks only for what the link still asks for
  (`pageAsks`), so an old `/details` email link respects an unticked box. A
  tab opened before production that posts
  the roster afterwards is refused with "reload", not trimmed
  (`submittableSections`, using the `sectionsShown` the form sends); both
  stores check again at the write (`assertSectionsOpen`). The roster/artwork
  upload routes still close at In Production (`link.locked`). The share
  sheet's reminder after production shows only while the order is missing
  the shipping details (`clientFormReminder`, `shippingDetailsMissing`).
- **The share sheet takes the shipping details itself** (Keenan, 2026-10-20).
  While the order is missing what the box needs — or the customer has sent
  details Keenan hasn't accepted (`pendingContact` on the view,
  `pendingContactOf`) — and it hasn't shipped, the Shipping & Contact section
  is a form (`ShippingDetailsForm`, `shareDetailsOpen`), whatever the team's
  form link is set to. `sendShippingDetails` stages it as a personal-details
  submission through `submitClientDetailsByShareToken`, which reuses the
  form's write (`submitClientRoster`) — never straight onto the order. The
  share token is the credential, as for sign-off; the roster token still
  never appears on the share sheet.
- **Dates never pass through a timezone.** `datePaid`, `approvedDate`,
  `estimatedFinishDate` are `YYYY-MM-DD` strings. Format with helpers in
  `src/lib/dates.ts`. Never `new Date(str)` a date-only string. The old app
  displayed every date one day early because of this.
- **The access code never reaches the browser.** Compared server-side in
  `src/lib/session.ts`. Browser only ever gets a signed httpOnly cookie. If you
  find yourself putting the code in client code, stop.
- **Never discard user input to enforce a soft rule.** Validation is two-tier
  (`saveOrder` in `src/app/orders/actions.ts`): blocking = would corrupt the
  record (bad date); warning = storable but flag it (duplicate invoice). One
  bad field must not throw away the rest of the autosave.
- **Public pages are built field-by-field, never by spreading the order.**
  `buildSheetOf` in `data/logic.ts` is the one deliberate list of build fields;
  `publicViewOf` (customer) and `factoryViewOf` (factory) each spread THAT and
  add only their own — so a new field on Order reaches no sheet by default, and
  a build detail added to `buildSheetOf` reaches both sheets, never one.

  The flip side, and it bit us: a field can sit in the view for months and be
  rendered by nothing. `specialNotes` did exactly that — collected on the form,
  carried into the view, shown on no page, so every note Keenan or a customer
  typed reached nobody. Notes are production instructions ("needs an A",
  "crest 10% larger"), not commentary, so they must be visible: order notes,
  captain-patch notes, the three artwork reference notes, and a Notes column on
  the roster table carrying both players' and spares' notes. Adding a field to
  the view is half the job — render it. **Both sheets render the build through
  `src/components/build-sheet.tsx`** (totals, build type, add-ons, roster,
  artwork, contact, notes) so they cannot drift; a section changed there
  changes for the team and the factory alike.
- **Business rules live in `data/logic.ts`, not in a store.** What gets logged,
  what a customer sees, what accepting a submission does. Both backends call
  it. Put a rule in one store and the two quietly stop agreeing.
- **Artwork is private.** Stored `fileUrl` is a bucket key, not a URL. Pages
  call `resolveFileUrl`/`resolveAll` (`src/lib/storage.ts`) to get a link that
  expires in an hour. Never persist a signed URL — it works in testing and is
  dead by the time a customer opens it. `ViewableAsset` is the display type.
- **File bytes never travel through a route handler when Supabase is on.**
  Vercel caps a serverless function's request body at ~4.5 MB and nothing
  raises it, so a large crest failed before any app code ran. The browser gets
  a signed upload URL (`createUploadUrl`) and PUTs straight to the bucket:
  `/api/upload/sign` for staff, `PATCH /api/public-upload/[token]` for
  customers. The old multipart POST survives only as the no-Supabase local
  path, which those endpoints announce with a 409. Don't "simplify" this back
  into a single upload route.
- **The customer confirmation email is best effort and SMTP-based.** `POST /api/intake`
  awaits `confirmEnquiry` (`src/lib/intake-confirm.ts`) after the Draft is saved;
  it composes from `src/lib/data/intake-mail.ts` (pure, tested) and sends through
  `src/lib/mail.ts` (nodemailer over SMTP, off until `SMTP_USER`/`SMTP_PASS` exist).
  It logs and never throws — a mailbox outage must not fail an enquiry. Don't
  fire-and-forget it: a serverless function can be frozen once the response is out.
- **Uploads carry a purpose.** `createUploadUrl`/`putFile` take `'artwork'` (default,
  the strict image/PDF/font list) or `'roster'` (spreadsheets, documents, photos too), and
  the customer endpoint reads it from the request. Don't widen the artwork list to let a
  spreadsheet through — that is what the purpose is for.
- **MAX_BYTES in storage.ts and the bucket's `file_size_limit` must match**
  (both 50 MB — migration `0003`). App limit higher than the bucket means the
  browser sends the whole file and Supabase rejects it at the very end.
- **Creating a record is never a GET.** New Order is a POST server action.
  It used to be a link to a route handler that created a draft, and Next
  prefetches links — so loading the list page spawned blank orders.

## Access model (as Keenan specified — don't second-guess it)

- Everything behind one shared access code. Anyone with it sees everything,
  including contact and shipping. There is no admin/staff split right now.
- `/share/<token>` and `/roster/<token>` are **public** — no code. Protected by
  a long random per-order token. The share page **deliberately shows** the
  customer's contact and shipping so they can check it.
- `/factory` is **the manufacturer's dashboard** (Keenan, 2026-11-25; plan:
  the "Factory Dashboard Plan" artifact). Behind the factory passcode
  (`FACTORY_ACCESS_CODE` / `factory-code.txt`, at least 8 characters and not
  the admin code, or the door stays shut — `factoryCodeProblem`), cookie
  `ppc_factory`, 30 days, realm-tagged so it can never pass as the admin
  cookie. Keenan's admin cookie opens it too; the factory cookie opens
  nothing else (`src/proxy.ts`). They type a name at the door (a label for
  Keenan, not an identity). Five wrong passcodes lock that device for 15
  minutes and thirty from anywhere shut the door to new sign-ins
  (`lib/factory/gate.ts`, state in `app_settings` row `factory-gate`); a
  locked-out device is refused before the code is compared. The per-job
  token links are retired: `/factory/<token>` only forwards to the job page.
  See "The factory's dashboard" below. Never money.
- Per-person login is deferred, not cancelled. `src/lib/auth.ts` is the one
  file that changes when it happens.

## Where things are

```
src/lib/types.ts          every entity + enum — start here
src/lib/constants.ts      statuses, sizes, add-on list, CSV columns (edit lists here)
src/lib/dates.ts          calendar-date helpers
src/lib/order-utils.ts    set scaffolding, totals reconciliation, tokens
src/lib/csv.ts            roster CSV export/import (round-trips)
src/lib/session.ts        access codes (admin + factory) + signed cookies
src/lib/keepers.ts        keeper jerseys — count, free numbers, common size (pure, tested)
src/lib/roster-versions.ts  Roster 1, 2… — which is in use, numbering, sign-off fingerprint (pure, tested)
src/lib/roster-import/    reading a roster file: read.ts (bytes → cells), ai.ts (the only API
                          caller), reconcile.ts, columns.ts, sizes.ts, build.ts (the checks),
                          team.ts (the team form's version), validate.ts (what Accept sends back)
src/components/roster-import/  the importer screen, the roster list, the order page's roster tools
src/components/file-preview.tsx  every uploaded picture, shown whole
src/components/build-sheet.tsx  the build sections both sheets render
src/lib/auth.ts           who-is-this + requireRole (placeholder for per-person)
src/lib/storage.ts        uploads -> private Supabase bucket, or public/uploads/ locally
src/lib/data/repository.ts  THE storage interface — every page goes through this
src/lib/data/logic.ts     store-agnostic rules, shared by both backends
src/lib/data/json-store.ts  local dev impl: data/db.json
src/lib/data/supabase-store.ts  hosted impl: Postgres via supabase-js
src/lib/data/index.ts     picks the impl from the environment
src/lib/supabase.ts       the service-role client. SERVER ONLY.
supabase/migrations/      the SQL schema, applied in order
scripts/migrate-to-supabase.mjs  one-off: local JSON -> Postgres + bucket
src/proxy.ts              the lock — blocks unauthenticated requests before render
src/app/orders/actions.ts every mutation. Server actions. Auth-checked.
src/app/orders/           list, detail, edit
src/app/queue/            production queue
src/app/share/[token]/    customer read-only view
src/app/factory/          the manufacturer's dashboard, job pages and door (factory passcode)
src/app/balance/          Keenan's factory balance: owed, paid, cost check, "I sent money"
src/app/finances/         Keenan's finances: every factory order + old orders, both sides of the money
src/lib/factory/          its rules: steps, change feed, job card + reminders, lockout
src/app/roster/[token]/   customer roster form (revisits + change logging)
src/app/sales/            cold calling: landing (upload, lists), contacts table, calling view
src/app/sales/actions.ts  every sales mutation — upload, log, edit, skip, delete
src/lib/data/sales-logic.ts  sales rules (queue, call state, validation) — pure, both stores use it
src/lib/sales/            columns (the sheet), import, export, script rules, phone, timezones
src/components/sales/     landing pieces + call-view/ (the one-contact-at-a-time screen)
scripts/build-call-template.mjs  regenerates public/templates/… and the test fixture
src/components/order-form/  the big form: index, fields, roster-table,
                            roster-tally, assets, additional-logos
```

## Rosters: versions, imports, sign-off

Decided by Keenan 2026-10-15. Design notes live in the file headers named here.

- **An order has rosters, not a roster.** Roster 1, Roster 2… (`Order.rosters`,
  `RosterEntry.rosterId`); exactly one is in use (`activeRosterId`). The share
  sheet, the factory sheet, the totals, the tally and every CSV read only the
  roster in use (`activeRows`, applied inside both stores). Every accepted import
  and every accepted team submission becomes its OWN new roster and goes in use;
  nothing is merged and the previous roster is kept until Keenan deletes it. The
  one in use can't be deleted. Numbers are never reused: `rosterNumbersUsed`
  keeps a deleted Roster 3 retired.
- **The roster table saves into the roster the page loaded, and only that one.**
  `saveRoster(orderId, rows, rosterId)` → `replaceRoster` refuses if another
  roster went in use meanwhile ("Reload the page"), rather than writing one
  roster's rows into another. The form reloads after any switch or import.
- **Importing a file (Keenan's importer, and the team's form):**
  READ — CSV, Excel, a Word table, a web page saved as .xls are read by code,
  cell for cell; the AI never retypes a spreadsheet cell. A PDF, a photo or a
  document with no table is transcribed by AI TWICE, independently (by rows,
  then by columns) and `reconcile` compares them cell by cell: agreement is
  kept, any difference becomes a question showing both readings. No two
  readings with the same shape → nothing is filled in.
  MAP — each column needs its heading rules and the AI to agree, or a person
  picks. A bare "Size" column is always asked (jersey/sock/pant is exactly the
  mix-up this exists to stop), except the one size column on a jerseys-only order.
  CHECK — `buildImport` is deterministic and runs again on the server at Accept
  (`acceptRosterImport`, after `cleanAnalysis`/`cleanDecisions`); it refuses
  while anything is open. Sizes go through the fixed table in `sizes.ts`; a
  bare S/M/L (youth or adult?), a goalie with no goalie cut, a number size are
  questions, never guesses. Suggestions are shown, never applied.
- **The AI.** `ai.ts` is the only file that calls the API: plain `fetch`,
  forced tool use, temperature 0, file content treated as data (the system
  prompt says so). A model that refuses a forced `tool_choice` or a
  `temperature` (a 400 naming it) gets the call again without it — tool
  choice `auto` plus "answer only by calling the tool"; no tool call is still
  an empty reading. What a model refused is remembered per process. `ANTHROPIC_API_KEY` is server-only — never `NEXT_PUBLIC_`.
  `ROSTER_AI_MODEL` overrides the model (default `claude-opus-5-5`);
  `ANTHROPIC_WORKSPACE_ID` (optional) sends the `anthropic-workspace-id`
  header that a key tied to a person, not a workspace, needs;
  `ANTHROPIC_BASE_URL` is the standard endpoint override. Without a key,
  spreadsheets still import on the heading rules alone (more questions), and a
  PDF or photo says it needs the AI. The order context sent with a file is
  counts only (`aiContextOf`) — no money, no contact details.
- **Two read routes, both `maxDuration = 60`** (read.ts keeps a time budget
  inside that): `/api/orders/[id]/roster-read` (staff) and
  `/api/roster-read/[token]` (public: the roster token, link on and not locked
  — the roster locks at In Production even though the details don't,
  `ROSTER_READS_PER_DAY` per order, bytes only — a public caller can never
  point the server at a stored file). Photos are shrunk in the browser for
  READING only (`readableCopy`); the file kept is the original.
- **The team's form converts their file into rows for them to check.** Only
  three things are asked first (an uncertain column, which part of a full name,
  youth or adult letters); everything else uncertain is left blank and marked
  on the row. The submission records `convertedFrom`. The form starts from the
  roster in use when they have no submission waiting, because what they send
  becomes the roster.
- **Sign-off needs a roster, and its own tick.** No rows → no Approve button.
  The roster box (`ROSTER_VERIFICATION_STATEMENT`) is separate from the terms
  box and checked again on the server; `ApprovalRecord.roster` keeps which
  roster, how many players and a fingerprint, and the order page warns when
  the roster in use no longer matches what they checked
  (`rosterChangedSinceSignOff`).

## Pictures are shown whole

Keenan, 2026-10-15: no photo is ever shrunk into a thumbnail you have to click
to see all of it. Every uploaded picture renders through `FilePreview` (or the
gallery tile, same rule): the whole image, its own proportions, as wide as it
really is up to the width of its space — scaled down to fit, never cropped,
never boxed, never blown up. No `object-cover` on a photo. Non-image files (AI,
EPS, PDF) keep their format badge. Galleries and upload groups lay them out two
to a row (2026-10-20: full-width ones were far too big), the next pair below.

**Photos can be turned** (Keenan, 2026-11-03). ⟲ ⟳ under every photo in the
form's upload groups, the logo blocks, the finished photos and the gallery on
Keenan's order page (`rotatable` — never on a shared sheet). It turns the
PICTURE, not the display: `rotate-image.ts` redraws it a quarter turn in the
browser (EXIF orientation applied first), `uploadFile` stores the copy, and
`rotateAssetFile` → `repo.replaceAssetFile` points the same asset (same id,
role, slot, name) at it and logs `asset_rotated`. So the emailed attachment,
the factory's download and the customer's sheet all get it the right way up.
JPEG/PNG/WebP only; a vector or PDF shows no buttons. Inside the order form
the turned asset goes back into the form's state through `AssetSwapContext`.

**Notes pinned on the sheets** (Keenan, 2026-11-09). The team's sheet
(`/share`) and the factory's (`/factory`) have a 💬 Comment button
(`components/sheet-notes.tsx`): click anything — a photo, a word, a roster
row, a field — and leave a note; highlighted words are quoted. What a click
pins to comes from `data-note-key`/`data-note-label` marks (Section, Field
and Stat in ui.tsx; in build-sheet.tsx the set cards, tier badge, every
add-on and branding chip, the "not included" lines, notes, roster and spare
rows; artwork tiles). ONE outline at a time (2026-11-26): hover outlines the
nearest marked thing — the same one a click pins to — so a picture inside a
tile outlines the tile, never a second box inside it. Anything new shown on
a sheet needs a mark or it can only be commented on as its whole section. Notes are
APPEND-ONLY HISTORY ENTRIES (`page_note`, archive = `page_note_archived` /
`page_note_restored`), never a field on the order — the order row is
read-modify-written by autosave and accept, and a note written onto it at
the same moment would be lost. Rules and caps in `lib/page-notes.ts`; the
writes are `addTeamNote` (share token is the credential) and
`addFactoryNote` (token + factory or admin cookie) in
`app/sheet-notes-actions.ts`. Each new note emails Keenan
(`note-notify.ts`, `NOTES_EMAIL` or info@). Each sheet sees only its own
notes; Keenan sees both on the order page (`#sheet-notes`, Archive / Bring
back) and a 💬 count on the board card. Notes never change the order.

**A note gets a proposal, and Keenan approves it** (2026-12-02;
`lib/note-proposals.ts` pure + tested, `lib/note-ai.ts`, `app/orders/note-actions.ts`).
Right after a note is saved (`after()` — the sender never waits) the AI
reads it with the build and roster and stores a PROPOSAL as history
(`page_note_proposal`, `field` = note id): the note rewritten as one clear
line for the sheets + the section it goes in, and/or direct changes (a
roster row's name, number, size or note; an order field on the
`PROPOSABLE_FIELDS` allowlist), and a question when it's unsure. The AI
decides nothing: `cleanProposal` keeps only allowlisted fields, rows that
exist and values a field can hold — when stored AND again at approval — so no
wording in a note can reach money, status, dates, tokens, quantities or the
sign-off. The AI is sent no money, no contact or shipping values, no tokens
(`noteContextOf`). Keenan's inbox (`sheet-notes-inbox.tsx`, tabs Open /
Approved / Archived) shows the suggestion; he can edit the line, untick a
change, DISPUTE (his words go back to the AI, which proposes again), write
it himself with no AI, or APPROVE. `approveSheetNote` is the only thing that
changes anything: roster via `replaceRoster`, fields via `updateOrder`, and
the line appended to `Order.approvedNotes` (one per note; shown at the top of
its section on BOTH sheets through `sheetComments`; the factory's feed says
"Instructions on the sheet changed"). The approval is `page_note_approved`
with the outcome (the line, each change before → after) — the Approved tab.
The first approval stands. Sheets get notes through `noteForSheet`, which
strips the proposal and outcome: a customer sees only "Approved by
Powerplay ✓". Never put `approvedNotes` in `EDITABLE`.

**Nothing is deleted — it's archived, with the time** (Keenan, 2026-12-03).
- A NOTE's Archive opens a pop-up: "I made the change" or "I ignored it"
  (`ArchiveReason`, on the `page_note_archived` entry's `toValue`). The
  Archived tab shows when and which. For notes that are a reminder to
  Keenan, not something for the sheets. The sheet that sent it is told
  neither (`noteForSheet`).
- A team SUBMISSION has Archive (with a confirm) at any state:
  `archivedAt` on `ClientRosterSubmission`, `setSubmissionArchived` in both
  stores, logged `submission_archived` / `_restored`. It leaves Keenan's
  lists for an "archived" fold, can be brought back, and the team is told
  nothing (unlike Decline). `isPendingSubmission` (logic.ts) is THE rule for
  "waiting": not accepted, not declined, not archived — accept and decline
  refuse anything else, and the team's form never starts from an archived one.
- A ROSTER has Archive instead of Delete (`RosterVersion.archivedAt`,
  `planArchiveRoster`, `setRosterArchived`): one write to the order's list,
  no roster row touched. The roster in use can't be archived; putting an
  archived one in use brings it back. `deleteRoster` is still in the stores
  but no screen calls it — don't add a Delete button back.
Confirms use `components/confirm-dialog.tsx`.

**An order can be archived from the board's quick menu** (2026-12-10):
`Order.archivedAt`, `setOrderArchived`, a confirm first. It hides the card
from the board and the production queue and NOTHING else — the order page,
its links, Finances, the factory's dashboard and the factory balance all
still have it (the board's factory strip and approvals read `everything`,
not the filtered `all`). `/orders?archived=1` lists them; the quick menu
there says "Bring back to the board". The board's own money panels leave
archived orders out.

**The quick menu shows the order's picture** (2026-12-17): `QuickPhoto` in
order-quick-edit.tsx — the design references (one per set), whole, capped at
26rem tall; Home / Away buttons or a click on the picture flips. Loaded when
the menu opens (`quickOrderPhotos`), never carried on the board's cards.

**The quick menu, 2026-12-17** (wider: `max-w-5xl`). LINKS: the customer's
sheet, the team's form and the factory's job page, each with Copy / Open
(`QuickLinks`), and "Change what the links ask for" — a pop-up ON TOP of the
menu (`LinkSettings`, z-70) with the form's switch + sections
(`ClientLinkConfig`) and the sign-off switch; saved on its own Save.
PAYMENTS are three equal boxes left to right with arrows, kept in order by
`withPayment` (payments.ts): ticking one ticks the ones before it (orders
with no initial deposit just tick the next), unticking one unticks the ones
after — the Finances boxes use the same rule. DATES have a ✎ each
(`DateRow`; not Created or Signed off) that saves that one field.
DATES THAT FOLLOW (`stampCompletion` in logic.ts, both stores): production
start = the day AFTER `sentToFactoryAt`, set again whenever that day is set
or changed; production finished = the day the order crosses to Shipped, only
when blank. A date sent in the same save always wins.

**Several email addresses on one order** (2026-12-10): `Order.extraEmails`
beside `contactEmail`; `recipientsOf` is the list, `recipientOf` the To
line. The send panel (`Recipients` in send-update-panel.tsx) shows each with
a tick box and links / unlinks addresses (`setOrderExtraEmails`,
`cleanExtraEmails`). A send goes to the ticked ones — `pickRecipients`
keeps only addresses linked to the order, so the browser can't add one.
Automatic emails (sign-off receipt, finished photos) go to all of them.
Never on a sheet.

**Comment mode on a phone** (2026-12-02): tap → the thing is outlined with a
broken line (`ppc-note-selected`) and the note box is a strip fixed to the
bottom of the screen, not a box on the sheet. The textarea is 16px there and
isn't auto-focused — iOS zooms the page into any smaller field.

**Submissions can be declined** (2026-11-09): Decline (optional reason) on a
waiting submission sets `declinedAt`/`declineReason`; nothing reaches the
order, accept refuses it, the team's form starts from the order again and
shows the reason (`DeclinedNote`). Pending means `!acceptedAt && !declinedAt`.

**Searching the board only picks the cards** (2026-12-23). The page reads
EVERY order and filters in the page (`found`, `matchesSearch`): the money
panels, stage counts and factory strip are always the whole board's — the
search used to go into the read, so one match became "Total sales". A search
looks through every stage: drafts, completed (any date) and archived all
show, whatever the switches say.

**The board sorts** (`?sort=`): by stage (default), due soonest, biggest
order, highest value, newest, oldest, recently updated, open notes. Enquiries
and a pinned stage still lift to the top within any sort.

**Sizes never say "Senior"** — pages, the roster CSV (every route; `storedSize` puts it back on import), the change log, the importer's choices (2026-12-14). An old bare "Senior" sock size reads "Adult". On any page: `sizeLabel` (constants.ts) on every
size shown — sheets, roster tables, breakdown, spares, keepers, the team's
dropdowns. Display only; stored values keep "Senior XL".

**The form saves only what it changed** (2026-11-12). `flush` diffs the draft
against `savedRef` (what the server has as far as this page knows) and sends
just those fields — never the whole draft, which is loaded once and goes
stale: a customer's sign-off, a server-stamped `completedAt`, or a quick-edit
change made while the form was open used to be written back over. `orderMode`,
`numberOfSets` and `sets` always travel together (the server rebuilds sets
from them). The dirty flags clear BEFORE the save goes out, so a keystroke
during a save gets its own; a failed save keeps them set and Done stays put.
The signed-order prompt gates the first press/keystroke on any control in the
form (`gateInteraction`), not `set` — mutators that bypassed `set` saved
silently. Number boxes don't commit while emptied (clearing "3" to type "4"
in Number of Sets used to drop set 2 on). Order value takes cents
(`MoneyInput`). Uploads take the first free slot (`firstFreeSlot`). Logo
renames update in place (`updateAssetText`). Team submissions accept only
files in our own storage (`STORED_FILE`). The bundle is per full kit, by
people (home/away = one squad).

**Phones**: the header must fit 390px or EVERY page zooms out — short labels
on small screens (Queue, ⚙). The editor's phone jump menu sits above the
sections (`flex-col lg:flex-row`), never beside them. Check new pages at 390px.

**Speed rules** (2026-11-18 pass):
- Never `repo.getOrder` in a loop. The board gets every roster in one query
  (`repo.rostersForOrders`); a page that needs only the order row uses
  `repo.getOrderRow`. Independent reads go in one `Promise.all`.
- Don't hand a client component a whole `Order`: `approvalRecord.signatureDataUrl`
  is an inline image, and the board was shipping every signature to the browser.
- Autosave and per-click actions (`saveOrder`, `saveRoster`, asset add/remove/
  rename/rotate, call logging) do NOT `revalidatePath`: in Next 16 that
  re-renders the current page inside every action response. The form calls
  `revalidateOrder(id)` once on Done; elsewhere it's one `router.refresh()`.
- Signed file links are cached in memory (`storage.ts`) and reused while 15+
  minutes remain, so images aren't re-downloaded after every refresh.
- Every admin route has a `loading.tsx` skeleton — add one with a new route.
  (A `notFound()` under one streams after a 200.)
- The React Compiler is on (`reactCompiler: true`, `babel-plugin-react-compiler`).
  try/finally and throw inside a component make it bail out: put that logic in
  a helper outside the component (`messageIfThrown` in order-form/assets.tsx).
- The roster table renders ONE layout (`useIsDesktop`), not both hidden by CSS.
- No `backdrop-blur` on sticky bars.

## The factory's dashboard

`src/lib/factory/*` (pure, tested in `tests/factory/`), pages in
`src/app/factory/`, Keenan's side in `components/factory/admin-panel.tsx`.

- **Which orders:** only `isFactoryJob` — sent to the factory, or In
  Production and beyond; never a draft, a design in progress or a deleted
  order. EVERY factory read and action checks it (`loadFactoryJob`,
  `jobFor`); an order id alone opens nothing (404, same as no such order).
- **What leaves:** a `FactoryJobCard` (`board.ts`, built field by field) or
  the existing `FactoryOrderView`. No price, no customer payments.
  "What's new from Powerplay" is built from the change log through the
  `FACTORY_FIELDS` ALLOWLIST (`changes.ts`): a field not listed there is
  never described to the factory, so a money field or a field added later
  says nothing until someone lists it.
- **The factory never writes the order row.** Step moves, the finish date,
  "opened the job" and Keenan's approvals are append-only history entries
  (`factory_step`, `factory_step_requested`, `factory_step_approved` /
  `_declined`, `factory_finish_date`, `factory_seen`, `factory_ack`);
  `factoryStateOf(history)` works the state out. Same reason as the sheet
  notes: nothing they do can collide with autosave or overwrite a field.
- **Steps:** Received, Prepping, In production, Almost finished, Completed,
  Shipped. Every move emails Keenan (`notify.ts`) and shows on his board
  (🏭 badge) and order page (`#factory`). Completed and Shipped are REQUESTS:
  the job reaches them only when Keenan presses Approve, which is also the
  only thing that changes the order — `orderPatchOnApproval`: Completed →
  production finished + (from In Production) Waiting for Final Approval;
  Shipped → tracking number + Shipped. Never backwards, never a blank over
  a tracking number. An approval names its request id, so approving twice
  or approving a withdrawn request does nothing.
- **Finishing a job = submitting photos** (Keenan, 2026-12-10;
  `lib/final-photos.ts` pure + `tests/factory/final-photos.test.ts`).
  Completed is NOT tapped any more (`setFactoryStep('completed')` refuses;
  only Shipped is in `GATED_STEPS`). The job page's Finished photos panel
  (`components/factory/photos.tsx`) has a slot for each garment on the order
  — per set: jersey front, jersey back, socks, pant shells, only what that
  set has (`photoSlotsOf`). A REVERSIBLE set's jersey gets four (side 1 and
  side 2, front and back each; keys `jersey_front/back` + `jersey2_front/back`),
  by each set's own jersey type. A photo is a `finished_photo` asset whose
  `groupId` is the slot key, uploaded through
  `api/factory/jobs/[id]/upload` (factory cookie, that job only, images
  only) and attached by `attachFactoryPhoto` (slot must be one the order asks
  for; file must be in our storage). Any slot can be marked "not needed".
  SUBMIT PHOTOS (`submitFactoryPhotos`, after a "these go straight to the
  customer" confirm) is the ONE factory action that changes the order, and
  only through `orderPatchOnApproval` (production finished; In Production →
  Waiting for Final Approval). It then emails the customer AUTOMATICALLY —
  the only email besides the sign-off receipt that goes without Keenan
  pressing Send (`final-photos-mail.ts`; photos + a link to their sheet; no
  price, no payment ask, no date) — and tells Keenan. No customer email on
  the order → nothing is sent and Keenan is told to send the link himself.
  THE CUSTOMER answers on `/share/<token>#finished`: approve, or "something
  looks wrong" + a note (`answerFinalPhotos`; names the current submission;
  first answer stands). Photos uploaded but not yet submitted are NOT in
  `publicViewOf`. A flag reopens the slots so the factory can replace and
  send again (a new submission voids the old answer).
  SHIPPED is refused until `canShip`: the customer approved, or Keenan
  pressed "Let the factory ship without their approval" on the order page
  (`setShipReleased`). Shipped also needs a tracking number OR the "I'll add
  it later" tick; with the tick, a banner stays on the factory's dashboard
  and job page (`card.trackingMissing`, jump to `#tracking`) until
  `setFactoryTracking` supplies it. Shipped still needs Keenan's Approve.
  All of it is append-only history (`final_*` actions) except the photos
  themselves and that one order patch.
- **A "What's new" line can be archived** (Keenan, 2026-12-11) by the
  factory or by Keenan, on the dashboard and on the job page
  (`FeedArchiveButton`, `setFeedArchived`): history entries
  `factory_feed_archived` / `factory_feed_restored` with `field` = the
  line's entry id. `changesFor` marks them; the card carries `changes`
  (live) and `archivedChanges` (the Archived fold: who, when, Bring back).
  An archived line is never "new". Never deleted. To do lines are NOT
  archivable — they're worked out from the job.
- **Reminders ("To do")** are derived from the job (`remindersFor`), never
  stored. An order Powerplay already moved past production counts as
  finished whatever the factory's steps say.
- **Wording** lives in `lib/factory/text.ts` so Mandarin can be added later.
- **The factory balance** (Keenan, 2026-11-26; `lib/factory/money.ts`, pure,
  `tests/factory/money.test.ts`). THE ONLY MONEY THE FACTORY SEES IS ITS OWN:
  its cost for a job, what Powerplay sent, what's owed — `card.money`
  (`JobMoney`) on the `FactoryJobCard`, USD only. Never a customer price,
  never profit, never the cost check. Stored as history like every factory
  move, in whole CENTS: `factory_cost` and `factory_shipping` (the factory's,
  `setFactoryCost`; one total per job plus an "extra shipping" box — shipping
  is otherwise included; a change logs before → after and emails Keenan),
  `factory_payment` / `factory_payment_void` (per-job payments from before
  the one pot — see Finances; still counted, no longer written). Due rule (`jobMoneyOf`): HALF the total
  (rounded up) while the job is being made, ALL of it once Completed or
  Shipped is APPROVED (a waiting request doesn't count) or Powerplay has the
  order past production; less what's paid. A payment to "the whole balance"
  covers what's due first, oldest job first, then the rest
  (`allocatePayment`), written as one entry per job; more than everything
  outstanding is refused; a named job takes any amount (paying ahead shows
  as credit). The factory is told of payments through "What's new"
  (`describeChange`).
  KEENAN'S SIDE is `lib/factory/balance.ts` + `/balance` (admin code; not
  under `/factory`, so the factory cookie can't open it), the order page's
  `#factory` section and a strip on the board: the cost check
  (`expectedCostOf` × `AppSettings.factoryRates`, spares and keeper jerseys
  included, extra shipping excluded; a flag at `factoryFlagAt` USD either
  way; items with no rate are listed and left out — then only a cost BELOW
  the priced part can flag), profit (`profitOf`, needs `usdToCad`), and the
  USD/CAD switch (`CurrencySwitch`: instant — the page renders every
  amount in both currencies and the switch flips `data-cur`; the choice is
  kept in the `ppc_cur` cookie and the rate can be typed right there). The
  factory's pages are USD always and never read that cookie. Rates, flag
  amount and exchange rate are also in Settings. A test walks `src/app/factory` and fails if anything there
  imports `balance.ts`, pricing, or the check.
- **Not built yet (the plan's later steps):** the click-to-outline question
  with a saved picture and replies; a note on every selection with "push to
  customer"; photo upload and the "email it to the factory too" button.

## Finances (Keenan only)

`/finances` (Keenan, 2026-12-04) — money and only money. `lib/finance.ts`
(pure, `tests/finance/`), `lib/finance-load.ts` (server, admin pages only),
`app/finances/`, `components/finance-table.tsx`, CSV at `/api/finances.csv`.

- **Which orders:** every `isFactoryJob` order (sent to the factory, in
  production, through completed) plus the OLD ORDERS typed in by hand.
- **One line an order, two currencies never summed together.** Customer side
  in CAD: invoice total = `orderValueOf` (before tax and portal fees), paid =
  `Order.customerPaid` (dollars, typed here; null = not typed → falls back to
  "paid in full" from the payment ticks, and a deposit tick is NOT an amount),
  owes = the difference. Factory side in USD cents: the same `JobMoney` the
  factory balance uses. Profit in CAD needs `usdToCad`. Totals say what's
  missing (no price / payments not entered / no cost) so a total is never
  read as complete.
- **Edit on a line** saves only the boxes that changed (`saveFinanceOrder`):
  invoice and customer-paid through `updateOrder`; the factory's cost as a
  `factory_cost` / `factory_shipping` history entry marked `POWERPLAY_COST`
  — either Keenan or the factory can set it, the latest wins. A cost typed
  here is QUIET: the number changes on the factory's side, nothing announces it.
- **Check price** (Keenan, 2026-12-11): the button under each cost opens the
  standard price line by line (`standardPriceOf` = `expectedCostOf` × the
  rates in Settings) beside the cost. Two ways to put his number in
  (`setCostFromCheck`): DISPUTE (`POWERPLAY_DISPUTE`; only when the factory
  has entered a cost) — the factory gets a notice on the job's cost box with
  both numbers, a To do reminder and a "What's new" line, until it enters
  its cost again; or QUIET (`POWERPLAY_COST`) — told nothing. What the
  factory entered is never lost: `JobMoney.factorySaid` / `costFrom` /
  `disputed` come from the history, and the line shows "factory said $X".
  A price with an item that has no rate is "part only": never flagged as
  over, never prefilled. "Fill in the standard price on N orders with no
  cost" (`fillStandardCosts`) is the first pass over the books — only orders
  with no cost at all and every item priced, quiet. The breakdown itself
  never reaches the factory (factory files must not import the check).
  A dispute takes a "Why" (`ChangeLogEntry.reason`, shown to the factory on
  the cost box and in What's new). Third choice, KEEP IT HOW IT IS
  (`POWERPLAY_KEEP`): not a cost — nothing changes and the factory is told
  nothing; it only clears the flag (`JobMoney.kept`) until the cost changes.
- **Paid ticks** (Keenan, 2026-12-11). FACTORY side: the Paid button on each
  line is his own tick (`marks` in the `finance-ledger` row, `PaidMark` in
  pool.ts, `setFactoryPaidMark`). Ticked paid = paid in full, taken out of
  the pot first; ticked not paid = the pot passes it by; "auto" removes the
  tick and the pot decides again. Ticked for more than was entered as sent
  is allowed and reported (`pool.short`). Selecting lines offers "Tick these
  paid / not paid" and "I sent money for these…" (records the payment AND
  ticks them). `healLedger` carries the marks — keep it that way.
  CUSTOMER side: three boxes per line (Dep / 50% / Final) = the order's
  `paymentsReceived`, the same ticks as the board's quick menu
  (`setCustomerPayment`).
- **The price list is a setting** (Keenan, 2026-12-17): `AppSettings.salePrices`
  (`SalePrices`, CAD; starts from `DEFAULT_SALE_PRICES`, healed by
  `healSalePrices` — a price is never blank, an emptied box goes back to the
  standard). Settings → "Sale prices" (`SALE_PRICE_GROUPS`). `lib/pricing.ts`
  holds the RULES and no number: `listPrice(order, prices)` and
  `orderValueOf(order, prices)` REQUIRE the prices, so a new caller can't
  quietly price at the defaults — pass `settings.salePrices` (the board,
  order page, order form, quick menu, Finances and the factory balance all
  do). Prices are read live: changing one re-prices every order without a
  hand-set `orderValue`, old ones included. Money — on no sheet.
- **Old orders** (`LedgerOrder`) live in `app_settings` row `finance-ledger`
  (`getFinanceLedger` / `saveFinanceLedger`, healed by `healLedger`) — NOT in
  the orders table, so they are never on the board, the queue or the factory's
  dashboard, and not in `/balance` (that page is the balance the factory also
  sees). Totals only: invoice, customer paid, factory cost, paid to factory.
  Archive, never delete. Showing them to the factory is a later decision.
- **Payments to the factory are ONE POT** (Keenan, 2026-12-05;
  `lib/factory/pool.ts` pure + `tests/factory/pool.test.ts`, loader in
  `pool-load.ts`). He sends a chunk, not a wire per order. "I sent money"
  (`recordPoolPayment`: amount, the day sent — back-datable — and a note)
  appends to `payments` in the `finance-ledger` row; nothing is pinned to a
  job. Every read lays the pot against ALL jobs — factory orders by
  `orderDay`, and the old orders — OLDEST FIRST, each filled completely
  before the next (`sharePot`); a job with no cost takes nothing, and when a
  cost is added or changed the same money re-settles. Beyond every cost =
  "paid ahead". Each job's share is passed into `jobCardOf(..., potShare)` /
  `jobMoneyOf(..., potShare)`, so the Finances tab, `/balance`, the board
  strip, the order page AND the factory's dashboard all show the same paid
  and owed. Undo voids a payment (`voidedAt`; kept, can be put back).
  Any amount is accepted. `healLedger` carries the payments, so saving an old
  order can't drop them — keep it that way. The factory's pages read the
  ledger ONLY through `pool.ts` (payments, and each old order's date and
  cost — never its name or customer money) and list the payments ("Payments
  from Powerplay"). Payments recorded per job before this (`factory_payment`
  history) still count on that job, ahead of the pot; the per-job
  "I sent money" forms and `allocatePayment`'s use are gone.
- **Tick lines to add them up**: a checkbox per line (shift-click for a
  range, the header box for all) and a bar at the bottom with the selected
  lines' totals (`totalsOf`) and what they leave out.
- `customerPaid` is MONEY: on no sheet (leak test), and a test fails if
  anything under `/factory`, `/share` or `/roster` imports the finance code.
- The header is at its limit on a phone: Finances is "$" and Lock is a
  padlock there. Adding a nav item means re-measuring at 390px.

## Conventions

- **Statuses group into three buckets** (`constants.ts`): `UNFINALIZED_STATUSES`
  (incomplete, draft), `ACTIVE_STATUSES` (waiting for payment / approval, in
  production, shipped), and completed. `OPEN_STATUSES` is the first two — what
  the production queue schedules. The order board shows ACTIVE by default and
  puts the other two behind switches that say how many they hide. Use these
  constants, never a hand-written list: the queue had one, `waiting_for_approval`
  was added later and nobody updated it, and every order awaiting a signature
  silently vanished from the schedule.
- **Enquiries button on the board** (Keenan, 2026-10-26): `?enquiries=1`
  brings every open website enquiry (`source === 'website'` or an `enquiry`)
  to the top, drafts included even though the board hides drafts. An
  enquiry's card has three buttons — Enquiry (the order page at `#enquiry`,
  what the team wrote on the site), Edit, Order Sheet.
- **Delete from the board takes three presses** (Keenan, 2026-10-28). The
  quick-edit dialog (double-click a card) has a Delete button that counts
  down — "Press 2 more times", "Press once more" — and resets on any other
  click in the dialog or after four seconds. The third press calls
  `deleteOrder` (soft delete, same as the order page). No confirm dialog;
  the three presses are the confirmation.
- **Urgency colour is only for live jobs.** A draft with an old finish date is
  not late — nothing is owed on it. Red on a card that doesn't need action
  teaches you to ignore red on the ones that do.
- Every mutation is a server action in `actions.ts`, calls `requireRole` first,
  goes through `repo`, then `revalidatePath`. Don't call the store from pages.
- **`EDITABLE` in `orders/actions.ts` is an allowlist — add every new form
  field to it in the same commit.** A field missing from it type-checks, renders,
  updates on screen and is dropped on the way to the database, so the control
  looks like it does nothing. That's how the approval toggle, the production
  dates and the spare-jersey list all shipped unsaveable. New date fields go in
  `DATE_FIELDS` too, or a blank input stores `''` and the generated column
  rejects the row. `approvalRecord` is deliberately excluded: only the
  customer's sign-off writes it, so a signature can't be edited afterwards.
- The order form autosaves ~1s after typing. New Order creates a draft row
  first (`/orders/new` route handler) so the form always has a URL.
- Roster columns are **mode-aware**: home/away → four tick boxes per player
  (homeJersey/awayJersey/homeSocks/awaySocks); otherwise → quantity fields.
  `buildTallies` in `roster-tally.tsx` shows the live count vs set quantities.
- Sizes are controlled lists (`JERSEY_SIZES` etc.). Goalie and sock-only are
  flags on the row, not strings in the size field.
- **`<a download>` is ignored cross-origin — use `asDownload`** (`lib/download.ts`).
  Artwork is served from Supabase signed URLs, a different origin, so the bare
  attribute silently opens the file in a tab instead of saving it. Supabase
  honours a `?download=<name>` parameter on a signed URL and answers with
  `Content-Disposition: attachment`; `asDownload` adds it, and leaves local
  paths (same-origin, attribute works) and foreign URLs alone. `downloadName`
  builds the filename from the team and the role, because the stored ones are
  hashes like `dcaadcd01_Screenshot....png` and six of those in a folder are
  indistinguishable. Every artwork tile has a download; a tile with both a
  placement photo and a print-ready file offers each separately.
- **Roster markers are spelled out, never abbreviated.** `GoalieBadge` and
  `CaptaincyBadge` (`components/captaincy.tsx`) print "Goalie", "Captain" and
  "Alternate" — a bare G or A means nothing to the parent checking their kid's
  row. `RosterEntry.captaincy` / `SubmittedPlayer.captaincy` is `'' | 'C' | 'A'`,
  set by `CaptaincyPicker` on both the client form and the admin roster table,
  hidden on a sock-only row (no jersey, no letter), carried through
  `acceptSubmission`, diffed into the change log, and round-tripped in the CSV
  as the `Letter` column. Old rows have no such field, so `healRosterEntry`
  fills it in on load in both stores.
- **Totals are the entered quantities plus extras. The roster NEVER supplies a
  number** (`computeTotals`). No conditions, no fallbacks — two earlier
  versions each allowed one and each was wrong. The roster is only compared,
  and disagreements surface via `mismatchDetail`.

  **There is no separate "number of players" field.** `playersTotal` was
  removed: a second number meaning the same thing as the jersey count, kept in
  step by hand, which drifted. Roster slots derive from the largest single set
  (`rosterSlotCount`) — every set dresses the same squad, so home/away is 20
  players and 40 jerseys, never 40 slots.

  The bug that settled the totals rule: an order for 16 jerseys and no socks reported 16
  pairs of socks, because a declared `0` was read as "not filled in yet" and
  fell back to the roster, where every blank row defaulted to
  `socksPerPlayer: 1`. **Zero is an answer, not an absence** — and
  `blankRosterEntry` now takes what the order includes so a row can't claim a
  garment that isn't on it. Zeros are dropped from the UI rather than printed
  (`Stat hideWhenZero`).
- Artwork is `OrderAsset` rows with a `role` and `slot` — not numbered columns.
  Additional logos are grouped by `groupId` (label + notes + up to 2 files).
- Web Crypto (`globalThis.crypto`), not `node:crypto`, in anything a client
  component might import. `order-utils.ts` was bitten by this.
- JSON store state is on `globalThis` — Next bundles routes separately and a
  module-level cache went stale between them.

## Tests

Playwright scripts, not committed — they live in the Cowork build session.
Two suites: the non-negotiables above (the lock, no money, calendar dates,
two-tier validation, public pages) and the current feature set (add-on
filtering by jersey type, pants section, laces photos, Numbers & Names, client
form revisits and change logging).

Run against `npm run build && npm run start` — `next start` serves the last
build, so rebuild first or you'll test the previous version and not know it.
Reset the data from a pristine snapshot before each run; the suites mutate
state and stacked runs give false failures.

Gotchas worth knowing before writing more: sections are `#sec-<id>`; a choice
button's active state is `text-ppc-gold`, since `border-ppc-gold` also appears
in inactive hover classes; React omits `type="text"`, so `input[type="text"]`
matches nothing — select by placeholder. Pick orders with `!o.deletedAt`,
because soft-deleted rows are still in the file and 404 on every page.

## Database notes

Every table stores its entity as JSONB in a `data` column; the few fields the
app filters on are Postgres GENERATED columns over that JSON, and indexed. So
there is no snake_case mapping layer and no migration to add an add-on. See the
header of `supabase/migrations/0001_init.sql` for why.

RLS is on everywhere with no policies — the publishable key can read nothing.
The app uses the service role key server-side. Authorization is the access code
and the per-order tokens, in app code.

supabase-js has no transactions. `replaceRoster` and `acceptSubmission` are
ordered so a failure part-way leaves duplicates (visible, deletable) rather
than missing data. Read the comments there before reordering anything.

## Sales — cold calling

Design: `docs/superpowers/specs/2026-09-06-sales-cold-calling-design.md`,
follow-ups (wide layout, finish dialog, jersey manager, contact page, sessions):
`docs/superpowers/specs/2026-09-07-sales-follow-ups-design.md`,
master lists (named lists, repeat uploads, duplicate matching):
`docs/superpowers/specs/2026-09-08-sales-master-lists-design.md`.

- **A list is a name; uploads add to it.** One list per kind of team (beer
  league, youth, …). `createCallList(name)` makes an empty list;
  `uploadIntoList` appends a sheet, as often as needed. Every upload is an
  `ImportRecord` on `list.imports` (newest first, last 10). `Contact.raw`
  keeps every cell as typed, including columns we don't know — they show
  under *Other info* and export.
- **Same phone or same email = the same person** (`sales/match.ts`: digits
  only, leading 1 dropped, under 7 digits is no number; emails lowercased).
  Inside a list a match **fills blanks and changes nothing else**
  (`sales/merge.ts` — never call state, never the manager flag, never Do Not
  Call). Two matching rows in one sheet become one contact. Across lists the
  row is added here and flagged; *Also in* is computed on render by the same
  matcher and never stored. `planImport` in `sales-logic.ts` is the only
  place these rules meet; stores just write list → updated contacts → new
  contacts. A sheet's Script tab replaces the list's script only when it has
  items and differs; a contacts-only sheet leaves it alone.
- **Rows are skipped only with no org AND no phone.** Everything else is a
  warning on that upload's `ImportRecord`, shown on the list page.
- **Double-click a contacts-table row for row actions** (`row-actions.tsx`):
  *Change status* is a real `CallLog` with zero duration and no session,
  saved through `logCall` (`quickLogInput`) — never a bare badge; *Quick
  edit* writes only `QUICK_EDIT_FIELDS` (`quickEditPatch`); *Delete* removes
  the contact and its logs (`repo.deleteContact`, logs first) after a
  confirm. Desktop table only — the phone cards keep single-tap.
- **The calling screen is built for a 3440×1440 monitor**
  (`docs/call-view-prompt.md`, spec `2026-09-09-call-screen-ultrawide-design.md`).
  From the `wide` breakpoint (1600px, `--breakpoint-wide` in `globals.css`)
  it is four full-height columns and **the page never scrolls** — the
  `body:has(.call-screen)` rules turn body, `main` and the sales layout's
  `.sales-wide` wrapper into a flex column and every column scrolls inside
  itself. Below 1600px it stacks and the page scrolls; don't invest there.
  Sizes are explicit (`text-[20px]` for anything read aloud, 16px questions,
  13px labels) — never a root font change.
- **Discovery is typed.** `CallLog.discovery` (`Discovery` in `types.ts`:
  last redone, satisfaction + change-one-thing, looking at + home/away,
  primary + also priorities) and the same shape on `Contact.discovery`,
  merged by `applyCallLog` through `mergeDiscovery` (answered fields
  overwrite, blank ones keep what was known). Q1 stays `jerseyManager`.
  `satisfaction` is their opinion of their jerseys; `leadRating` is ours —
  don't merge them. The CSV carries eight discovery columns after *Linked
  Contacts*. **Discovery on screen is exactly those five** — the sheet's
  other discovery rows are ignored there (only its `jersey_manager` line is
  read, for Q1's wording); the default script carries no other discovery
  question.
- **The list's script is edited on the calling screen** (opening lines,
  objections) through `saveListScript` → `validateScript` (valid section
  and kind, non-empty text, `MAX_OBJECTIONS` 8, `withScriptIds` keeps ids so
  past answers still resolve). The sheet's Script tab still replaces the
  script on upload. **The pickup line and the voicemail message live in
  Settings** (⚙ in the calling screen's top bar → `call-settings.tsx`,
  `CallList.pickupLine` / `voicemailScript`, saved by `updateListText`);
  the pickup line on screen is view-only. `quickFacts` keeps its in-place
  pencil. *Went to voicemail* (in the expanded Opening) shows the voicemail
  message and logs Voicemail in one click through the same `pick()`.
- **The outcome board is permanent, never a dialog.** No answer and
  Voicemail log on the click (`isImmediate`); every other outcome opens a
  strip with only its own fields and logs on Enter / Log / Ctrl+Enter. The
  contacts table's *Change status* dialog still uses `outcome-panel.tsx`.
- **Nested draft fields go through `update((d) => …)`**, never
  `patch({ discovery: { ...draft.discovery } })`: two taps in one tick would
  read the same stale draft and the second would erase the first.
- **E2E:** `npm run build && npm run test:e2e` runs Playwright at 3440×1440
  (`tests/e2e/call-screen.spec.ts`) against `next start` on port 3010 with
  Supabase blanked and `PPC_DATA_DIR` in a temp folder, so it can never
  touch live or local data. First time: `npx playwright install chromium`.
- **Call state on a contact is written only by `applyCallLog` / `applySkip`**
  in `sales-logic.ts`. Never patch `lastOutcome`, `callCount`, `nextCallDate`
  by hand — the queue is computed from them.
- **Skip is not an outcome.** It logs nothing and bumps `skipCount`.
- **Save & Next requires an outcome**; editing is allowed only for a contact's
  most recent call, and can't undo Do Not Call. The survey lives in the
  *Call finished* dialog (`call-view/finish-dialog.tsx`); an outcome hotkey
  opens it with that outcome chosen, Ctrl+Enter opens it or saves it.
- **Do Not Call is enforced twice**: `buildQueue` drops the contact and the
  server refuses any other outcome for it. The screen hides the number.
- **Linked contacts are derived, never stored.** Same list + same
  `orgKey(orgName)` = the same team (`linkedContacts`). They stay separate
  rows — one team is often two or three people to call — and list each other
  under *Also at this team*. Don't merge them and don't add a team table.
- **"Who handles the jerseys" is `isJerseyManager`, one per team at most.**
  It is NOT a decision maker (decisions are usually a group). Only
  `planJerseyManager` writes it: *This person* flags the contact and clears
  the rest of the team; *Someone else* flags a linked contact or creates a
  new linked row (`contactFromPerson`) and clears the others. The server
  applies those moves as `extraPatches` in the same `addCallLog` call.
- **A `CallSession` is a row, not a timer.** The calling view starts one when
  it opens (closing any the list left open), stamps every `CallLog.sessionId`,
  and ends it from the back link. A tab closed mid-session stays open until
  the next start; the list page shows it as ended at its last call. The
  footer tally is per session, not per day.
- **`/sales/[id]/contacts/[contactId]` is read-only.** Every contact link on
  the list page goes there; only *Start call* (and the Start calling button)
  enters the calling view. Opening a contact must never start a session.
- **Write order on Supabase**: list before contacts; log before contact patch
  before the other team members' patches before the new contact. Read the
  comments in `supabase-store.ts` before reordering.
- **Drafts live in `localStorage`** per contact until saved; the session id
  in `sessionStorage` per list so a refresh keeps counting. Both are
  per-device conveniences.
- **Sales pages get the wide layout** (`.sales-wide` in `sales/layout.tsx`,
  rule in `globals.css`): 120rem instead of 72rem. Orders stay narrow.
- **The template and the importer share one column map** (`sales/columns.ts`)
  and one pick-list file (`sales/picklists.json`). Change either, run
  `npm run build:template`, commit the regenerated `.xlsx`.
- `npm test` covers the pure modules (`tests/sales/`). Stores and pages are
  checked by `tsc` and the browser walkthrough.

## Not built yet

Real per-person auth · PDF spec sheet · Gmail thread panel · post-approval
edits surfaced on the list and queue (the order form warns, the change log
records, but neither list flags it yet).

**Customer approval is built.** `requestApproval` per order shows a sign-off
block on BOTH public links **and at the bottom of the admin order sheet**, so a
team can sign in person on Keenan's phone — same component, same server action,
same record, only the wording differs (`audience="staff"`). `ApprovalRecord`
stores the statement as it read, the terms URL, the instant, and the request
origin. Approving twice is refused. `APPROVAL_STATEMENT` and `TERMS_URL` are in
`constants.ts` — the statement is copied onto each record, so rewording it never
changes what someone signed.

**The signature is drawn, not typed.** `SignaturePad` (`components/signature-pad.tsx`)
is a canvas using Pointer Events — one handler set for mouse, finger and stylus,
`touch-action: none` so a finger draws instead of scrolling, buffer sized by
`getBoundingClientRect()` × dpr so the ink lands under the pointer. A tap is not
a signature: it needs 60px of travel (`MIN_INK`) before it exports. It exports
downscaled to 800px because `ApprovalRecord.signatureDataUrl` is stored inline
on the order row, and `listOrders` reads rows whole — a real signature is ~8 KB;
the server rejects anything over 250 KB or not a `data:image/png;base64,` URL.
Display it with `SignatureProof`, which renders identically in all three places
and says so plainly when an old approval has a name but no drawn mark.

## The Base44 rescue is gone — don't rebuild it

The imported orders' artwork lives at `base44.app` URLs and is staying there.
Keenan decided the old files aren't worth rescuing, so `/rehost`, the
`/api/import/base44` endpoint, `lib/migrate-base44.ts`, `putBytes` and the
`rehostAsset*` store helpers were deleted outright.

**The asset rows were deliberately left alone.** `resolveAll` in `storage.ts`
passes a full `http(s)://` value straight through instead of treating it as a
bucket key, which is the only reason that artwork still displays. Don't
"tidy up" that branch — it's what keeps 17 historical orders showing their
crests. When Base44 is switched off they'll break, and that's the accepted
outcome, not a bug to fix.

## Known dead weight from Base44 (don't port)

"Build Type" dropdown in Add-Ons (Jersey/Sock/Pant Shell) — switches nothing,
no field behind it. `delivery_concern`, `single_*`/`multiple_*` quantity
variants — never used.
