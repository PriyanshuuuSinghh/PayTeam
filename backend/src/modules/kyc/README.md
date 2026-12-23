# PayTeam KYC developer guide

KYC has seven customer steps followed by admin review. The server owns verification,
step completion and financial-service eligibility. Do not infer completion from
browser storage, popup closure, a provider URL, or a local success flag.

## Where to read the code

- `backend/src/modules/kyc/kyc.routes.js`: mounts step routes, returns explicit unavailable-integration errors,
  applies one authentication guard and customer/consent checks to each enabled live
  customer route. The DigiLocker callback remains separate and state-bound.
- `basic-details/`: personal/business details and Step 1 OTP; Redis challenge state,
  MySQL completion.
- `document-verification/aadhaar/`: Step 2 service, document parser and identity
  persistence.
- `document-verification/digilocker/`: provider client, callback, session state,
  reference keys, XML trust and verification workflow.
- `document-verification/pan/`: Step 3 direct IDTO PAN verification and persistence.
- `bank-details/`: Step 4 preview/confirm and encrypted bank data.
- `media/`: Step 5 authenticated uploads, recovery and rejected-case restart.
- `agreement/`: Step 6 current version acceptance.
- `submission/`: Step 7 eligibility, transactional submission, status projection.
- `status/`: authoritative case/step progress and masked document display data.
- `liveKycConfig.js` validates provider settings and consent. Production
  requires a reviewed deployment document. See the hosted KYC activation
  checklist in [RENDER_TESTING.md](../../../../RENDER_TESTING.md).

The frontend lives in `frontend/src/myapp/kyc/`:

- `KycVerification.jsx`: wizard coordination, navigation and shared form state.
- `steps/`: rendered components for Steps 1–7.
- `components/`: shared disclosure, stepper, success/rejection views and media capture.
- `hooks/useBasicDetailsOtp.js`, `useAadhaarVerification.js`,
  `usePanVerification.js`, `useBankVerification.js`, `useMediaUploads.js`:
  step-specific request/state logic.
- `kycApi.js`: Axios calls including `getKycOverview`, which requests the combined
  case/submission/consent snapshot and conditionally loads media and bank status.
- `utils/kycFlow.js`: pure interpretation of authoritative progress; inconsistent
  submission state fails closed.

## API map

All paths below have prefix `/api/kyc`. Customer browser requests use the existing
authenticated session. Live customer mutations require the current consent header
where applicable. No credential or full identity data should be included in logs.

| Step   | Endpoint                           | Responsibility                                             |
| ------ | ---------------------------------- | ---------------------------------------------------------- |
| Shared | GET /status?includeSubmission=true | Progress, submission and consent snapshot                  |
| 1      | PUT /basic-details                 | Save basic details                                         |
| 1      | POST /basic-details/request-otp    | Request challenge                                          |
| 1      | POST /basic-details/verify-otp     | Verify challenge and complete Step 1                       |
| 2      | POST /digilocker/aadhaar/initiate  | Create state-bound provider authorization                  |
| 2      | GET /digilocker/callback           | Public provider redirect; validate state, fetch and verify |
| 2      | GET /digilocker/aadhaar/status     | Authenticated verification status                          |
| 2      | GET /aadhaar/details               | Authenticated verified display details                     |
| 3      | POST /pan/verify                   | Verify PAN directly through IDTO                           |
| 4      | POST /bank-details/verify          | Verify account and issue preview token                     |
| 4      | POST /bank-details/confirm         | Confirm preview and persist verified account               |
| 4      | GET /bank-details                  | Restore masked bank details                                |
| 5      | POST /media/upload                 | Upload one required asset                                  |
| 5      | GET /media/status                  | Restore confirmed assets                                   |
| 5      | POST /media/restart                | Reopen a rejected case at Step 5                           |
| 6      | GET /agreement                     | Load current agreement                                     |
| 6      | POST /agreement/accept             | Record acceptance                                          |
| 7      | POST /submit                       | Validate all required steps and submit                     |

The capabilities endpoint and legacy GET /submit, GET /submission-status and
PUT /bank-details routes have been removed. Use the consolidated status response
(data.submission and data.consent), and the bank verify/confirm flow. PAN uses
direct IDTO verification; the browser trusts the committed Step 3 response.
Integration readiness is checked on the server; missing approved consent text
still prevents consent-dependent actions. DigiLocker returns in the same tab, and
the combined KYC overview restores server-confirmed progress.

## Agreement and final submission

- Live KYC reads approved terms from the JSON file referenced by `PAYTEAM_KYC_DISCLOSURES_PATH`. Disclosure and agreement versions are independent. Use the same approved agreement on localhost and Render.
- Display the agreement returned by the API verbatim. Obtain explicit consent and send the exact returned agreement code and version; acceptance is scoped to the KYC case and version. On `409 AGREEMENT_VERSION_MISMATCH`, reload the terms and obtain fresh consent. Missing terms block agreement and submission with `503 AGREEMENT_NOT_CONFIGURED` when applicable.
- Media restart requires renewed confirmation. Preserve the original acceptance timestamp and all historical acceptance records; a new version has its own row. Development acknowledgements cannot authorize financial activity.
- Submission requires Steps 1–6 and current terms. Missing steps fail with `400 INCOMPLETE_KYC_STEPS`; reviewed evidence failures use `409 KYC_EVIDENCE_REQUIRED` with the relevant review, reverification, bank or agreement reason. Financial access retains the separate `403 FINANCIAL_KYC_REQUIRED` contract.
- Final submission updates the KYC case to submitted, completes Step 7 and records the status history transactionally. Submission readiness and progress come from `data.submission` in the consolidated status response; submission does not itself confer approval.

## Aadhaar callback URL

`PUBLIC_BACKEND_URL` is an HTTPS origin, not a complete callback URL.
`backend/src/config/env.js` derives the fixed path `/api/kyc/digilocker/callback`.
Ngrok is not required by the application code; a company-approved stable HTTPS
staging origin can replace a tunnel. The receiving backend must use the same
verification session store and provider/security configuration as initiation.
Confirm provider allowlisting and any payment callback dependencies before switching.
Set `DIGILOCKER_RETURN_ORIGIN` to the exact frontend origin in `CORS_ORIGINS`.
If there is only one configured CORS origin, the callback can use it directly.
Do not expose a development backend handling real identity data without approval.
Do not disable live-KYC restrictions or XML trust checks to make deployment work.

## Verification before merging

Run backend `npm test`, frontend `npm test`, `npm run lint` and `npm run build`
with the project's supported Node version. Test all seven steps with approved
test identities; test expired/replayed callbacks, provider failures, unauthorized
requests, consent mismatch, refresh, rejected-case restart, and financial access
before and after approval. Verify the same-tab return and manual status recovery.
