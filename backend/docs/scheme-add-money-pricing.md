# Legacy Add Money pricing (retired)

PayTeam uses published operator pricing for customer pay-in. The separate effective-dated Add Money calculation and configuration-write endpoints are retired. Historical configuration reads remain available to active administrators at `GET /api/admin/schemes/:schemeId/versions/:versionId/add-money/:serviceCode`.

Existing database records, migrations and compatibility checks are retained. Do not drop legacy tables or reinterpret historical charges. Before migrating a scheme with effective-dated legacy configurations, review its published pricing and existing payment records. Configure supported gateway operators through Scheme Manager instead.
