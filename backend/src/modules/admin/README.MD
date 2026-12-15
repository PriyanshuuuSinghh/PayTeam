# First Admin provisioning

An operator with access to a trusted shell and the intended PayTeam database can provision the first Admin.

1. If upgrading, take the old Admin creation route off ingress before migrating. Confirm the target database and apply the backend migrations through `014_admin_bootstrap.sql` using the migration runner.
2. From `backend/`, run `npm run bootstrap:admin` in a terminal. Enter the name, email, mobile and company, then enter and confirm the masked password. Press Ctrl+C during a prompt to cancel before provisioning starts.
3. Confirm the command reports the new account ID. It exits with an error if the database is already bootstrapped or the transaction fails.

For automation, pipe a UTF-8 JSON object of at most 16 KiB with `name`, `email`, `mobile`, `companyName` and `password` from an approved secret source into the same command. Keep credentials out of shell arguments, history, temporary files, logs and version control.

Existing databases with an Admin are marked as already bootstrapped during migration. MySQL commits the bootstrap record, company changes and Admin account in one transaction. A failed attempt can be retried. Once committed, the record prevents a repeat even if the Admin is later deleted.

The API has no provisioning route. Remove any obsolete setup key from deployment configuration. Check whether the prior example key was ever reused and rotate it anywhere it was reused.

Set `APP_ENV` and `NODE_ENV` to the same value if you set both. For production, explicitly set the runtime to `production`.
