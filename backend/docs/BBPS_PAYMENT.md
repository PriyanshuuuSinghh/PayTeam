# BBPS Phase 3 — wallet-funded payment and order status

## Release boundary

This phase implements payment persistence, main-wallet debits, customer balance checks, idempotent dispatch, order status reconciliation, confirmed-success Coins, BBPS reports and dashboard projections. The customer UI supports confirmation and receipt when payment is available, but defaults to bill-fetch/quote mode. **New payment dispatch requires explicit opt-in through the existing environment flags and a valid provider configuration.** Keep payment disabled on customer-facing deployments until authorized, isolated payment and refund testing has passed. Unit tests use simulated providers.

The supplied Order Status response can confirm success when the matching order ID, bill amount, transaction ID and operator reference are present. A missing order, timeout, ambiguous failure, mismatched amount, or pending response does not establish a final failed transaction. The confirmed final-failure response contains Failure, the matching order ID and amount, a transaction ID and an empty operator reference. Provider-side fee treatment on failure still needs verification. No automatic retry or refund is permitted. An admin can approve a full refund only of an order with a verified terminal-failure record; the Inspay decoder now recognizes the confirmed matching failed-order response. The payment principal must be ₹100 to ₹50,000 inclusive and cannot exceed the fetched outstanding amount (PAN required for a selected ₹50,000 payment). The local enquiry validity is provisionally five minutes; verify provider acceptance and provider-side fee treatment during controlled testing. Partial payments below the issuer’s displayed minimum due are permitted by the PayTeam amount policy, subject to provider acceptance during controlled verification.

## Financial flow

1. The customer must have an active user account, approved KYC, a wallet and a published scheme allowing BBPS through its single Credit Card pricing operator. The previously returned enquiry must belong to that customer and bind the same issuer, registered mobile and last four card digits.
2. Calculate principal, scheme charge and Coins using the existing pricing engine. Amounts use integer paise; the customer chooses the principal, bounded by the outstanding bill and configured limits. The server quotes the selected amount using stored scheme pricing and recomputes it on submission; the reviewed total and selected amount are bound to the idempotency payload. Coins = selected principal × published multiplier, credited only after confirmed success.
3. Precheck available MAIN wallet balance (mainbalance − lockamount). Do not precheck or reserve merchant funds. Inspay determines its own available balance. Its rejection or a technical failure is non-final until verified independently.
4. In one MySQL transaction, lock the BBPS service row, revalidate authorization and the published quote, lock the wallet, create the order, post the full customer debit and append a source-linked wallet ledger entry. Before posting the debit, require the existing payout eligibility history to reconcile and be undisputed. Both unlocked MAIN balance and independently proven eligibility must cover principal plus scheme charge; a balance-only database edit cannot authorize dispatch. The existing payout-eligibility debit trigger remains active. Insufficient funds, changed scheme pricing, duplicate references, expiry or any failed write prevents dispatch.
5. Only the transaction creator can submit the documented Inspay bill-pay request after commit. Concurrent or repeated requests recover the existing order by customer/idempotency key or enquiry. The database also makes each provider fetch reference unique and blocks another pending order for the same owner-bound card. Do not rotate the binding secret while pending orders exist.
6. Treat pay responses as non-final; use the Order Status API, with the generated PayTeam order ID. Confirmed success records the provider references and appends at most one Coins credit in a single transaction. If the process crashes or a request times out, the durable order remains PENDING, and bill-pay is never sent again.
7. A bounded backend worker reads up to 10 due orders each sweep and atomically claims a status check for 90 seconds. It is disabled by default. Customer refreshes and Inspay notifications share that claim. No frontend polling is needed.

