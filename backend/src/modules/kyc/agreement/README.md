# Step 6 - PayTeam customer agreement

The backend reads the approved agreement from the JSON file referenced by
`PAYTEAM_KYC_DISCLOSURES_PATH` when live KYC is enabled. Use the same approved
agreement on localhost and Render. See [deployment settings](../../../../../RENDER_TESTING.md).
The disclosure version and agreement version are independent.

## Customer API

Both requests require authentication and a single active customer's KYC case.

1. `GET /api/kyc/agreement` returns `agreementCode`, `agreementVersion`, `title`,
   `content`, `isAccepted` and `acceptedAt`. Render the returned document verbatim.
   Acceptance is scoped to the case, exact code and exact version.
2. After explicit consent, send `POST /api/kyc/agreement/accept` with `accepted`
   set to true and the returned `agreementCode` and `agreementVersion`. The only
   supported code is `PAYTEAM_CUSTOMER_AGREEMENT`. A pending case must have
   completed media uploads. The response includes `accepted`, both identifiers,
   `acceptedAt` and `steps_completed`.
3. On `409 AGREEMENT_VERSION_MISMATCH`, reload the document and collect fresh
   consent. A completed step alone cannot prove acceptance of new terms.
   Missing terms block both endpoints and submission with `503 AGREEMENT_NOT_CONFIGURED`
   when the service is running. Invalid reviewed deployments fail startup.

A media restart requires explicit confirmation again. The original acceptance
timestamp remains intact and step 6 records the new completion. A new version
gets its own row. Preserve all historical records, including development
acknowledgements. Those acknowledgements cannot authorize financial activity.

Submission and approval require current terms. Reviewed evidence failures use
`409 KYC_EVIDENCE_REQUIRED` with `errors[0].reason` set to `REVIEW_REQUIRED`,
`REVERIFICATION_REQUIRED`, `BANK_VERIFICATION_REQUIRED` or `AGREEMENT_REQUIRED`.
Financial access retains the separate `403 FINANCIAL_KYC_REQUIRED` contract.
