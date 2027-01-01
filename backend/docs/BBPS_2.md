# BBPS 2 (NixaSoft) — read-only integration

BBPS 1 (Inspay) retains its existing service code `BBPS`, URLs, wallet history and payment flow. BBPS 2 has service code `BBPS_2` and uses the same Credit Card scheme operator and pricing engine, but its own scheme permissions and rates.

## Configuration and testing

Migration 062 adds the new catalogue service without granting scheme access or altering historical BBPS transactions. Apply migrations to an isolated test database first. Through Scheme Manager, assign BBPS 2 to the default scheme, configure/publish Credit Card pricing, and enable its scheme permission. Sync other schemes only where required.

Set `BBPS_2_READ_ENABLED=true` only in an authorized test runtime with a whitelisted outbound IP. This initial integration shares `NIXASOFT_SILVER_PG_1_API_TOKEN` (the existing NixaSoft account credential), `NIXASOFT_TIMEOUT_MS`, and `BBPS_FETCH_BINDING_SECRET`. No credentials are returned to customers.

Authenticated, KYC-approved customer endpoints:
- GET /api/bbps-2/operators
- POST /api/bbps-2/bill-fetch with `{"mobile":"9999999999","card":"0012","opcode":"AU"}` using synthetic test details and a supported operator.

The server uses the documented NixaSoft catalogue and bill-fetch URLs. Bill enquiries expire after five minutes, use separate Redis keys from BBPS 1 and never return the provider fetch ID. The bill amount is a snapshot, not a guarantee of the live balance after another payment.

## Not enabled yet

BBPS 2 intentionally has no quote, payment, order or status route or customer dashboard tile. Before enabling payments, confirm the provider's success, pending and definitive failure status responses, actual provider fee/settlement treatment, request idempotency, partial-payment bounds and PAN rules. Then integrate the existing durable wallet, eligibility, idempotency, reconciliation, admin refund, Coins, reports and invoice flows. Intended limits are ₹100 to the lesser of ₹50,000 and outstanding bill amount; fees and Coins will be calculated on the selected amount.
