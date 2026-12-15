# PayTeam

PayTeam is a B2C fintech platform developed at Nexasoft Technologies, designed to provide secure digital onboarding, identity verification, payment services and financial management through a unified platform.

## Key Features

### Customer Portal
- Secure registration and OTP-based authentication.
- Seven-step digital KYC verification.
- Add Money and Domestic Money Transfer (DMT).
- Wallet management and Coins rewards.
- Transaction history, invoices and financial reports.

### Admin Portal
- Customer management and KYC approval.
- Scheme management and configurable pricing.
- Payment monitoring and reconciliation.
- Business analytics and financial reporting.
- Platform health monitoring.

## Technology Stack

| Technology | Purpose |
|---|---|
| React.js, Vite | Frontend |
| Redux Toolkit | State management |
| Tailwind CSS | UI styling |
| Axios | API communication |
| Node.js, Express.js | Backend |
| MySQL | Database |
| Redis | Caching, OTP and rate limiting |
| JWT, bcryptjs | Authentication and security |
| Cloudflare R2 | Secure media storage |
| IDTO, DigiLocker | Identity verification |

## Project Structure

- `frontend/` — Customer and admin web applications.
- `backend/` — REST APIs, business logic and provider integrations.
- `backend/database/` — Database schema and migrations.
- `backend/docs/` — Technical documentation.

## Security

PayTeam uses role-based access control, OTP verification, encrypted sensitive information, secure session management and server-side financial validation.

Financial services are restricted until customers complete KYC and receive approval.

## Project Status

Currently under active development and integration testing, with a focus on security, performance, scalability and maintainability.

---

**Developed at Nexasoft Technologies.**
