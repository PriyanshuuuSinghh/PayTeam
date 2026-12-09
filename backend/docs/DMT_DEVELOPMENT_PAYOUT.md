# Controlled DMT payout test

Apply migrations `039_dmt_development_unfunded_payouts.sql`, `040_dmt_development_payout_budget.sql`, `041_dmt_payout_request_claims.sql`, and `042_dmt_payout_admin_reconciliation.sql` with `npm run migrate` before deploying this code. Migration 038 must already be present. Keep the normal funded payout tables and wallet entries separate from this development test.

Set these values in the backend's local environment (do not commit the token):

```dotenv
APP_ENV=development
NIXASOFT_DMT_PAYOUT_ENABLED=true
NIXASOFT_DMT_PAYOUT_API_TOKEN=<merchant payout token>
DMT_PAYOUT_ALLOWED_MODES=IMPS,NEFT,RTGS
DMT_PAYOUT_POLICY_REVISION=office-test-1
DMT_PAYOUT_MIN_PAISE=100
DMT_PAYOUT_MAX_PAISE=10000
DMT_PAYOUT_DAILY_MAX_PAISE=30000
DMT_PAYOUT_DAILY_MAX_COUNT=3
DMT_DEV_UNFUNDED_PAYOUT_ENABLED=true
DMT_DEV_UNFUNDED_PAYOUT_MAX_PAISE=10000
DMT_DEV_UNFUNDED_PAYOUT_DAILY_MAX_PAISE=30000
DMT_DEV_UNFUNDED_PAYOUT_DAILY_MAX_COUNT=3
```

The application rejects the unfunded switch outside explicit development mode. On the payout review, leave **Provider test** off to use the funded wallet flow; turn it on to use merchant funds without a PayTeam wallet check or entry. The choice is saved in the signed payout quote and cannot be changed at Pay. The payer ID comes from the authenticated session; there is no ID list to maintain. A shared database lock enforces the development daily count and entered-amount budget across all test payers. The signed-in account must still have an approved KYC case, active published DMT pricing for its effective scheme, a currently accepted saved bank, and the selected mode and amount within policy. The browser obtains the customer's location with permission; the provider request uses the saved recipient's number and the bank's accepted holder name. The entered amount is the complete wallet debit in the funded flow; the bank receives that amount minus the published slab and instant charges. For example, ₹500 entered with a ₹15 charge sends ₹485 to the bank. An amount no greater than its charges is rejected. The provider test **does not deduct, hold, credit, or refund the PayTeam wallet**. NixaSoft may still debit PayTeam's merchant balance for a real payout.

Pay creates a durable request ID before dispatch. The adapter sends the provider request once. Immediate `TXN` or `TXF` updates the development record when its response matches; `TXP` remains pending. A network timeout or uncertain response needs manual reconciliation and is never retried automatically. A server restart retries only records still marked `READY`, meaning submission never started. The invoice reads the stored result and never starts a transfer. A persisted client request key lets the customer find an unresolved attempt without submitting another payout.

In the funded path the wallet holds the complete entered amount before dispatch. Success consumes that hold, definitive failure releases the complete entered amount, and pending or unknown outcomes leave it held for reconciliation. The provider request and the payout record use the smaller bank-transfer amount. Recheck pricing against the entered amount on confirmation; quotes created before this gross-to-net change must be replaced.

For a missing callback, an active admin can inspect the request ID on the NixaSoft dashboard and record the definitive result through `POST /api/admin/dmt-development-payouts/:requestId/reconcile` with the normal admin session:

```json
{
  "amount": "85.00",
  "status": "SUCCESS",
  "evidenceReference": "dashboard-confirmation-reference",
  "utr": "BANKREFERENCE"
}
```

Use `FAILED` for a definitive failure. `evidenceReference` must identify the dashboard observation; the operation is logged with the admin ID. `amount` is the net bank transfer from the provider request (₹85 if ₹100 was entered and the fee was ₹15). No wallet entry is changed by reconciliation. Public callbacks do not finalize this development record because the supplied callback fields do not authenticate its sender.

## Funded payout outcome resolution

An immediate provider response with a definitive `TXN` or `TXF` can complete the funded payout. `TXP` remains pending, while an uncertain submission becomes unknown; the entire entered amount remains reserved. For a later definitive result, an active admin checks the **provider dashboard** for the saved provider request ID and net bank-transfer amount. Record a definitive result through `POST /api/admin/dmt-funded-payouts/:requestId/reconcile` using the normal admin session:

```json
{
  "amount": "84.00",
  "status": "SUCCESS",
  "evidenceReference": "dashboard-transaction-reference",
  "utr": "BANKREFERENCE"
}
```

The amount is the net bank transfer, not the entered wallet debit. `SUCCESS` requires a UTR. For a confirmed failure, send `FAILED` and omit `utr`. The server matches the request ID, net amount, DMT dispatch record and current unresolved state. A matching repeat is harmless; a contradictory outcome is rejected. In one database transaction it records the admin ID and dashboard reference, then consumes the funded reservation on success or releases the entire entered amount on failure. The customer receipt and transaction history read the stored state on refresh. The provider reference and UTR appear on the funded receipt when known.

The admin page at `/admin/reconciliation` lists submitted funded and development payouts that are still Pending or Unknown. It shows the provider request ID, net bank transfer, entered amount, and provider reference when saved. An admin checks the NixaSoft dashboard, selects the outcome, enters the dashboard reference and UTR for success, then types the request ID and confirms. The page submits to the relevant admin endpoint and reloads the queue. A development test submitted in a different environment remains visible but cannot be resolved there when the development payout capability is disabled. The API supports 20 records per page; refresh after resolving an item to see current status.

The callback fields supplied so far (`requestId`, `status`, `amount`, `orderId`, `utr`) establish which payout a notification refers to, but do not authenticate its origin. This patch does not expose an unauthenticated endpoint that could settle a funded wallet. Automatic callback processing remains **blocked** until NixaSoft supplies a verifiable callback authentication contract or a documented provider status lookup. Do not convert a notification alone into a wallet credit or release. Until then, use the dashboard check and admin reconciliation above for later outcomes.

Before production rollout, disable `DMT_DEV_UNFUNDED_PAYOUT_ENABLED`, provide a proven source of wallet funding, test the existing funded hold/finalize/release path, and establish a trusted callback or status reconciliation contract. Production startup rejects the unfunded switch.
