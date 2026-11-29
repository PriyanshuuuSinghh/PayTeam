# NixaSoft Add Money readiness

## Verified PayTeam architecture

- Customer balances remain in `user_wallets`; Add Money is intended to post to `mainbalance`.
- Migrations 002–005 implement service/operator catalogue, immutable published scheme versions, a default scheme and customer assignments. Migration 007 adds version-scoped Add Money pricing rules, gateway eligibility/priority, effective dates and rounding policy.
- `scheme-management/schemeResolution.js` remains the scheme resolver for assigned active schemes and the configured active default; the Add Money calculator binds its result to one enabled, effective, published version.
- KYC approval is represented by `kyc_cases.status = 'approved'` and is served by the current status API.
- The payment prototype in `modules/payments` targets tables such as `scheme_assignments`, `scheme_operator_configurations`, `wallets`, and `wallet_ledger_entries`; those are not the current PayTeam tables in migrations 001–005. The payment router is deliberately not mounted in `app.js`.

## Implemented in this change

- Versioned Add Money charge, tax, cashback and points configuration with explicit payable/credit effects, rule bases, priority/explicit gateway selection, paise arithmetic and HALF_UP/DOWN rounding.
- Admin configuration/read, draft publish and customer calculation preview APIs use existing `requireActiveAdmin`, scheme version locks and append-only `scheme_audit_events`.
- Published configuration and gateway eligibility are database guarded against edits; updates require a draft version and preserve a calculation revision.
- Provider adapter definitions preserve the documented endpoint and payload spelling for Silver PG 1–4 and Premium PG 1–4. Silver PG 5 has no endpoint and always fails closed.
- Provider activation, the documented `apiToken`, `TXN` initiation response, `payment_link`, HTTPS, and exact checkout-host allowlisting are checked by the adapter. A `TXN` response remains an initiation result only.
- Migration 006 adds disabled gateway records, version-scoped scheme/gateway eligibility, payment/callback/state history, an append-only wallet ledger over the existing `user_wallets`, and a separate append-only points ledger. It does not introduce another balance table.
- `.env.example` documents disabled-by-default provider toggles, tokens and checkout allowlist configuration. No actual `.env` file was read or modified.

## Financial activation blockers

1. The supplied NixaSoft contract provides no callback signature or agreed Bearer/API-key header, mTLS setup, or provider IP ranges. The callback route remains unregistered, and automatic financial posting is not implemented or enabled. HTTPS and callback fields alone are not sender authentication.
2. Migration 007 has not been applied to any database. Until the reviewed migration is applied, the deployed schema has no Add Money pricing tables.
3. There is no frontend Scheme Manager editor. Secure backend configuration, publish and calculation preview APIs are available when the existing feature flag is enabled.
4. Payment gateway activation management is not implemented. Migration 006 seeds every gateway disabled and callback-auth unconfirmed; no admin API exposes credentials or marks callback authentication as confirmed.
5. The Add Money route is still not mounted in `app.js`. It must remain unavailable until KYC/account eligibility, payment-schema persistence, callback authentication and atomic posting are integrated and verified.
6. No frontend checkout or payment-status flow is enabled. The dashboard's current Add Money action continues to show the unavailable state; it does not optimistically change balances.

## Before production

- Obtain written provider confirmation of callback authentication (header name and validation rules or supported mTLS/IP allowlist), acknowledgement/retry expectations, and exact mappings for `requestId`, `order_id`, and `gateway_order_id`.
- Confirm all provider response fields and amount representation, plus the production checkout host allowlist.
- Apply reviewed migration 007, then configure Add Money only on a draft scheme version, publish it, and verify the calculation preview.
- Replace the incompatible payment prototype persistence with repository methods for the migrated PayTeam schema, then add authenticated customer status and safe callback handling.
- Add admin gateway activation/availability controls without exposing credential values; keep every PG disabled until both the provider token and required callback/security configuration are available.
- Apply migrations 006 and 007 only through the normal reviewed PayTeam migration process after schema review. Neither has been executed by this change.
