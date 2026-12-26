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
8. `settlementWorker.js` checks outstanding payments and releases eligible T+1 transactions. Historical prefunding is retired; only the original stored records remain for finance reconciliation.

`checkoutPolicy.js` validates provider mapping and settlement configuration. `pg5Diagnostics.js` preserves existing sanitized error diagnostics and codes.

## Test without spending money

From the backend directory run `npm test`. Provider/callback/lifecycle tests use synthetic responses. The lifecycle fixture is a SQL double, not a real MySQL acceptance test. `npm run test:pg5-mysql` runs the opt-in disposable MySQL 8.4 fixture with both local fixture flags. CI provides a dedicated loopback service with synthetic credentials. The fixture does not read `.env`, connect to Aiven, or call a real payment provider; it uses a fresh random schema and applies the current migration list. Do not point this test at an application database.

## Release gates

- The November unified guide documents Silver 1, 3 and 5 only. Silver 2 retains its observed contract; Premium 3 is paused. Silver 4 is not implemented.
- Register the public HTTPS callback URL with Nixasoft and confirm the signature or source-IP contract before trusting callback method details. Unsigned receipt is disabled in production regardless of flags; non-production receipt remains opt-in and never settles funds.
- Silver 5 sends the configured API token without a Basic authorization header. Confirm the live provider contract before enabling Silver 5.
- Missing subtype, unknown mode or insufficient verified settlement must not authorize incorrect credit.
- Synthetic tests do not confirm live provider mode values, successful checkout or actual fund settlement. Preserve old payment snapshots and legacy settlement policies until their outstanding transactions are reconciled.

## Live acceptance before customer rollout

Run the following with authorized internal test accounts and provider-approved test transactions, not customer funds:

- Confirm the deployed commit, outbound IP allowlist, exact checkout host, callback/return URLs, status service label and settlement contract separately for Silver 1, 2 and 5. Leave down gateways disabled for initiation.
- On each enabled gateway check all five operators (UPI, VISA, RUPAY, MASTERCARD, CORPORATE) with both Instant and T+1. Capture only redacted provider responses and reconcile the published quote, actual method, gross amount, provider charges, net proceeds, wallet/coin ledger and actual provider settlement. A READY startup result or TXN checkout link is not proof of success.
- Verify failed, interrupted and ambiguous payments, repeated same-key initiation, duplicate status refreshes, backend restart, and the 24-hour T+1 boundary. An unresolved order must not offer another checkout for the same attempt.
- Run the full backend and frontend suites and the disposable MySQL 8.4 integration fixtures. Resolve any real provider discrepancy, insufficient settlement, unknown instrument or outstanding reconciliation hold before opening the affected gateway to customers. Keep payout clearing disabled absent independent approval.

## Legacy retirement

New production orders require a settlement type and the current hosted pricing snapshot. The old single-operator Silver 5 order creation path is blocked in production; historical verification remains available. Unconfirmed Premium 3 development checkout has been removed, and provider initiation uses the same readiness checks as gateway selection.

The retired funding code, balance API and manual release API have been removed. Historical funding tables, migration checksums, payment snapshots and recorded credits remain unchanged. The six reviewed historical transactions (four missing provider orders, one pending, one successful awaiting funds with a shortfall) must not be converted automatically to provider settlement. Legacy hosted snapshots are blocked from checkout and financial posting; pending ones can be flagged for reconciliation on explicit verification. Restore a reviewed historical reconciliation workflow if necessary; do not fabricate cleared funds or change customer entitlement. Production backlog safeguards remain in force.

New production checkouts reject uniform pricing. Existing provider-settled uniform snapshots retain their original verification rules. Retired prefunding snapshots remain on hold for manual review. Neither can resume as a new production checkout. T+1 requires 24 hours.

## Silver 1, 2 and 5 operator resolution

The server quotes all five published scheme prices and snapshots the resolution policy. Silver 2 uses the Diamond 3 scheme service. Its observed pending Check Status service label is `Silver-3`. Confirm the exact service label for each gateway independently.

Only authenticated Check Status can select a price. The client checks the stored references, service and amount. A successful status must reconcile charges plus settlement amount to the payable amount. UPI requires unambiguous UPI evidence. Cards require a supported card `payment_mode`, a VISA, RUPAY or MASTERCARD `network` and an approved `subtype`. The shared PG1 rules use the network for `consumer` and CORPORATE for `business` or `commercial`. Missing or conflicting evidence blocks credit. The same snapshot governs later payout-clearing checks.

These are acceptance rules tested with synthetic responses. Successful Silver 2 and Silver 5 instrument contracts remain **UNKNOWN / BLOCKED**. Keep both gateways disabled until independent evidence confirms all five methods, subtype semantics, financial fields, settlement finality and gateway-specific transport settings.

| Gateway | Production status pricing prerequisites in addition to transport, limits and published prices |
| --- | --- |
| Silver 1 | Preserve `PAYTEAM_PG1_CALLBACK_PRICING`, `PAYTEAM_PG1_CALLBACK_METHODS_CONFIRMED` and `PAYTEAM_PG1_CORPORATE_SUBTYPES=business,commercial`. The old empty map is optional. |
| Silver 2 | `PAYTEAM_PG2_STATUS_METHODS_CONFIRMED` defaults to false. Approval covers the complete shared PG1 rules. |
| Silver 5 | `PAYTEAM_PG5_STATUS_METHODS_CONFIRMED` defaults to false with the same approval scope. Authentication remains token-only. |