Example with a ₹2,000 fetched outstanding bill, a selected ₹1,000 payment, a 5% customer scheme charge and a 0.5 Coins multiplier:
- Customer MAIN wallet: ₹2,000.00 − ₹1,050.00 = ₹950.00. The debit consists of ₹1,000 principal and ₹50 PayTeam scheme charge.
- PayTeam sends only ₹1,000 as the bill amount in the Inspay request.
- PayTeam's external Inspay wallet: ₹3,000.00 − ₹1,011.80 = ₹1,988.20, assuming Inspay independently deducts ₹1,000 principal and its ₹11.80 flat fee per the supplied business rule. PayTeam does not mutate that wallet locally.
- Expected gross margin before other expenses: ₹50.00 − ₹11.80 = ₹38.20.
- On verified success, 500 Coins are credited.
- The customer needs at least ₹1,050 available (after locked funds). Inspay alone checks its own wallet. The approved refund policy is full original customer debit after verified final failure, with admin approval. Matching terminal failure is recognized from the authenticated Order Status response; new payment dispatch remains disabled by default pending the remaining release checks.

The provider fee is not a second customer charge. The wallet debit transaction now has no merchant balance API read or pending-provider-cost reservation.

## API additions

All use the current authenticated user and existing financial KYC restrictions, return no-store responses and never return provider credentials, PAN, mobile, or the private fetch ID.

- POST /api/bbps/quote — body: enquiryId, amount (decimal INR string). Returns selected payment amount, service charge, payable amount, Coins and PAN requirement from the stored enquiry; no provider request or wallet debit occurs.
- POST /api/bbps/bill-pay — requires Idempotency-Key; body: enquiryId, opcode, mobile, card, amount, expectedCustomerPayable (both decimal INR strings), optional pan (required at ₹50,000 per supplied payment contract). The server verifies the selected amount and reviewed total before a wallet debit.
- GET /api/bbps/orders/:orderId — owner-scoped stored receipt.
- POST /api/bbps/orders/:orderId/status — owner-scoped status refresh, coordinated with the worker.

Reports use the separate bbps_orders table, not payment_transactions or payouts. All Reports shows the actual wallet delta from the ledger, while the BBPS report displays the bill principal and reconciliation status. Dashboard successful spending uses the full posted debit, and Coins are read from the existing Coins ledger. No offline-credit-card reporting functionality was added.

## Inspay GET callback

Register `/api/payments/callbacks/inspay` on the public HTTPS backend for an authorized development test. The endpoint sits outside customer JWT routes. Disable query-string recording at the reverse proxy, tunnel, access logs and tracing service before testing. The URL can contain mobile numbers and bank references.

- In an explicitly configured development or test runtime, set `BBPS_CALLBACK_ENABLED=true` and `BBPS_STATUS_ENABLED=true`. Use the existing Inspay credentials, Redis and migrated local MySQL. Restart the backend. Status checks can reconcile existing pending orders even if new payments are disabled. Keep `BBPS_PAYMENT_ENABLED=false`.
- The parser requires a single `orderid`, `status` (Success or Failure), ten-digit `mobile` and positive INR `amount`. It accepts optional `opid`, `utr` and the example's `dr_amount`. Only the order ID and exact bill amount in paise reach the database. The mobile and references are discarded. The callback never supplies settlement evidence.
- Either notification can claim a due, pending order only if the bill principal matches. A duplicate during the 90-second window leaves the worker schedule intact. After the database check, valid notifications receive HTTP 200 with plain text `OK` even for unknown, mismatched or completed orders. This acknowledges receipt only. Malformed requests receive 400, excess requests 429, and unavailable receipt infrastructure or disabled callbacks 503. The provisional Redis allowance is 600 per minute, separate from pay-in.
- After acknowledgement, PayTeam checks Inspay Order Status using its own credentials. Only a verified success awards Coins; only definitive independently verified failure permits admin refund. If interrupted, the worker can check again after the claim expires. Ambiguous outcomes remain pending for reconciliation. Never resubmit bill-pay or authorize a refund from the query.
- Production receipt remains blocked pending confirmation of provider authentication, safe ingress and logging, the required acknowledgement body and retry behavior. The terminal failure example has been confirmed; verify provider-side fee treatment and refund integration before rollout. No callback migration is needed.

## Migration and testing

