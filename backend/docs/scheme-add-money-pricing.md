# Scheme Manager Add Money pricing API

Scheme Manager's existing admin routes are enabled only when `ADMIN_SCHEME_MANAGEMENT_ENABLED=true` and require `requireActiveAdmin`. Add Money pricing belongs to a draft `scheme_versions` row. Publishing makes its Add Money configuration, rules, and gateway eligibility immutable. To change published pricing, clone a new scheme draft, change that draft, set non-overlapping effective dates, then publish it.

Migration `009_scheme_add_money_pricing.sql` adds `ADD_MONEY` to the existing `services` catalogue, versioned configurations and ordered rules, and a priority column on migration 008's `scheme_gateway_eligibility`. It adds no wallet or balance table. The Add Money service is catalogue-active; each scheme version remains disabled until its `scheme_services.status` is enabled and an admin publishes an enabled pricing configuration.

## Admin configuration

`GET /api/admin/schemes/{schemeId}/versions/{versionId}/add-money/{serviceCode}` reads the draft or published version's config. `PUT` at the same path accepts a complete replacement, and only permits updates to drafts. Each save increments the configuration revision and appends a `scheme_audit_events` before/after event. The database also rejects changes to configuration, rules or gateway eligibility after publication.

```json
{
  "enabled": true,
  "effectiveFrom": "2026-12-01T00:00:00.000Z",
  "effectiveTo": null,
  "currency": "INR",
  "roundingMode": "HALF_UP",
  "gatewaySelection": "PRIORITY",
  "gateways": [{ "code": "PREMIUM_PG_3", "eligible": true, "priority": 1 }],
  "rules": [
    {
      "code": "PLATFORM_FEE",
      "name": "Platform fee",
      "gatewayCode": null,
      "kind": "CHARGE",
      "chargeCategory": "OTHER",
      "calculationType": "FIXED",
      "value": "1.25",
      "calculationBase": "REQUESTED_AMOUNT",
      "baseRuleCode": null,
      "effect": "PAYABLE_ADD"
    },
    {
      "code": "FEE_TAX",
      "name": "Tax on platform fee",
      "kind": "TAX",
      "calculationType": "PERCENTAGE",
      "value": "18.0000",
      "calculationBase": "RULE_AMOUNT",
      "baseRuleCode": "PLATFORM_FEE",
      "effect": "PAYABLE_ADD"
    }
  ]
}
```

Gateway priorities are ascending: `1` is first choice. `PRIORITY` requires unique priority values among eligible gateways and always selects the top-ranked PG; a supplied context gateway must match it. `EXPLICIT` requires the quote request to name a scheme-eligible gateway. The selected PG is not implicitly substituted when unavailable. The response marks operational availability separately; migration 008 seeds every provider disabled and callback authentication unconfirmed.

Rule kinds are `CHARGE`, `TAX`, `CASHBACK`, and `REWARD_POINTS`. Monetary rules accept `FIXED` or `PERCENTAGE`; reward rules accept `FIXED_POINTS` or `POINTS_PER_RUPEE`. Every `CHARGE` requires `chargeCategory` of `INSTANT_WALLET_LOAD` or `OTHER`. `gatewayCode` is optional/null for a shared rule or names an eligible PG for a gateway-specific fee. Charges and tax must explicitly choose `PAYABLE_ADD` or `WALLET_CREDIT_DEDUCT`. Cashback is reported separately as a main-wallet cashback entry, and reward points remain non-cash. Every rule has an explicit calculation base: requested amount, current customer payable, current main-wallet credit, or an earlier rule amount. Array order defines rule sequence. A rule may depend on a shared rule or a rule for the same gateway, but not on a different PG's rule.

`POST /api/admin/schemes/{schemeId}/versions/{versionId}/publish` publishes a draft after checking that its enabled Add Money effective ranges do not overlap another published version for the same scheme and service. Publishing is audited. It does not activate a payment gateway or mount the payment route.

## Calculation preview API

`POST /api/admin/schemes/customers/{customerId}/add-money-calculation` resolves the customer's assigned active scheme or the active default, then finds the unique enabled, effective configuration on a published version where the service is active both globally and on that version.

```json
{
  "serviceCode": "ADD_MONEY",
  "requestedAmount": "100.00",
  "context": { "gatewayCode": "PREMIUM_PG_3" }
}
```

