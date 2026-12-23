# Admin operations

This module uses the existing admin/customer authentication guards and MySQL
connection pool. Routes are mounted under `/api/admin/operations` and
`/api/customer/operations` respectively. Validation, persistence/transaction helpers
and domain services are separated; the frontend uses shared PayTeam UI styles.

## Scope and sources of truth

- Refunds: the sidebar page reads confirmed payout wallet refunds from the
  existing ledger and their original debits. The history endpoint requires no
  operations schema tables. Earlier manual refund case records and APIs are
  retained without being displayed or counted as actual wallet credits. No
  new accounting path is introduced. The initiate-refund drawer previews an
  unresolved wallet-funded DMT payout with a matching held debit. Admins
  verify definitive failure on the provider dashboard and submit to the
  existing authenticated DMT reconciliation endpoint, which atomically
  releases the original reservation. Gateway/source refunds remain unsupported.
- Reconciliation: a unified current-status queue for PG, funded DMT and BBPS,
  with development test payouts isolated by an explicit service filter. Counts
  distinguish engine-flagged transactions from those awaiting confirmation.
  Check Status delegates eligible PG and BBPS transactions to their existing
  provider verification engines. The server resolves the stored transaction owner
  and gateway, checks configuration, and applies the existing refresh cooldown.
  An authenticated provider outcome is shown separately from recorded PayTeam
  status when financial application fails or an inconsistent historical row can
  only be queried read-only. No failed lookup is converted into a payment failure.
  Pending or deferred checks remain pending; no manual outcome or ledger override
  is exposed on this page. DMT and development payouts are view-only because
  a verified provider status adapter is not implemented. Recorded funded DMT
  outcomes remain available in history. No operations case tables required.
- Support: customer-owned tickets, public replies, admin-only notes, status,
  priority and resolution history.
- Notifications: persisted in-app announcements to one customer or an active
  customer snapshot, including read state. No external delivery or scheduling.
- Risk: review actual existing login risk signals, maintain case status and
  notes; customer restrictions remain in existing user-management controls.
- Settings: persisted customer-facing support contact, hours and notice.
  Scheme pricing, credentials and authentication policies retain their
  established controls and configuration.

## Deployment and tests

The only new schema change is `database/migrations/060_admin_operations.sql`.
It adds dedicated operational tables and append-only audit protections, without
changing existing wallet or payment tables. Back up the database before running
the existing migration runner. Apply in a test environment before deployment.

Run `npm test` from each application directory and `npm run build` from
frontend. The opt-in database integration test requires a **disposable** Oracle
MySQL 8.4 instance at 127.0.0.1:3318 with the fixture credentials specified in
the test, not application or production credentials. It creates and retains a
randomly named fixture schema; remove that schema only after inspecting results.
With both fixture flags set (`PAYTEAM_OPS_MYSQL_TEST=1` and
`PAYTEAM_OPS_LOCAL_FIXTURE=1`), run the backend test command to include it.
