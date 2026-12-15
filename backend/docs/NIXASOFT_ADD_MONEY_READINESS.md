# NixaSoft Add Money readiness

## Verified PayTeam architecture

- Customer balances remain in `user_wallets`; Add Money is intended to post to `mainbalance`.
- Migrations 002–005 implement service/operator catalogue, immutable published scheme versions, a default scheme and customer assignments. Shared migrations 006–007 add operator pricing and immutable pricing quotes. Migration 009 adds version-scoped Add Money pricing rules, gateway eligibility/priority, effective dates and rounding policy.
- `scheme-management/schemeResolution.js` remains the scheme resolver for assigned active schemes and the configured active default; the Add Money calculator binds its result to one enabled, effective, published version.
- KYC approval is represented by `kyc_cases.status = 'approved'` and is served by the current status API.
- The legacy payment prototype in `modules/payments` targeted tables such as `scheme_assignments`, `scheme_operator_configurations`, `wallets`, and `wallet_ledger_entries`; those prototype SQL files remain under `database/future-migrations/`. The scheme-managed Add Money implementation now uses the PayTeam tables in migrations 008–009. The customer payment router is deliberately not mounted in `app.js`; the NixaSoft webhook router is mounted separately and fails closed.

## Implemented in this change

- Versioned Add Money charge, tax, cashback and points configuration with explicit payable/credit effects, rule bases, priority/explicit gateway selection, paise arithmetic and HALF_UP/DOWN rounding.
- Admin configuration/read, draft publish and customer calculation preview APIs use existing `requireActiveAdmin`, scheme version locks and append-only `scheme_audit_events`.
- Published configuration and gateway eligibility are database guarded against edits; updates require a draft version and preserve a calculation revision.
- Provider adapter definitions preserve the documented endpoint and payload spelling for Silver PG 1–4 and Premium PG 1–4. Silver PG 5 has no endpoint and always fails closed.
- Provider activation, the documented `apiToken`, `TXN` initiation response, `payment_link`, HTTPS, and exact checkout-host allowlisting are checked by the adapter. A `TXN` response remains an initiation result only.
- Migration 008 adds disabled gateway records, version-scoped scheme/gateway eligibility, payment/callback/state history, an append-only wallet ledger over the existing `user_wallets`, and a separate append-only points ledger. It does not introduce another balance table.
- A provider-independent callback source-IP verifier parses and validates IPv4, IPv6, and CIDR allowlists, reads only the actual socket peer address, rejects forwarded-IP spoofing, and composes with future authenticators. It remains inactive unless explicitly configured.
- `.env.example` documents disabled-by-default provider toggles, tokens, checkout allowlist configuration, and empty callback allowlist variables. No actual `.env` file was read or modified.

## Callback source-IP allowlisting readiness

NixaSoft has confirmed that callback authentication uses source-IP allowlisting. **No provider IP addresses or CIDRs are asserted in this repository.** The six confirmations in the checklist below are **UNKNOWN / BLOCKED**.

### Configuration contract

