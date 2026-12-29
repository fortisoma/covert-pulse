# COVERT PULSE — Landing-page architecture

**Status:** LP-01 is implemented on the feature branch. The latest PR quality workflow passed for head `d01fec1ffca4e68171db47b1cf62332cbdf5390c` (dependency audit, production build, and Chromium/Firefox/WebKit browser checks). CRM form creation, live submission, manual visual review, assistive-technology review, merge and production publication remain outstanding.

## Product boundary

The main COVERT PULSE website remains the brand, authority and platform overview. Campaign landing pages are separate conversion experiences, each with a focused audience problem, offer narrative and primary next action. They share brand foundations, accessibility and quality standards, but do not inherit the main website's page template or navigation model.

## Initial landing-page portfolio

| ID | Route | Audience intent | Primary objective | Status |
|---|---|---|---|---|
| LP-01 | `/landing-pages/revenue-leak-diagnostic/` | Wants to understand where commercial opportunities stall | Explain diagnostic and qualify interest | Implemented on feature branch; CRM delivery pending |
| LP-02 | `/landing-pages/commercial-growth-system/` | Wants a broader, joined-up growth operating system | Explain the full service proposition | Planned |
| LP-03 | `/landing-pages/lead-recovery/` | Has missed or poorly followed-up enquiries | Explain lead capture, response and follow-up improvement | Planned |
| LP-04 | `/landing-pages/quotation-recovery/` | Has quotes that receive no clear next action | Explain quotation pipeline and recovery process | Planned |

The four pages are distinct acquisition routes, not four near-identical copies. They must not make unsupported claims about revenue recovery, conversion lifts, customer results or delivery guarantees.

## LP-01 experience

The Revenue Leak Diagnostic page uses a campaign-specific design language:
- Dark graphite conversion panel, mineral-paper content surfaces, signal-orange action accent and acid-lime process markers.
- Compact campaign header rather than the main site's full navigation.
- A single problem-led narrative: commercial journey → common friction → diagnostic outputs → audience fit → method → next step.
- No fabricated testimonials, client logos, case studies, benchmarks or revenue promises.
- Explicit distinction between proposed diagnostic outputs and approved commercial scope.
- A visible enquiry-form preview with name, work email and company required; phone and team size optional; separate unchecked marketing opt-in. Submission remains disabled until CRM delivery and privacy requirements are configured and verified.

The hero CTA leads to the enquiry form. The form is currently a non-submitting preview: its submit control is disabled, no personal data is transmitted, and no live lead-capture or payment path is claimed.

### LP-01 automated verification and brand alignment

`tests/landing-pages.spec.js` covers page title/metadata and heading structure, primary CTA navigation, in-page anchor integrity, the visible but disabled enquiry-form preview and absence of tracking, keyboard focus visibility, reduced-motion handling and a 320px viewport overflow check. The suite includes a same-origin request assertion. LP-01 uses the same COVERT PULSE colour tokens and visual language as the Opportunity Control homepage while retaining a distinct campaign-page information architecture.

The latest PR quality run completed successfully: dependency audit, production build, browser installation and browser checks all passed across Chromium, Firefox and WebKit. Automated CI success is not a substitute for manual visual, keyboard and assistive-technology review.

## Shared rules

1. Share logo, core colour tokens, typography families, voice and accessibility expectations.
2. Keep page-specific layout, narrative, proof hierarchy and CTA strategy independent.
3. Use one clearly defined primary conversion objective per page.
4. Make each claim traceable to evidence; label illustrative models and assumptions.
5. Do not enable form submission, tracking, cookies or external integrations until the CRM destination, privacy notice, lawful basis, consent wording, retention and handling ownership have been reviewed and verified.
6. Keep all commercial terms, service availability and commitments accurate and approved.
7. Test responsive layouts, keyboard access, reduced motion, metadata, build output and route availability.

## Release gates

- Approve diagnostic scope, deliverables, timing, pricing and terms.
- Create the HubSpot form and map fields, source attribution and consent correctly.
- Connect the website to the HubSpot form using HubSpot's official embed or an approved server-side integration. Never expose a private HubSpot access token in browser JavaScript.
- Configure and verify new-enquiry notifications and contact creation/update behaviour.
- Run a controlled end-to-end test submission and verify the contact record, field values, source and consent state in HubSpot.
- Publish a complete privacy notice and confirm lawful basis, retention, data handling and separate optional marketing consent before enabling collection.
- Complete manual desktop/tablet/mobile and assistive-technology review.
- Verify every built route and metadata in the published preview.
- Human approval required before merge or production deployment.

## Next increments

1. Complete manual LP-01 desktop, tablet and mobile visual review, plus keyboard and assistive-technology review.
2. Reconcile the feature branch with the agreed base after PR #3 is integrated; do not merge without human approval.
3. Build LP-02 with a distinct full-system commercial narrative.
4. Build LP-03 and LP-04 around their respective problem-specific journeys.
5. Introduce shared conversion infrastructure only after the actual enquiry workflow and privacy requirements are approved.

## Preview integration — 29 December 2026

- LP-01 was merged into `design/opportunity-control-experience` under owner approval (PR #5; merge commit `c78cf7312711e636b4345165607d18e612264712`).
- The intended public preview path is `/covert-pulse/landing-pages/revenue-leak-diagnostic/`.
- The GitHub Pages publisher concurrency configuration has been stabilised in the default branch (PR #6; merge commit `6169137a78c909245836f27c45e00514ac5cc4ee`).
- The GitHub Pages publication and nested URL must be checked before being presented as live.
- PR #3 remains open and draft; no merge to `main` of the homepage redesign or landing-page content has occurred.

## HubSpot integration checkpoint — 29 December 2026

- The HubSpot account is connected to the workspace and its lead-generation goal is configured.
- The latest portal form lookup returned an authoritative empty result: there are currently **zero HubSpot forms**.
- The available HubSpot connector can inspect existing forms but does not expose a form-creation action. Create the form in HubSpot's Marketing > Forms interface.
- Required form fields: first name, last name, work email and company. Optional fields: phone and team size. Marketing opt-in must remain separate and unchecked by default.
- After creation, use the form's official embed code or form GUID/portal ID to complete the site integration. Do not fabricate identifiers or place private access tokens in client-side code.
- Until the form exists, the page preview remains disabled and no personal data is collected.
- Latest quality run: [run 52613936319](https://github.com/fortisoma/covert-pulse/actions/runs/52613936319), completed successfully for commit `d01fec1ffca4e68171db47b1cf62332cbdf5390c`.
- PR #7 remains open and unmerged: [LP-01 enquiry form](https://github.com/fortisoma/covert-pulse/pull/7).
