# Security logs

## Development setup

Apply migrations `052_security_logs.sql` and `053_security_log_hardening.sql`
using the existing migration runner before starting the modified backend. These are new pending migrations after main's 051. If the original 044/045 from UI-anal were ever applied, stop and reconcile the migration history before running migrations. Apply
registration OTP and the first security-log patches before this hardening patch.
The Login Logs and Admin Activity Logs pages are available under System.

- `GET /api/admin/login-logs`: authentication outcomes by default. Select Stage
  to inspect accepted OTP requests, OTP resends (accepted or rejected), or all
  events. Rejected initial credential/registration requests remain failed
  authentication outcomes. OTP issuance is never counted as a completed login.
- `GET /api/admin/activity-logs`: filter by committed database changes or HTTP
  outcomes. Both are distinct records; a successful API call can be a no-op,
  and a committed change may remain even if later response delivery fails.
- `GET /api/admin/security-logs/health` returns the current server's HTTP
  journal counters, storage availability and retention review status. The
  panel reads once on page entry and on manual refresh. Opening Details,
  searching and changing pages do not trigger additional health checks.
- All endpoints require a currently active Admin. Filters are evaluated on the
  server; dates are IST and timestamps are stored in UTC. Default is the last
  seven calendar days. Maximum filter range is 90 days; sizes are 10/25/50/100.
- Existing 044 records remain HTTP outcomes. Transaction mirrors and OTP stage
  history begin after 045; no historical events are fabricated or backfilled.

## Network and location

Audit records, authentication rate limits and KYC OTP rate limits use a
shared, normalized client IP derived from Express's trusted proxy policy.
IPv4-mapped IPv6 and alternate spellings of the same IPv6 address share the
same canonical address. By default forwarding headers are ignored.

### Local development

For direct access to the backend, leave `PAYTEAM_TRUSTED_PROXIES` blank.
If the Vite development server runs on the same trusted computer and proxies
all browser API requests, set `PAYTEAM_TRUSTED_PROXIES=::1,127.0.0.1` in the
backend's local environment and restart both processes. Vite replaces incoming
forwarding headers with the actual browser connection address. Use this
configuration only when other processes on that computer are trusted.
A browser on the same computer genuinely has a loopback address (`::1` or
`127.0.0.1`); a LAN browser accessing Vite will have its LAN address.
No browser-supplied or externally looked-up public IP is substituted.

### Render / production reverse proxy

Render's public ingress forwards client addresses through its reverse proxy
chain. The exact trusted addresses and header behavior must be verified for
the deployed service before enabling proxy trust. See
https://render.com/articles/how-render-handles-ddos-attacks and
https://expressjs.com/en/guide/behind-proxies.html.

Set `PAYTEAM_TRUSTED_PROXIES` in the backend service environment to the
comma-separated exact addresses of verified, exclusively trusted proxy hops,
including the immediate connection peer. For example, if the verified ingress
peer is exclusively a loopback proxy, its exact address may be `::1` or
`127.0.0.1`. Do not assume loopback trust just because the service is hosted on
Render. Each trusted proxy must replace untrusted forwarding headers or append
the actual observed preceding address. Express walks the chain from the socket
toward the client, stopping at the first untrusted hop. A fixed hop count,
trust-all, arbitrary CIDRs, and independently supplied CF-Connecting-IP,
True-Client-IP, X-Real-IP or Forwarded headers are not accepted. If there is a
private ingress or other route that can bypass these safeguards, do not trust
its peer. If the proxy topology cannot be established, leave the setting blank
rather than allowing clients to evade rate limits with forged IP headers.

After applying the verified configuration, use a separate test account to
generate new login records from two different networks and compare each
recorded address with the corresponding network's actual public IP. Repeat a
controlled login request with an intentionally forged X-Forwarded-For and
CF-Connecting-IP header and verify the record is unchanged. Do not enable the
setting in production until the ingress contract has been validated.
If records show an intermediate proxy, verify the remaining chain with the
hosting provider before adding any further addresses. No old records are
rewritten, and no database migration is required.