New migrations 048–050 create the order table and extend the existing wallet and Coins ledgers with explicit BBPS ownership and one-source constraints. Previous migrations and append-only protections are unchanged. DDL is split into independently applied statements to reduce partial-migration risk.

This integration adds 047 through 051 after 043. Migration 047 registers credit card pricing. Migration 051 adds catalogue revisions and can enable BBPS on the default scheme. Check the target migration history and coordinate any pending earlier migrations before rollout. The runner rejects missing lower numbers after a higher migration is applied. Do not rewrite applied SQL or force the runner.

Run migrations before starting this version. Dashboard and report queries need the new tables and columns even when BBPS is disabled. Back up the target database and rehearse the upgrade on a disposable copy before deployment. Review the default scheme, per-scheme permissions and published prices before enabling bill fetching. Keep live payment disabled on customer-facing deployments until release approval.

CI runs the BBPS integration test against a dedicated disposable MySQL 8.4 container using synthetic KYC, isolated wallet data and a simulated Inspay client.

From backend/:

```powershell
node --import ./src/modules/auth/setupEnv.js --test tests/bbpsFoundation.test.js tests/bbpsRead.test.js tests/bbpsRoutes.test.js tests/bbpsPayment.test.js tests/bbpsCallback.test.js tests/payinCallback.test.js
npm test
```

An optional disposable MySQL 8.4 test starts a brand-new local process, uses synthetic customers and mocked provider, executes all checked-in migrations, exercises concurrent reservations, wallet locks and balances, ledger/Coins posting, order ownership, and reports/dashboard. Run it directly with BBPS_TEST_MYSQLD pointing to a local MySQL 8.4 executable (or appropriate wrapper), BBPS_TEST_FIXTURE_ROOT pointing to a dedicated existing temporary directory, and `node --test tests/bbps.mysql.integration.test.js`. Never use hosted credentials or production ports. The local process is stopped and temporary synthetic data is retained for investigation.

Default payment and status flags remain false. Before enabling live payments, validate the implemented terminal-failure and admin refund/eligibility restoration path, confirm fetch validity and provider fee treatment, test the confirmation/payment receipt UI end to end, and test the integration branch and authorized provider sandbox/live transaction.

The customer BBPS page now prepares a confirmation using only the server quote when paymentAvailable is true, submits the same idempotency key and unchanged payload to recover an uncertain attempt, and shows the stored pending or successful receipt. PAN is collected only when required for the selected amount; card details and attempt data are kept in component memory, not browser storage. After leaving the page, check BBPS transaction history before attempting the same bill again. The payment environment opt-in remains required.

## Admin-controlled full refunds

Migrations 054 and 055 extend existing order states and the eligibility journal; do not edit applied migrations. An authenticated active admin may refresh an existing BBPS order from Reports or approve the full original debit of an order whose normalized terminal failure was independently verified. A failure reference is hashed and bound to the order and principal; the adapter emits this terminal result only for a matching authenticated status response in the confirmed failed-order shape. A timeout, missing order, or generic provider failure remains pending. Neither HTTP action accepts a requested amount, final status or evidence supplied by the caller.

The refund transaction locks the failed order and wallet, verifies the linked original debit, writes one full CREDIT with a related debit reference, restores exactly the eligibility consumed by that debit, records the approving admin and changes the order to REFUNDED. Duplicate admin requests recover the same receipt, never post another credit. Successful, pending, or unsupported orders cannot be refunded through this path. Reports show net posted wallet movement and distinguish refunded from failed awaiting refund. Keep customer-facing payments disabled pending controlled testing, including provider fetch validity and fee treatment.

### Enquiry validity and concurrent submission

The advertised enquiry expiry and Redis retention are measured from the start of the provider fetch. Once payment policy is approved, a shorter configured provider validity also limits the quote; a response arriving after that deadline cannot create a payable enquiry. Each fetched reference can fund one selected payment; fetch a fresh enquiry for another payment after the first has settled. A concurrent identical debit is recovered from its existing order even when the remaining wallet is insufficient. The existing environment opt-in gates new payment dispatch; reconciliation remains separately configurable.
