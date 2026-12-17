# PayTeam customer account management

Customers register through `POST /api/auth/register`. That flow creates the customer, default scheme assignment, wallet and initial KYC case in one transaction. The old authenticated create-user endpoint and descendant-role lookup are retired.

| Method | Endpoint | Purpose |
| --- | --- | --- |
| GET | /api/users | Customer directory (existing filters and pagination) |
| GET | /api/users/:id | Admin-only customer detail |
| PATCH | /api/users/:id | Admin-only customer profile update |
| PATCH | /api/users/:id/status | Admin-only activation/deactivation |
| POST | /api/users/:id/reset-password | Admin-only customer password reset |

Customers use `GET /api/auth/me` for their own profile. Admins edit their own profile/password using the separate admin OTP flow.

See [read APIs](./get-user/README.md) and [updates](./update-user/README.md). Password reset validates the new password and confirmation, locks the actor and customer, writes a bcrypt hash, revokes existing credentials and records an audit event. It no longer depends on parent_id.

The directory's existing compatibility filters are unchanged pending its separate review. No database tables or historical records are removed.

Run `node --import ./src/modules/auth/setupEnv.js --test tests/user.test.js tests/update-user.test.js` from backend.