The first line of the login and admin activity log cell shows the recorded
address. PayTeam does not query a third party for the machine's public IP.

The second line shows the available city, state and country in that order.
A dash means that no names were available. A place name describes the
browser's reported location at authentication time. The IP address and KYC
profile are never used to assign a city. Device reports can be inaccurate or
spoofed, especially near a municipal boundary.

Login and registration wait up to 250 ms for a quick browser reading. The
request can finish for up to 15 seconds while the user enters an OTP.
Verification and resend reuse the reading when available for that challenge.
Neither waits for permission or prompts again. Permission is optional.

The backend matches the existing two-decimal coordinates against an offline
index of Indian municipal boundaries. A point must match a single named place.
For new records the server stores the names alongside the existing coordinates.
For older records it fills compatible missing names for display only. This
leaves the append-only journal intact. Search matches stored names only.
The log list API excludes latitude, longitude and accuracy. The backend
continues to use the saved coordinates for its existing risk checks.

For uncovered points, only authentication outcomes can use the existing
optional company-controlled HTTPS Nominatim-compatible `/reverse` endpoint.
Keep `PAYTEAM_GEOCODER_APPROVED=false` unless the company approves the provider,
data handling and attribution. An approved provider must also have
`PAYTEAM_GEOCODER_URL` configured. No network lookup is enabled by default.
Reads never contact the provider.

### Check the display

1. Allow location on localhost or HTTPS and finish a login. With the browser
   test position set to 23.02, 72.57 the row should show the observed IP above
   **Ahmedabad, Gujarat, India**.
2. Deny location and start a new login. Authentication should still succeed
   and the location line should show a dash. Check older rows with no coordinates
   and verify that no location was inferred from a loopback address.
3. Confirm the log response contains no coordinates and that Admin Activity
   Logs still shows the recorded IP alone.

### Offline data maintenance

The bundled `indiaCities.json` uses the Swachh Bharat Mission (Urban)
[urban local body boundaries](https://bharatlas.com/view/sbm_ulbs)
provided by Bharatlas under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).
The index covers a subset of municipalities in India. Rural areas, gaps,
ambiguous overlaps and positions outside the index remain unmatched.
The data ships only with the backend. No download is needed during setup or login.

