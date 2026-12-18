# PayTeam environment audit

Use [backend/.env.example](backend/.env.example) as the variable inventory. Each section identifies when its keys apply. Sensitive entries are blank and marked inline. [frontend/.env.example](frontend/.env.example) contains the only application-defined browser setting. [render.env.example](render.env.example) covers a combined production web service with admin, scheme management, pricing previews and login, before activation of onboarding or financial operations.

## Loading and scope

Backend startup reads the process environment first. Dotenv fills missing values from the ignored `backend/.env` outside test mode. The migration runner loads that file separately. Never use migrations as a configuration check. Use `APP_ENV=development` locally and `APP_ENV=production` on Render. Keep `NODE_ENV` consistent when present. Only development, test and production are accepted. There is no staging branch in the loader.

| Classification | Requirements and defaults |
| --- | --- |
| Startup | Set `APP_ENV`, MySQL host, port, user and database, JWT and OTP secrets, bank key, both active encryption versions and both corresponding keys. The database must be reachable and contain the required session schema. |
| Production startup | Additionally supply DB password, HTTPS CORS origins, Redis host, password and prefix, private approved R2 settings, IDTO credentials and public HTTPS backend origin. Supply the trusted CA file for managed MySQL. Keep the R2 public URL absent. Redis connects on demand. |
| Optional | The server uses `PORT`, then `APP_PORT`, then 3000. Keep platform-assigned ports out of local settings. The frontend defaults to same-origin `/api`. Vite supplies `BASE_URL` and `DEV`. All browser-visible variables must be public. |
| Conditional | Enable only the relevant sections of the backend reference. A successful boot alone does not establish login delivery, financial eligibility, scheme publication or provider readiness. |
| Development only | Mock IDTO, isolated signature-policy overrides, local OTP console fallback and unsigned callback receipt. Keep bypasses and unsigned callbacks disabled in production. |
| Legacy | Old route switch, mapped and deferred operator policies, uniform codes, fixed T+1 compatibility overrides, PG1 callback-named status controls and MobiRoute detection key. |
| Sensitive | Never disclose passwords, access keys, provider tokens, encryption material, JWT or OTP secrets, binding secrets, signing keys or provider identifiers. Keep the ignored local file and secret files private. |

For each of `KYC_IDENTITY` and `KYC_PROVIDER_SESSION`, the active version selects `<family>_<DEV|TEST|PROD>_ENCRYPTION_KEY_V<n>`. Versions range from 1 through 65535. Preserve every historical key needed for records and backups. Preserve `BANK_ACCOUNT_ENCRYPTION_KEY` for bank data and financial recovery proofs. Never replace established values with template defaults.

## Integration decisions

- Production login needs the shared MobiRoute credentials and login template pair. Admin profile and password changes require their own pairs or approved login-template reuse. Password recovery needs `AUTH_RECOVERY_BASE_URL` and the enabled channel's delivery settings. A configured mobile recovery template takes precedence over the SMS webhook. `MOBIROUTE_API_KEY` only influences login fallback detection.
- Production live KYC requires matching production runtime settings, explicit approved trust mode, disclosures file, private media storage and the KYC SMS pair. The disclosures path can also restrict historical financial eligibility when onboarding is off. Keep any existing reviewed policy. Set `DIGILOCKER_RETURN_ORIGIN` for multiple CORS origins.
- Admin catalogue, scheme management and pricing preview flags are independent. Live availability also depends on registered database gateways, approved mappings and published scheme versions. No data changes are part of this audit.
- Silver 1, 2 and 5 use the [pay-in status policy](backend/src/modules/payments/payin/README.md). Retain provider tokens and exact status service labels for historical verification. Silver 2 uses Diamond 3 pricing and the observed pending label `Silver-3`. Silver 5 uses token-only authentication. Keep PG2 and PG5 disabled until authenticated evidence confirms all instruments and settlement semantics. Setting a status approval false alone does not disable mapped checkout.
- Each Silver gateway has independent settlement approval and optional payout-clearing JSON. Leave clearing unset without confirmed finality and approved sources. Never infer clearance from a payment status. PG3 keeps its own mapping policy and fixed service label. Premium PG3 stays paused and uses the spelling `NIXASOFT_PREMIUM_PG3_*`.
- DMT verification requires a token and evidence TTL. Payout requires a separate token, policy revision and approved modes. The verification fee waiver is prohibited. BBPS reads and status checks have separate switches. The incomplete terminal-failure contract blocks live BBPS debit even with payment flags enabled.

