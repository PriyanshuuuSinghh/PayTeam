# Pay-in (Add Money)

This directory contains the complete customer pay-in flow. HTTP paths, scheme pricing, financial protections and the existing frontend remain unchanged by the folder refactor.

## Follow a payment

1. `payin.routes.js` validates the authenticated customer's request.
2. `payin.service.js` selects a gateway from `payinGateways.js`.
3. `payinLifecycle.service.js` orchestrates preview, initiation, invoice status and independent verification.
4. `payinPricing.js` reads published scheme prices for the assigned customer and creates the immutable quote; the shared scheme pricing engine calculates charges and coins.
5. `payin.repository.js` persists payments, revalidates accepted pricing under a lock, and posts wallet/coin ledger entries atomically.
6. `providers/` contains the five small provider adapters. `nixaPayin.client.js` is their common transport and response validator.
7. `payinCallback.routes.js` and `payinCallback.js` receive the documented Silver 1/3/5 callback, correlate the order, and record sanitized, deduplicated notifications.
8. `settlementWorker.js` checks outstanding payments and releases eligible T+1 transactions. `funding.js` and `funding.routes.js` preserve historical settlement workflows.

`checkoutPolicy.js` validates provider mapping and settlement configuration. `pg5Diagnostics.js` preserves existing sanitized error diagnostics and codes.

## Test without spending money

From the backend directory run `npm test`. Provider/callback/lifecycle tests use synthetic responses. The lifecycle fixture is a SQL double, not a real MySQL acceptance test. `npm run test:pg5-mysql` remains the opt-in isolated MySQL test; follow its existing safety requirements.

## Release gates

- The November unified guide documents Silver 1, 3 and 5 only. Silver 2 retains its observed contract; Premium 3 is paused. Silver 4 is not implemented.
- Register the public HTTPS callback URL with Nixasoft and confirm the signature or source-IP contract before trusting callback method details. Receipt is disabled by default; unsigned events never settle funds.
- Silver 5 needs its assigned Basic Auth value for initiation, stored server-side. No sample credentials.
- Missing subtype, unknown mode or insufficient verified settlement must not authorize incorrect credit.
- Synthetic tests do not confirm live provider mode values, successful checkout or actual fund settlement. Preserve old payment snapshots and legacy settlement policies until their outstanding transactions are reconciled.
