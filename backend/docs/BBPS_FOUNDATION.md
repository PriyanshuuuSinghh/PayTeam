# Inspay BBPS credit card foundation — phase 1

Target branch: feature/shared-payin-callbacks.
Inspected remote baseline: 2d080b374018c6cad9b1c7b88c5e944d63a4d7eb.

This phase adds pricing and read-side provider integration functions to the
existing credit-card-bill-2 module. It does not register customer routes, enable
the BBPS service, migrate data, mutate customer balances, credit Coins, or
submit provider payments. The generic legacy credit-card-bill-2 services remain
untouched until their replacement can be reviewed on the updated branch.

## Provider configuration

Set INSPAY_USERNAME and INSPAY_TOKEN in the backend's private local .env. Never
commit these credentials. Optional INSPAY_TIMEOUT_MS (1000–60000, default 15000).
The client uses POST to the fixed HTTPS Inspay origin, rejects redirects, and
does not return upstream messages or raw bodies to customers.

## Implemented and mock-tested

- Operator list POST /v3/recharge/operator_list. Provider-side category filtering
  is not documented; filter Credit Card in the backend and cache only those
  operators. Exact provider opcodes and HTTPS logos are retained.
- Existing Redis-compatible cache, TTL 300 seconds; single-flight per service
  instance. Pass getRedisClient and the existing Redis key prefix at wiring.
  No cache fallback provider traffic on Redis connection failures.
- Balance POST /v3/recharge/balance; strict integer paise conversion.
- Credit card fetch POST /v4/credit_card/bill_fetch; validate mobile, last four
  card digits, opcode and unique order ID. Caller must validate operator and
  KYC/service eligibility; caller must securely bind fetch_id to the customer
  before exposing any route.
- Pure payment request builder for documented bill-pay fields, including
  PAN at or above 50000 INR; no live bill-payment HTTP method or route.
- Status POST /v3/recharge/status; match order ID and principal before accepting
  a documented Success. Unknown statuses and lookup Failure are UNKNOWN, never
  authorization to refund or resubmit. Provider opid is not relabeled as UTR.
- Pricing uses existing parseActivePricing and calculatePricing. BBPS service
  with one CREDIT_CARD pricing operator planned. Flat/percentage charge,
  Coins multiplier, fixed 1180 paise Inspay cost. Customer balance must cover
  bill plus scheme charge. Provider balance must cover bill plus provider fee.

## Remaining before customer or live payment availability

1. Confirm the updated GitHub branch and latest scheme/test-folder changes.
2. Register the single internal operator and scheme pricing/service controls,
   using a new migration if needed; never modify applied migrations.
3. Wire authenticated KYC and scheme-gated operator/fetch/preview routes, safe
   throttling, and customer-owned bill-fetch storage with a confirmed expiry.
4. Implement atomic wallet debits/reservations, accounting for other services'
   active reservations and admin wallet locks; immutable pricing snapshots;
   idempotency and duplicate bill protection; durable dispatch/reconciliation.
5. Confirm exact terminal failure/refund response, pending response contract,
   amount format, limits, partial-payment policy and fetch expiry. A status
   lookup failure such as Order ID not found is not a terminal payment failure.
6. Only then connect the bill-pay HTTP operation and release/Coins logic. No
   real payments or wallet mutations have been performed.
7. Build customer BBPS UI and existing admin/reporting integration; run full
   regression and MySQL integration tests and separately authorize live tests.

## Focused tests

From backend:

    node --test tests/bbpsFoundation.test.js

Tests use synthetic fixtures; passing them does not verify live provider or
database connectivity.