## Local cleanup

The local file went from 117 to 86 active names. All 83 retained settings kept their parsed values. No duplicate active names were present. Existing commented profiles stayed inactive. The four obsolete credential entries remain commented in the same ignored file to prevent loss.

| Change | Names and reason |
| --- | --- |
| Consolidated | Replaced `PAYTEAM_SILVER_PG5_ROUTES_ENABLED` with equivalent `PAYTEAM_PAYIN_ROUTES_ENABLED`. Added the two disabled status approvals shown below. |
| Unused | Removed `REDIS_URL` because the client reads individual settings. Retired `ADMIN_SETUP_KEY`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY` and `CLOUDINARY_API_SECRET` from the loaded environment. |
| Default auth limits | Removed `AUTH_BCRYPT_SALT_ROUNDS`, `AUTH_PASSWORD_MIN_LENGTH`, `AUTH_RESET_TOKEN_TTL_MINUTES`, `AUTH_LOGIN_WINDOW_SECONDS`, `AUTH_LOGIN_IP_LIMIT`, `AUTH_LOGIN_IDENTIFIER_LIMIT`, `AUTH_RECOVERY_WINDOW_SECONDS`, `AUTH_RECOVERY_IP_LIMIT`, `AUTH_RECOVERY_IDENTIFIER_LIMIT` and `AUTH_RESET_TOKEN_LIMIT`. Values matched the loader defaults. |
| Other defaults | Removed `NIXASOFT_TIMEOUT_MS`, `IDTO_SKIP_XML_SIGNATURE_VERIFICATION` and `IDTO_DEV_UNVERIFIED_DATABASE`. Signature checking stays enabled. |
| Empty or fixed policy inputs | Removed the empty-object `PROVIDER_MODE_MAP` and 24-hour `T1_MIN_DELAY_HOURS` for each prefix `PAYTEAM_PG1_`, `PAYTEAM_PG2_`, `PAYTEAM_PG3_`, `PAYTEAM_PG5_`, `PAYTEAM_PREMIUM_PG3_`. No operator mapping entries were discarded. Retain real maps wherever current or deferred verification depends on them. |
| Empty values | Removed `PAYTEAM_PG1_CORPORATE_SUBTYPES`, `PAYTEAM_PG1_UNIFORM_OPERATOR_CODES`, `PAYTEAM_PREMIUM_PG3_UNIFORM_OPERATOR_CODES`, `NIXASOFT_SILVER_PG_3_REDIRECT_URL` and `NIXASOFT_PREMIUM_PG3_STATUS_SERVICE`. |

## Render change list

This comparison uses the previous checked-in 61-key template. The actual dashboard is **UNKNOWN / BLOCKED** without an authorized inventory. The 48-key template is for a fresh deployment. Do not replace an established service's environment wholesale.

| Action | Exact settings |
| --- | --- |
| Add | `PAYTEAM_PG2_STATUS_METHODS_CONFIRMED=false`, `PAYTEAM_PG5_STATUS_METHODS_CONFIRMED=false`. |
| Keep disabled | `NIXASOFT_SILVER_PG_2_ENABLED=false`, `NIXASOFT_SILVER_PG_5_ENABLED=false`. Keep `PAYTEAM_PAYIN_CALLBACKS_ENABLED` absent or false. |
| Update | No existing template value changes. Supply the blank credentials, URLs and CA path privately. Only set `CLOUDFLARE_R2_KYC_APPROVED=true` after independent approval. The unfilled template deliberately fails startup validation. |
| Omit when equivalent | `BROWSER_SESSION_SECURE=true` is enforced in production. Omit `REDIS_PORT=6379`, `REDIS_RESP_VERSION=2` and `IDTO_SKIP_XML_SIGNATURE_VERIFICATION=false` only for those defaults. Keep the existing Redis namespace. |
| Omit for inactive onboarding only | `PAYTEAM_AADHAAR_TRUST_MODE`, `PAYTEAM_KYC_DISCLOSURES_PATH`, `MOBIROUTE_KYC_TEMPLATE_ID`, `MOBIROUTE_KYC_OTP_TEMPLATE`. Preserve configured reviewed policies and active delivery settings. |
| Omit only if already disabled and unnecessary | `PAYTEAM_PG1_CALLBACK_PRICING`, `PAYTEAM_SILVER_PG5_ROUTES_ENABLED`, `NIXASOFT_SILVER_PG_1_ENABLED`, `NIXASOFT_SILVER_PG_3_ENABLED`, `NIXASOFT_PREMIUM_PG3_ENABLED`, `NIXASOFT_DMT_VERIFICATION_ENABLED`, `NIXASOFT_DMT_PAYOUT_ENABLED`. Retain active PG1 settings. Verify worker continuity before changing either route switch. |

### Unsupported names

Remove these from PayTeam runtime settings if present after checking for external consumers. Preserve any retired credentials privately.

- The unused local names above, `IDTO_PAN_XML_TRUSTED_CERT_PATH`, `NIXASOFT_SILVER_PG_5_BASIC_AUTH`, `NIXASOFT_PREMIUM_PG3_TIMEOUT_MS` and `PAYTEAM_PG1_STATUS_INSTRUMENT_PRICING`, `PAYTEAM_PG2_STATUS_INSTRUMENT_PRICING`, `PAYTEAM_PG5_STATUS_INSTRUMENT_PRICING` have no runtime readers. Premium uses the shared timeout.
- Historical documentation mentions `NIXASOFT_CALLBACK_PROFILE`, `NIXASOFT_CALLBACK_IP_ALLOWLIST_SANDBOX` and `NIXASOFT_CALLBACK_IP_ALLOWLIST_PRODUCTION`. They cannot authenticate current callbacks.
- Migration-only token names for Silver 4 and Premium 1, 2 and 4 do not enable runtime adapters. Do not provision secrets based on seed data.
- `DMT_PAYOUT_MIN_PAISE`, `DMT_PAYOUT_MAX_PAISE`, `DMT_PAYOUT_MIN_TRANSFER_PAISE`, `DMT_PAYOUT_DAILY_MAX_PAISE` and `DMT_PAYOUT_DAILY_MAX_COUNT` occur in regression fixtures. They do not enforce runtime limits.

## Test and tooling inputs

The backend reference lists test-only names as comments. Supply them only to disposable fixtures. `S06_TEST_MYSQL_BIN`, `BBPS_TEST_MYSQLD` and `PAYOUT_TEST_MYSQLD` use their corresponding fixture roots. Catalogue and scheme tests require the guarded database identity and dedicated connection settings. Silver 5 requires both opt-in flags and isolated MySQL 8.4. CI supplies its own disposable-service flags, GitHub runtime marker and MySQL container variables. `MYSQL_ROOT_PASSWORD` is a secret. The mock certificate generator supplies signing paths to its child process. Render's `NODE_VERSION` is a platform setting.

Run `npm --prefix backend test` and `npm --prefix frontend run build`. The environment tests check the references, dynamic families, duplicate definitions, empty example secrets, isolated test bootstrap and synthetic production inputs. They do not authenticate a live provider or inspect Render.
