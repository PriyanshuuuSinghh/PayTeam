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

## DMT1 Phase 2 confirmation contract

Customer payout initiation now has two operations:

1. POST `/api/dmt/payout-preview` with recipientId, beneficiaryId, amount
   and mode. Display the returned charges, transfer amount and expiry.
2. POST `/api/dmt/payout-pay` with previewId, fingerprint, mode,
   recipientNumber, emailId, latitude and longitude, and an Idempotency-Key
   header. This confirms the exact preview; no separate review or quote API
   is required. Use the original key for uncertain results.

The server rechecks the stored preview and current pricing, beneficiary
evidence, KYC, execution policy, contact, wallet and clearing eligibility.
It reserves funds and persists the final financial snapshot in one
transaction. Migration 057 adds a nullable unique reference from that
internal snapshot to its original preview. Existing quotes and historical
payouts are unchanged. Refresh previews generated before Phase 2.
The former DMT review and quote endpoints are removed; generic payment
quote APIs and historical receipt reads are not changed.

Submission and administrative reconciliation share a per-request MySQL
session lock. The provider call happens outside a SQL transaction, but the
lock is held through recording its outcome. The expired-submission recovery
path also takes this lock. Admin settlement of an existing funded payout
does not require the customer's current KYC; new initiation still does.
If submission may have reached the provider, keep the reservation until
a definitive outcome is established. A lost DB session releases its lock;
the durable submission marker still prevents resend, and a missing provider
record or timeout alone is not authority to refund. Automated provider
status verification is a separate phase.

## DMT1 Phase 2.1 module ownership

The routes and controller composition remain at the payout root. Recipient
management, beneficiary management and bank verification, transfer preview and
confirmation, dispatch, provider adapters, reconciliation, historical reads and
financial persistence are in their respective payout subdirectories. The shared
MySQL payment repository composes these implementations using its existing
guarded transaction function; the public repository interface is unchanged.

Confirmation reads KYC, the effective scheme, the owned beneficiary, current
verification evidence and published DMT pricing once under the wallet
transaction's locks. It reconstructs the accepted preview fingerprint and
evaluates execution policy against those same locked inputs. The confirmed
snapshot, request claim, debit, ledger, eligibility hold and outbox still
commit atomically. The quote expiry condition is checked again before the
financial write. Separate dispatch transactions still revalidate current KYC,
funding and verification evidence; reconciliation does not depend on current
customer KYC. Middleware remains an independent early rejection boundary.

### Migration compatibility across development branches

This code-only refactor does not change the migration runner, migration names
or SQL. The feature branch contains `056_dmt1_retire_unfunded_execution.sql`
and `057_dmt1_confirmed_preview.sql`. A development database that already
applied DMT V3 `056_dmt_v3_recipients.sql` and
`057_dmt_v3_beneficiaries.sql` must retain the exact applied files; the two
DMT1 migrations were locally applied as 058 and 059 in that environment.
Do not bypass the missing-file/checksum guard, edit schema_migrations or
reapply either DMT1 DDL under another filename. Resolve the migration history
as a separately reviewed compatibility task, preserving the exact applied
files and checksums before running migration commands on that database.
