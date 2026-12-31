# COVERT PULSE website

A lightweight, static-first commercial website built with Vite. The repository is public and this project has no production deployment configured.

## Run locally

```bash
npm install
npm run dev
```

## Build

```bash
npm run build
npm run preview
```

The production output is generated in `dist/`.

## Current positioning

COVERT PULSE helps service businesses identify and improve gaps in enquiry response, quotation follow-through, customer retention and referrals. The initial specialist market is independent and growing UK cleaning contractors; the brand and method are intentionally not limited to that sector.

## Before public launch

- Confirm the legal business identity, registered/contact address requirements and privacy notice.
- Configure and verify a real business enquiry email or lead-capture provider. The current contact section intentionally states that no personal information is being collected.
- Decide and approve diagnostic scope, delivery time, price, cancellation/refund terms and any implementation offer.
- Add only verified case studies, testimonials and performance claims, with permission.
- Add analytics only after selecting a privacy-conscious approach and reviewing consent requirements.
- Check domain ownership and configure DNS, HTTPS and redirects.
- Run accessibility, mobile, browser and production-build checks.
- Review all copy, commercial terms and legal disclosures before deployment.

## Deployment

A non-production GitHub Pages preview is built and validated on pull-request updates to `design/opportunity-control-experience`. A separate trusted publisher workflow deploys the preview after successful validation; the deploy runs outside the pull-request event so GitHub Pages can authorise it. The preview is for design review only and does not approve a production launch. Each successful validated revision is published by a separate trusted workflow. The production release gates above remain outstanding.

## Website experience direction

The current design branch develops an original **Opportunity Control** identity for COVERT PULSE. It uses a warm mineral-paper, graphite, signal-orange and acid-lime palette, editorial typography and operational field-note graphics. This direction is intentionally independent from the LANEVANT SYSTEMS visual identity.

The experience includes an interactive six-stage opportunity journey and a local-only revenue scenario calculator. The calculator uses only visitor-entered assumptions; it does not use industry benchmarks, predict outcomes, transmit answers or store them. It is not a promise of recoverable revenue.

Design research and the adaptation principles are recorded in [docs/design-research-and-direction.md](docs/design-research-and-direction.md).

The design branch is not production-ready. Pricing, diagnostic scope, enquiry handling, privacy/legal details, metadata imagery and final browser/accessibility review remain release gates.

## Diagnostic experience

The diagnostic section now separates the visitor's local-only scenario calculation from the proposed human-led diagnostic. The intended review outputs are an opportunity-journey map, a friction register, a prioritised action sequence, and a measurement plan. These are proposed outputs only: the exact deliverables, timing, price and terms must be agreed in writing before any paid work is offered. Implementation support is separate and optional.

The quality workflow audits dependencies and runs the Playwright suite in Chromium, Firefox and WebKit, alongside mobile and tablet Chromium projects.