To rebuild, save the [source GeoJSON](https://data.bharatlas.com/boundaries/sbm-ulbs/SBM_ULBs.geojson)
locally and run `node scripts/build-login-cities.js path/to/SBM_ULBs.geojson`
from the backend directory. The script cleans municipal labels and indexes
the two-decimal points inside each polygon. Review the diff and run the log
tests before using an updated dataset. The source SHA-256 for this version
is `048b360970791736b878665c0afb0af5d91e8f3da6fcc280ecc088249f835146`.

## Transactional administrative evidence

Migration 045 mirrors these existing transaction-bound records into the
append-only `admin_activity_logs` table using database triggers:

- Admin KYC approvals/rejections (`kyc_status_history`).
- Customer contact/profile changes, password resets and account status changes
  (`account_security_events`). Non-contact profile writes now record an event
  inside the existing update-user transaction too. The migration extends the
  event enum with the two status events already used by the service and the
  new `profile_updated` event.
- Admin profile/password OTP consumption (`admin_account_otp_challenges`),
  in the same transaction as the verified operation.
- Scheme audit and per-customer assignment events (`scheme_audit_events`,
  `scheme_assignment_history`), including publication and pricing changes.
- PG5 manual T+1 funding, funded DMT reconciliation and development DMT
  reconciliation (existing funding/reconciliation event tables).

A mirror insert failure aborts the source statement and the existing service
must roll back the transaction. An operation that creates multiple source
records can create multiple committed activity records. No request IP, HTTP
status, rejection reason, pricing JSON, password, OTP, or provider evidence
is fabricated or copied into a committed record. The journal describes the
committed operation, not whether a customer's payout ultimately succeeded.

These triggers require the existing migration account's trigger privileges.
Verify the new migration on disposable MySQL 8.4 before using the hosted
configuration. DDL is not atomic across the entire migration: if a migration
fails, inspect the schema and recorded migration history before retrying;
never edit an applied migration or reset the hosted database.

## Authentication reliability and monitoring

The allowlisted JSON response journal attempts an audit write before sending
its response. The wait is bounded to 2.5 seconds, including queueing and optional
metadata lookups. At most six jobs run concurrently, leaving capacity in the
existing ten-connection MySQL pool; up to 32 jobs may wait. A timed-out job can
still complete later. A saturated queue rejects further audit jobs and reports
a generic operational error. Authentication is deliberately fail-open for
journal failures; the sensitive admin business transactions above are not.

The health endpoint shows saved, failed, timed-out, saturated, queued,
in-progress and metadata-unavailable counters, the process start time and last
issue time. These are process-local counters, not a durable multi-instance
monitor. An event can count as both timed out and subsequently saved. They
cover the HTTP journal, not every database trigger failure. Configure the
production log collector to alert on `[PayTeam security audit] failed`,
`timedOut`, `saturated`, and on database errors from the transactional services.
Review health after deployments and during incident handling. The endpoint
itself requires the database to authenticate the administrator; external
monitoring is required during a complete database outage. No periodic client
polling or new background worker is introduced.

This is stronger than after-response logging but not a durable authentication
outbox: process crashes, database failure, saturation or lock failure can still
cause missing HTTP events. The journal does not assert that an HTTP response
was received by the client. Unknown account attempts and invalid/expired
registration tokens can lack mobile/user ID; identifiers are never guessed.
An account ID on a failed attempt is the attempted account, not the actor.
Malformed JSON rejected before the audit middleware is outside its scope.
The HTTP journal is disabled in test mode by default; injected dependencies
exercise it without accessing real services. Database integration tests use
an explicitly provisioned disposable fixture.

## Suspicious authentication activity

Account and non-loopback IP scope locks are acquired in a deterministic order
using MySQL advisory locks on the same pooled connection that reads recent
history and inserts the event. The fifth recorded failed outcome within ten
minutes can therefore observe the previous four even across concurrent Node
processes using the same MySQL primary. A lock failure is reported instead of
silently writing an unlocked risk decision. Lock names contain hashed scope
values, not raw identifiers. OTP-only events are excluded from this rule.
Changed device/browser family and a substantial reported location change are
still heuristic signals, never proof of identity or automatic blocking.
A denied location permission is not suspicious. Database failover, missing
journal records, and independent MySQL primaries can still affect detection.

## Retention and append-only access

Both new log tables reject UPDATE and DELETE through database triggers.
Use a separately controlled migration account for DDL; the application account
must not have DROP, ALTER, TRIGGER, or other privileges that bypass these
protections. Grant only necessary runtime privileges and maintain the trigger
definer's access. Database owners and compromised privileged accounts are
outside this append-only guarantee. No ordinary application API can edit,
delete, or purge a record.

IPs, mobile numbers, and coordinates are personal data. Before production,
obtain company approval for the retention period, authorized viewers, legal
holds, archival requirements, deletion authority and audit review ownership.
Once approved, set `PAYTEAM_SECURITY_LOG_RETENTION_DAYS` to the approved number
of days (30–3650). Blank means unconfigured. The health endpoint checks the
oldest record in both tables against the cutoff and reports `review_required`
when one exceeds it. It performs no deletion. Review retention regularly.

Retention enforcement is intentionally not automatic: a separately authorized
maintenance plan must specify the records, backup/archive and legal-hold
checks, limited maintenance credentials, the reviewed append-only protection
changes, and post-maintenance verification. Do not disable protections or
purge live records through the normal runtime account. No retention period,
purge, or production alert destination is approved by this patch.

No raw passwords, OTPs, login tokens, arbitrary request payloads or provider
error messages are persisted by the security-log feature.
