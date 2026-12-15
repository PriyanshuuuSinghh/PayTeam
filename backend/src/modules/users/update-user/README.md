# Admin Update User API

## Overview

The Admin Update User API allows an authenticated administrator to update an existing user's profile information. It supports partial updates, so only the fields provided in the request are modified.

Only active administrators may update customer accounts (`role_id = 2`). The administrator's role is checked within the transaction. Admin self-edits require the separate OTP flow; other admin accounts cannot be edited through this route.

## Endpoint

`PATCH /api/users/:id`

Example:

`PATCH http://localhost:3000/api/users/15`

## Authentication

A valid browser session or access token is required.

Headers:

```http
Authorization: Bearer <your_access_token>
Content-Type: application/json
```

## Allowed Fields

| Field | Description |
|---|---|
| `name` | User's name |
| `email` | User's email address |
| `mobile` | User's mobile number |
| `shopname` | Shop or business name |
| `address` | User's address |
| `state` | State |
| `city` | City |
| `pincode` | Postal code |

Fields omitted from the request remain unchanged. Fields outside the allowed list cannot be updated through this endpoint.

## Example Request

```json
{
  "name": "Updated User",
  "email": "updated@example.com",
  "city": "Vadodara"
}
```

## Expected Responses

- `200 OK` — User updated successfully.
- `400 Bad Request` — Invalid user ID or request fields.
- `401 Unauthorized` — Missing or invalid authentication.
- `403 Forbidden` — Authenticated user is not an administrator.
- `404 Not Found` — Target customer does not exist or is not a customer account.
- `409 Conflict` — Email or mobile number already belongs to another user.

## Security

- Requires authentication.
- Checks the administrator's role against the database.
- Rejects unsupported fields, including role and status changes.
- Returns the updated user's safe profile rather than password data.
- Uses a database transaction for the update operation.

Contact changes clear verification timestamps, increment token version, invalidate outstanding password-recovery credentials and record a security event. Unchanged normalized contacts are not written again. Verified old destinations receive change notices where configured.

## Customer account status

`PATCH /api/users/:id/status` accepts exactly `{ "status": "active" }` or `{ "status": "inactive" }`. Only an active administrator can change a customer account. Blocked and unchanged states return 409. The update increments the token version, records a security event and invalidates the directory cache after commit.