Each gateway also requires its own checkout-method and settlement confirmations. Keep unsigned callbacks disabled. No provider mode map is required for approved status pricing. The historical snapshot field `callbackOperatorPricing` denotes this status policy. Internal identity mappings select an immutable operator price and never serve as fallback provider evidence.

Without status pricing, the existing mapped checkout rules still apply. Disabling a status approval alone does not disable a configured mapped gateway. Use the gateway enabled flag to stop new checkouts. Historical mapped snapshots use their saved mappings. Keep any approved PG5 provider map needed by outstanding deferred orders until those orders reconcile. A retained map cannot override a new status-priced order.

## Background work

The settlement worker checks status-only configuration before querying pending verification jobs. Existing payments can still be verified with new checkout disabled and without initiation-only configuration. Due T+1 releases continue independently of status API configuration. An ordinary pending response waits at least 60 seconds before another background check (manual owner-scoped refresh is unchanged). A subsequent PENDING response cannot clear an existing reconciliation hold or make a possibly paid checkout resumable; only a valid terminal result can resolve the hold. Failed and not-found checks retain bounded backoff. Repeated uncertainty updates do not change already flagged rows. Independent gateway readiness reuses its validated policy rather than parsing it twice.

## Callback security

The provider has not supplied a verified callback authentication contract. Both public receipt URLs therefore reject production requests before Redis or MySQL work, even if the legacy receipt flag is enabled. Independent authenticated Check Status remains the settlement path. Do not invent a signing header, trust browser-supplied source addresses or use unsigned events as pricing evidence. Production callback support requires a verified provider authentication design and regression tests before activation.

## Production startup preflight

Before connecting to the database, startup checks production Pay-in flags and reuses independent gateway readiness for every explicitly enabled Silver gateway when payment routes are enabled. Missing credentials, invalid mapping/limits, or missing settlement approval block startup with a gateway-specific message containing no secret values. Disabled and paused gateways do not require checkout configuration. Unsigned callback receipt must be off in production; the Silver 1 trusted-status pricing flag remains distinct. Both shared and historical route flags must be false to keep Pay-in writes/worker off. Pending jobs retain the per-order recovery checks on main. This is configuration validation, not provider acceptance testing; actual hosted settings and outstanding financial jobs must be reviewed before deployment.


## Settlement flow

Authenticated provider verification must identify the original order, actual operator and sufficient settlement proceeds. Only confirmed provider-settlement orders can credit the wallet: Instant after verified evidence, T+1 after that evidence and the 24-hour hold. No company prefunding balance, deposits, reservations or manual funding release exists in the active Pay-in flow. Provider-reported settlement amount and an approval flag alone do not establish actual bank clearance; enable live settlement only once the provider's settlement-finality contract has been confirmed. Historical orders and unrelated payout wallet reservations are preserved.

## DMT eligibility for new Silver credits

Leave `PAYTEAM_PG1_PAYOUT_CLEARING`, `PAYTEAM_PG2_PAYOUT_CLEARING`, `PAYTEAM_PG3_PAYOUT_CLEARING` and `PAYTEAM_PG5_PAYOUT_CLEARING` unset unless the provider confirms a distinct Check Status field proves irrevocable clearance for the transaction and the business approves the funding sources. A payment status, settlement amount or UTR alone is insufficient. No live clearance contract has been confirmed.

Each optional JSON object requires the exact provider field name in `field` (settlement or clearing status), its final string in `value` (only CLEARED or SETTLED are supported), an approved list of operator codes in `operators`, and a unique policy `revision`. Change the revision whenever the contract changes. Incompatible provider formats require adapter changes. Never substitute a generic success flag.

Instant can qualify at posting. After posting, the worker rechecks eligible unresolved orders at intervals of at least 15 minutes. T+1 requires release after the full hold and a fresh status check. Grants use only the net MAIN credit and account for intervening debits. Prior credits and unmatched revisions require separate review. No automatic backfill.

### Gateway outage recovery

Customer checkout remains subject to gateway configuration, published scheme permission/pricing, and the shared Redis outage flag. A detected provider initiation outage hides that gateway and blocks new checkout requests across customers. The flag has no expiry; a timeout is not evidence that the provider recovered. Existing payment status checks and recovery of existing orders remain independent of new checkout availability.

NixaSoft does not currently supply a confirmed gateway availability endpoint for this integration. After operations independently confirms that the specific provider gateway has recovered, an authorized operator may delete only its existing Redis key using the configured runtime key prefix (for example, `DEL <keyPrefix>:payin:outage:SILVER_PG_5`). Do not clear the entire Redis database or other gateway flags. This restores checkout eligibility, not a guarantee of provider success. Older flags created before this change retain their original expiry until rewritten by a new detected outage. Redis must retain these flags for suppression to survive a restart.