| Variable                                    | Exact meaning                                                                                                                                                 |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NIXASOFT_CALLBACK_PROFILE`                 | Selects `sandbox` or `production`. Empty leaves verification disabled. `APP_ENV=production` rejects the `sandbox` profile.                                    |
| `NIXASOFT_CALLBACK_IP_ALLOWLIST_SANDBOX`    | Comma-separated public IP addresses or canonical CIDR networks for sandbox/UAT callbacks. Used only when the profile is `sandbox`; must be empty otherwise.   |
| `NIXASOFT_CALLBACK_IP_ALLOWLIST_PRODUCTION` | Comma-separated public IP addresses or canonical CIDR networks for production callbacks. Used only when the profile is `production`; must be empty otherwise. |

Validation rejects empty segments, whitespace, malformed IP/CIDR syntax, duplicate entries, CIDRs with host bits set, IPv4-mapped IPv6 entries, non-unicast addresses, and any entry overlapping private, loopback, link-local, multicast, unspecified, carrier-grade NAT, documentation, benchmarking, or other special-purpose space. An empty or missing active allowlist denies callbacks. Setting both allowlists, or setting an allowlist without a profile, is rejected as ambiguous configuration.

### Peer IP and proxy rules

- The verifier receives `req.socket.remoteAddress`, the actual TCP peer observed by this process. IPv4-mapped IPv6 peer addresses are normalized to IPv4 before matching.
- `X-Forwarded-For`, `X-Real-IP`, and `Forwarded` are never read, passed to the verifier, or accepted as proof of source IP.
- Express `trust proxy` remains off. No trusted-proxy mode is implemented because the proxy/intermediary topology is unconfirmed.
- If callbacks pass through a load balancer or reverse proxy, the application will observe the proxy address and reject the callback. That is intentional fail-closed behavior. Explicit narrow trusted-proxy support is **BLOCKED** until confirmation 5 below is received and independently validated.

### Safe configuration and deployment procedure

1. Obtain written provider evidence for all six confirmations below and attach it to the change record.
2. Validate the supplied addresses with the repository parser/tests; reject any special-purpose, private, or non-canonical entry.
3. Set `NIXASOFT_CALLBACK_PROFILE` to the deployment profile and populate only the matching allowlist. Leave the other allowlist empty.
4. Confirm that the socket peer observed by the application during a controlled sandbox callback is the confirmed provider source address. If it is a proxy address, stop and do not enable verification.
5. Restart the service, run the focused callback tests and the full backend suite, and confirm no `NIXASOFT_CALLBACK_CONFIG_INVALID` startup error.
6. Only after those checks, set `callback_auth_confirmed = 1` through a reviewed, controlled change. No admin API for that flag exists yet. Gateway enablement remains a separate activation decision and is not performed by this readiness work.
7. Send a controlled callback, verify one settlement with duplicate/replay protection, and monitor `REJECTED_AUTH` events.

### Allowlist changes

When NixaSoft changes IPs, require written notice with effective date, validate the new entries, update only the active allowlist, restart the service, and verify a controlled callback. Keep an old and new range together only for an explicitly confirmed overlap window; remove the retired range immediately afterwards.

### Rejected callback handling

Unauthenticated callbacks receive `503` with code `PAYMENT_CALLBACK_AUTH_UNAVAILABLE`, are recorded as `REJECTED_AUTH`, and never reach settlement or wallet posting. Operationally, do not retry blindly: check the active profile, allowlist, deployment topology, and observed socket peer first. Pending payments remain in the existing reconciliation boundary.

## Provider confirmation checklist

All six items are **UNKNOWN / BLOCKED** until NixaSoft answers in writing and the answers are independently validated.

1. **UNKNOWN / BLOCKED** — Complete public source IP addresses and CIDR ranges used for callbacks.
2. **UNKNOWN / BLOCKED** — Separate sandbox/UAT and production IP ranges.
3. **UNKNOWN / BLOCKED** — Confirmation that IPs are static, including failover/backup callback IPs.
4. **UNKNOWN / BLOCKED** — Provider process and advance notice period for IP changes.
5. **UNKNOWN / BLOCKED** — Proxy/intermediary details and the source IP our server should actually observe.
6. **UNKNOWN / BLOCKED** — Whether IP allowlisting is the sole authentication mechanism or whether an additional signature, token, or secret header is supported.

## Financial activation blockers

1. NixaSoft confirmed source-IP allowlisting, but the six confirmations above are outstanding. The webhook is mounted at `POST /api/webhooks/nixasoft`; the provider-independent verifier is available but inactive until explicitly configured. The default router still fails closed and records `REJECTED_AUTH`. Atomic settlement code exists, but it cannot post funds without a successful injected verifier and `callback_auth_confirmed = 1`. HTTPS and callback fields alone are not sender authentication.
2. Migration 009 must be applied through the normal reviewed process to every target database. The configured test database already records migrations 001–009 with matching checksums, but this change did not run any migration; each production target must be checked before deployment.
3. There is no frontend Scheme Manager editor. Secure backend configuration, publish and calculation preview APIs are available when the existing feature flag is enabled.
4. Payment gateway activation management is not implemented. Migration 008 seeds every gateway disabled and callback-auth unconfirmed; no admin API exposes credentials or marks callback authentication as confirmed.
5. The customer Add Money route is still not mounted in `app.js`. It must remain unavailable until KYC/account eligibility, payment-schema persistence, a real provider authenticator, and atomic posting are integrated and verified. The NixaSoft webhook route is mounted separately and remains fail-closed.
6. No frontend checkout or payment-status flow is enabled. The dashboard's current Add Money action continues to show the unavailable state; it does not optimistically change balances.

## Before production

- Complete the provider confirmation checklist above. Do not populate allowlists from assumptions, examples, or unverified sources.
- If an additional signature, token, or secret header is confirmed, compose it with the IP verifier through the existing authenticator boundary; do not treat IP allowlisting as stronger than the provider states.
- Confirm all provider response fields and amount representation, plus the production checkout host allowlist.
- Apply reviewed migration 009, then configure Add Money only on a draft scheme version, publish it, and verify the calculation preview.
- Keep the scheme-managed repository methods, authenticated customer status projection, and fail-closed callback handling scoped to the migrated PayTeam schema; do not revive the incompatible legacy prototype persistence or its callback route.
- Add admin gateway activation/availability controls without exposing credential values; keep every PG disabled until both the provider token and required callback/security configuration are available.
- Apply migrations 008 and 009 only through the normal reviewed PayTeam migration process after schema review. Neither has been executed by this change.