`context.gatewayCode` is optional for `PRIORITY` selection but must equal the highest-priority eligible gateway if supplied. An `EXPLICIT` config requires it.

The following is illustrative only and corresponds to the example version above; these values are not seeded or enabled by default.

```json
{
  "scheme": { "id": "5", "code": "STANDARD", "name": "Standard" },
  "schemeVersion": {
    "id": "32",
    "number": 4,
    "configurationReference": "19",
    "revision": 1,
    "effectiveFrom": "2026-12-01T00:00:00.000Z",
    "effectiveTo": null
  },
  "schemeAssignmentSource": "assigned",
  "service": { "code": "ADD_MONEY", "name": "Add Money" },
  "selectedGateway": {
    "code": "PREMIUM_PG_3",
    "classification": "PREMIUM",
    "priority": 1,
    "operationallyAvailable": false
  },
  "eligibleGateways": [
    {
      "code": "PREMIUM_PG_3",
      "classification": "PREMIUM",
      "priority": 1,
      "operationallyAvailable": false
    }
  ],
  "requestedAmount": "100.00",
  "charges": [
    {
      "code": "PLATFORM_FEE",
      "kind": "CHARGE",
      "effect": "PAYABLE_ADD",
      "amountPaise": "125",
      "amount": "1.25"
    }
  ],
  "taxes": [
    {
      "code": "FEE_TAX",
      "kind": "TAX",
      "effect": "PAYABLE_ADD",
      "amountPaise": "23",
      "amount": "0.23"
    }
  ],
  "totalCharges": "1.25",
  "totalTaxes": "0.23",
  "totalCustomerPayable": "101.48",
  "netMainWalletCredit": "100.00",
  "cashback": { "amount": "0.00", "amountPaise": "0" },
  "rewardPoints": "0",
  "totalMainWalletCredit": "100.00",
  "currency": "INR",
  "rounding": {
    "mode": "HALF_UP",
    "moneyUnit": "PAISE",
    "pointUnit": "WHOLE_POINTS",
    "percentPrecision": "0.0001 percent"
  },
  "calculatedAt": "2026-12-02T12:00:00.000Z"
}
```

The response includes the scheme and version, configuration ID and revision, selected and eligible PGs, requested amount, each separate charge and tax, total payable, net funded main-wallet credit, cashback, points, total main-wallet cash credit, currency, rounding policy, and calculation timestamp. This response is an immutable snapshot candidate for a payment record; payment code should persist the complete response at initiation and use that stored snapshot on callbacks.

## Payment module handoff

The current payment prototype still uses an incompatible legacy configuration contract and is not mounted. Its replacement should call the reusable service with `{ customerId: authenticatedUserId, serviceCode: "ADD_MONEY", requestedAmount, context: { gatewayCode } }`, persist the complete returned object unchanged as the initiation calculation snapshot, and use `selectedGateway.code` for the provider adapter. Provider payable amount should come from `totalCustomerPayable`; the successful callback posting must use `netMainWalletCredit`, cashback and reward points from that stored snapshot. Callback handling must never call the calculator again. The quote's `operationallyAvailable` value must be true before provider initiation; the service deliberately does not auto-select a different gateway when the selected PG is unavailable.

## Calculation and rounding

- Amounts are parsed from decimal strings into integer paise with `BigInt`; floating-point arithmetic is not used.
- Percentage inputs support four decimal places of a percent. For example, `18.0000` means 18%. A percentage rule computes `basePaise * percentageScaled / 1,000,000`.
- `HALF_UP` rounds any half-paise or half-point tie upward. `DOWN` truncates toward zero. Fixed INR rules must resolve to whole paise; values with sub-paise precision are rejected.
- Rules run in configured sequence. `PAYABLE_ADD` increases the customer's payable total; `WALLET_CREDIT_DEDUCT` reduces the funded main-wallet credit. No charge is assumed to affect either total without that explicit effect.
- Cashback is calculated and returned separately from the funded credit. The future wallet workflow should post funded credit and cashback as distinct idempotent ledger entries. Points are separate integer points and have no implied cash value.
- The active range is inclusive at `effectiveFrom` and exclusive at `effectiveTo`. Multiple matching published configs fail closed as ambiguous.

## Admin UI

There is no existing Scheme Manager admin editor or routing page in the current frontend. The secure backend API is implemented; frontend configuration remains a separate UI task. No customer payment route is mounted and the NixaSoft provider adapters remain disabled.
