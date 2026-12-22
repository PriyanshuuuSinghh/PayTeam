# Historical development payouts

Unfunded execution has been retired. DMT1 only creates wallet-funded payouts.
Migration `056_dmt1_retire_unfunded_execution.sql` removes the unused singleton
budget table and blocks inserts into the old development payout table and new
non-wallet request claims. It does not delete or rewrite financial records.

## Retained data and compatibility

- `dmt_dev_unfunded_payouts`: historical provider transactions, authenticated
  owner-scoped receipts, customer transaction history, admin unresolved queue,
  beneficiary history, and protection against reuse of request keys and quotes.
- `dmt_dev_unfunded_payout_events`: historical audit evidence, including the
  security audit trigger installed by migration 053.
- `dmt_payout_request_claims`: active duplicate protection for wallet-funded
  payouts, including historical development claims. The historical enum value
  stays readable; it cannot be used for a new claim after migration 056.

The existing historical receipt API and frontend labels remain compatible.
Historical entries may represent real provider transfers. Keep unresolved
entries visible and review them against provider records without resubmitting
them, generating new wallet debits or treating them as funded payouts.

Do not drop the historical tables or remove their read/duplicate checks without
an independently reviewed data retention and reconciliation plan. The current
application does not write new historical payouts; the database guards add
defense in depth. Applying the new migration to an actual hosted database is
a separate authorized deployment operation.
