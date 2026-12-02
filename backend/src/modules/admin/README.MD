# First Admin provisioning

An operator with access to a trusted shell and the intended PayTeam database can provision the first Admin.

1. If upgrading, take the old Admin creation route off ingress before migrating. Confirm the target database and apply the backend migrations through `014_admin_bootstrap.sql` using the migration runner.
2. From `backend/`, pipe a UTF-8 JSON object with `name`, `email`, `mobile`, `companyName` and `password` from an approved secret source into `npm run bootstrap:admin`. Keep the password out of shell arguments, history, logs and version control.
3. Confirm the command reports the new account ID. It exits with an error if the database is already bootstrapped or the transaction fails.

Existing databases with an Admin are marked as already bootstrapped during migration. MySQL commits the bootstrap record, company changes and Admin account in one transaction. A failed attempt can be retried. Once committed, the record prevents a repeat even if the Admin is later deleted.

The API has no provisioning route. Remove any obsolete setup key from deployment configuration. Check whether the prior example key was ever reused and rotate it anywhere it was reused.

Set `APP_ENV` and `NODE_ENV` to the same value if you set both. For production, explicitly set the runtime to `production`.
