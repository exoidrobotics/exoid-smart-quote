# Progress

Public file: no confidential data. Confidential work lives in the git-ignored `_private/` folder (and in the owner's private Sheet).

## Phase 1: study and plan (done)

- Parsed all quotation files with scripts; grouped projects, revisions and alternatives; rebuilt totals; drafted a catalog (all private).
- Owner decisions since: markups are only **CP (Contractor's Profit)** and **OCM (Overhead, Miscellaneous & Contingencies)**;
  warranty wording and contract clauses follow the company's own contract and turnover agreement (period editable in Settings);
  logo exported from the company's Canva design.

## Phase 2: prototype (milestones 1–4 done, in demo mode)

- `js/engine.js`: one calculation for everything (centavos, half-away-from-zero rounding, non-compounding quote markups,
  optional system markup, discount on subtotal or after markup, round-down/target adjustment, payment stages that always sum
  to the total, warnings). `npm test`: 9 tests pass.
- Screens: sign-in, quote list (search, status, duplicate, trash/restore), quote editor (client & project, systems with
  on/off switches, catalog picker, custom lines, packages, location notes, pricing & payment, live summary, warnings,
  internal profit view that never prints), mark as sent (frozen revision), new revision, conflict warning, catalog,
  packages, settings (company, signatories, payment channel, systems, presets, document wording, contract clauses),
  export/import.
- PDFs (pdfmake + embedded Inter with ₱): Proposal (cover, overview, included systems, investment, payment terms,
  warranty, exclusions, acceptance), BOQ, DUPA (one page per system), Proforma Invoice with payment channel, Contract (Annex A).
- Checked in Chromium at 1366 px and 390 px (no horizontal scroll); all PDF pages rendered and inspected.
- Private initial-data import file generated from the Phase 1 catalog and the company contract (not in the repo).

## Quote editor as a six-page flow (done)

Project → Scope (tick systems = Bill of Quantities rows) → Quantities (one system at a time = Exhibit B) → Pricing (CP/OCM, discount, rounding) → Payment → Review (documents, send, revisions, internal profit). A stepper at the top, Back/Next and the running total in a bottom bar. Reopening a saved quote lands on Review.

## Groups and per-item DUPAs (done)

Systems can sit in a **group** (BOQ category): 1.0 General requirements with 1.1 Mobilization/Demobilization, 1.2 Temporary facilities, 1.3 Project management, 1.4 Property assessment; Rendered interactive floor plan sits under Interactive control panel. Every item has its own DUPA, and the first DUPA section can carry its own title (Transportation, Supervision, Lodging). Group and section title are editable per system type in Settings and per quote under Quantities › Advanced. Quotes saved before this change keep their flat numbering.

## Backend (built, tested locally; waiting for the owner's setup)

`apps-script/` implements the plan: sign-in checked on the server, random session tokens (only a hash is kept) with a 12-hour limit,
every action token-checked, no data from GET, logout invalidates, edit conflicts warn instead of overwriting, quote numbers never reused,
large quotes chunked under the cell limit, formula-like text stored as text, backup copy before every import, daily dated backups
(newest 30 kept). No lockout, by the owner's choice (a short delay after a failed sign-in only). 14 backend tests (`tests/backend.test.js`,
mutation-checked) plus a browser end-to-end run of the real app against the real backend code. `tests/live-check.mjs` checks a deployed URL.
The app shows a first-run screen when the Sheet has no settings.

## Live (connected)

The site is connected to the owner's Google Apps Script deployment (`js/config.js`), so it is no longer a demo. The deployed backend passed `tests/live-check.mjs`
(no data without a token, wrong sign-in refused) and the app's sign-in screen was checked against it from a browser. The Sheet already holds the catalog,
packages and settings. Add or change users from the Sheet's Exoid menu.

## Next

5. Apps Script backend (login with hashed password, tokens, lockout, locking, chunked storage, backups) and security tests.
6. Owner set-up: Sheet, script deployment, password, import, GitHub Pages.
7. Rebuild past quotes to the centavo (private) and an independent review of the repo and its history.

## To resume in a new session

1. Re-create `_private/` from the owner's copies (never commit it).
2. Read `docs/PLAN.md` and this file. Run `npm test`.

## Payments: acknowledgement receipts and statements of account (build 2026-12-17.1)
- New **Payments** page (top bar): *Receipts* tab (list, search, show void, new/edit receipt as a full page, PDF) and *Statements of account* tab (pick a client, set statement date, due date, "bill for" stage, note, extra charges/credits, live preview, PDF).
- Receipts get a server-assigned number (`AR-2026-0001`; prefix and next number in Settings › Defaults), are never deleted (void with a reason; numbers are never reused). Amount in words is printed.
- Balances come from the quote's payment schedule; payments are applied to stages in order (first stage first). Void receipts are ignored everywhere.
- Backend: new `Receipts` tab (created automatically), statements stored in the `Config` tab; included in export/import. **The owner must paste the new `Exoid.gs` and deploy a new version.**
- The receipt note in Settings is empty by default: no tax/legal wording was assumed. Add it there if receipts need it.
- Tests: `tests/payments.test.js` (words, ledger, schedule, due-now) and receipt/statement backend tests (35 total).
- E-signature (build 2026-12-17.4): each person in Settings › Signatories can draw (or upload) a signature once; it is saved with the settings in the private Sheet and printed above their name on receipts, statements and the quotation documents (Prepared by / Contractor). A "Print it on the PDF" switch on the forms turns it off for a wet-ink copy.
