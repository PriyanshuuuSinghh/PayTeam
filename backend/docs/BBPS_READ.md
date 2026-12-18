# BBPS credit card catalogue and bill fetching

Phase 2 is **read-only**. No provider bill-pay HTTP call, wallet mutation, Coins credit or payment-status worker is enabled by this phase.

## Scheme Manager and environment

1. Apply all migrations through `051_service_catalogue_defaults.sql` in normal migration order on an isolated test database first. When integrating branches, apply any earlier un-applied migrations before 047; do not rewrite existing migrations.
2. Add BBPS in the Default Scheme. There is one supported pricing operator: Credit Card (`CREDIT_CARD`), not one per issuer. Configure flat, percentage, or explicit no charge, plus the Coins multiplier. Instant charges, monetary cashback and commissions are prohibited. Save and publish.
3. Enable BBPS with the normal scheme service permission toggle. Custom schemes can use Sync new services to inherit the Default Scheme service before configuring/enabling it. The migration does not reset existing permissions.
4. Set private backend environment values: `INSPAY_USERNAME`, `INSPAY_TOKEN`, `INSPAY_TIMEOUT_MS` (default 15000), `BBPS_FETCH_BINDING_SECRET` (32 random bytes in hex), and lastly `BBPS_READ_ENABLED=true` (default false).

Generate the binding secret locally: `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Never commit or share the secret.

## Customer API

Both routes require an active authenticated customer, approved KYC (including the production evidence requirements), explicit live scheme permission and valid published Credit Card pricing. Responses are not browser-cacheable.

- `GET /api/bbps/operators` returns the validated credit card catalogue. The upstream documented contract has no category parameter, so backend filters its full response and caches only Credit Card in Redis for five minutes.
- `POST /api/bbps/bill-fetch` accepts `{"opcode":"<selected issuer>","mobile":"<10 digits>","card":"<last four digits>"}`. The server generates the fetch order ID, checks the issuer and quotes the returned total bill from the published scheme. The client cannot supply amount, owner, PAN, order ID or provider credentials. Provider funds and fees remain private.

A private owner-bound Redis enquiry lasts five minutes locally; this is not an assertion about Inspay's fetch ID validity. The snapshot stores the provider fetch ID, HMAC of the card/mobile/issuer/customer, scheme IDs and quote, but no raw mobile, PAN or card digits. A 15-second per-customer cooldown limits bill fetch calls. No automatic retry or frontend polling.

The customer dashboard opens the BBPS page, where users search issuer names, view logos from Inspay's documented brand directory and fetch a bill on explicit action. Until payment handling is implemented, it displays a read-only quote.

## Payment remains pending

Before accepting real payments: reserve available main-wallet funds (bill + published service charge) atomically, verify Inspay funds (bill + provisional flat ₹11.80 provider cost), durably claim an idempotent order, submit exactly once, reconcile by order status, and credit Coins after confirmed success. Never refund or automatically resubmit on unknown status, order not found or transport error. Confirm definitive failed response, allowed amount/partial payment rules and fetch ID expiry with Inspay.

## Tests

From backend: `node --test tests/bbpsFoundation.test.js tests/bbpsRead.test.js`. Run `npm test` in both backend and frontend for wider regressions, including the mocked HTTP tests. Actual migration and authorized provider operator/fetch verification must occur in the user's test environment.
