# CampusKart — Verified Student Marketplace

CampusKart is a multi-college marketplace where **verified students** buy, sell, swap and rent pre-owned campus essentials. Every account is verified against a college ID card, and every transaction is completed in person (cash or UPI) using a one-time handover code.

> CampusKart never holds payments, deposits or escrow. Money changes hands directly between students.

---

## Table of Contents

- [Features](#features)
- [Tech Stack](#tech-stack)
- [Project Structure](#project-structure)
- [Getting Started](#getting-started)
- [Environment Variables](#environment-variables)
- [Available Scripts](#available-scripts)
- [How It Works](#how-it-works)
- [Admin Capabilities](#admin-capabilities)
- [Data Model](#data-model)
- [Security](#security)
- [Testing](#testing)
- [Known Limitations](#known-limitations)
- [License](#license)

---

## Features

**For students**
- ID-verified registration with local OCR and strict field matching
- List items with 3–5 photos; buy at asking price, make an offer, or propose a swap
- Counter-offers with a bounded price range
- Secure in-person handover using a 6-digit, single-use, 30-minute code
- Auto-generated PDF receipts for sales, bundles and rentals
- Bundles of 2+ items with a configurable discount (default 40%)
- Deposit-free rentals with date-window booking and overlap protection
- Semester kit: cheapest listings for every subject in your branch and semester
- Wishlist, ratings and in-app notifications

**For admins**
- Dashboard, ID verification review, reports and fraud flag management
- User search and block/unblock, rental and bundle oversight
- College, email-domain, campus meetup place and OCR field-map management
- Branch/semester-scoped subject management and a full audit log

---

## Tech Stack

| Layer | Technology |
| --- | --- |
| App | Next.js 16.4 (App Router), React 19, TypeScript 7 |
| API | Single dispatcher: `POST /api/action/:name` (same-origin guarded) |
| Database | PostgreSQL 16 + Prisma 7.10 (`@prisma/adapter-pg`) |
| Auth | DB-backed sessions, HttpOnly `ck_session` cookie, scrypt password hashes |
| ID verification | Tesseract.js OCR + strict field matching + admin review |
| Email | Nodemailer (SMTP); JSON-line `storage/mail.log` fallback when SMTP is unset |
| Uploads | `sharp` validation and normalisation, HMAC-signed private file URLs |
| Receipts | PDFKit, stored privately and served via signed URLs |
| Testing | Vitest (unit), Playwright (E2E) |

Roles: `STUDENT`, `ADMIN`, `SUPER_ADMIN` (has every admin capability).

---

## Project Structure

```
src/
├── app/
│   ├── page.tsx                      # React shell that mounts the UI
│   ├── [...path]/page.tsx            # Hash-route catch-all (same shell)
│   └── api/
│       ├── action/[name]/route.ts    # Action dispatcher (JSON or multipart)
│       └── files/[...path]/route.ts  # Public files + signed private files
├── ui/
│   ├── app.js                        # UI renderer (hash router, screens)
│   └── api.js                        # Browser client (session, forms, JSON)
├── server/
│   ├── actions/                      # auth, catalog, trade, rentals, admin
│   ├── services/                     # verification, activation, receipts
│   └── views.ts                      # Response serializers
└── lib/                              # db, auth, crypto, storage, ocr, mail, otp, ...
prisma/
├── schema.prisma                     # Data model (source of truth)
├── migrations/                       # Applied SQL migrations
└── seed.mjs                          # Colleges, categories, branches, settings, admin
docs/
└── ui-api-contract.md                # Action names and response shapes used by the UI
```

Every UI screen calls one named action. The dispatcher accepts JSON or `multipart/form-data`, resolves the handler and returns the response shape the UI expects (see `docs/ui-api-contract.md`).

---

## Getting Started

### Prerequisites

- Node.js 20.19+ (22 and 24 also work)
- PostgreSQL 16 (local or hosted)
- No external API keys are required

### 1. Clone and install

```bash
git clone https://github.com/<your-username>/CampusKart.git
cd CampusKart
npm install
```

### 2. Configure environment

```bash
cp .env.example .env        # Windows PowerShell: Copy-Item .env.example .env
```

Set at minimum:

```dotenv
DATABASE_URL="postgresql://USER:PASSWORD@127.0.0.1:5432/campuskart?schema=public"
SESSION_SECRET="<32+ random characters>"
```

Optionally set `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` to create the first `SUPER_ADMIN` during seeding.

### 3. Set up the database

```bash
npx prisma migrate deploy
npx prisma generate
npm run db:seed
```

Seeding is idempotent and creates:

- 14 Lavale colleges: SIT, SIBM, SIMC, SIDTM, SSBF, SSBS, SSVAP, SSCA, SSSS, SCON, SIHS, SSODL, SMCW, SCRI
- 10 categories, 6 branches and platform settings
- The first super admin (from `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD`)

> **Not seeded by design:** college email domains and academic subjects. Add a domain only after the college confirms it (**Admin → Colleges**), and add real branch/semester subjects under **Admin → Colleges → Academic subjects**. Until subjects are added, the semester kit shows that none are set up.

### 4. Run

```bash
npm run dev       # http://localhost:3000
```

Production:

```bash
npm run build
npm start
```

---

## Environment Variables

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string |
| `SESSION_SECRET` | Signs sessions and file URLs (32+ characters) |
| `APP_URL` | Public base URL |
| `STORAGE_DIR` | Upload/receipt root (default `./storage`) |
| `OCR_LANG`, `OCR_MIN_CONFIDENCE`, `OCR_TIMEOUT_MS` | Tesseract behaviour |
| `OTP_TTL_MINUTES`, `OTP_MAX_ATTEMPTS`, `OTP_RESEND_SECONDS` | Activation OTP settings |
| `HANDOVER_OTP_TTL_MINUTES`, `HANDOVER_OTP_MAX_ATTEMPTS` | Handover code settings |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` | Real email delivery |
| `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD` | First super admin |
| `SUPABASE_*`, `CLOUDINARY_*` | Reserved for deployment parity; not required |

Never commit `.env` or `storage/`; both are git-ignored.

---

## Available Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start the Next.js dev server |
| `npm run build` | Create a production build |
| `npm start` | Serve the production build |
| `npm run typecheck` | Type-check with `tsc --noEmit` |
| `npm test` | Run Vitest unit tests |
| `npm run test:e2e` | Run Playwright E2E tests |
| `npm run test:e2e:install` | Install Playwright browsers |
| `npm run db:deploy` | Apply migrations (`prisma migrate deploy`) |
| `npm run db:generate` | Generate the Prisma client |
| `npm run db:seed` | Run the idempotent seed |
| `npm run db:studio` | Open Prisma Studio |

---

## How It Works

### Student verification

1. **Register** with name, college, PRN/college ID, email, password and an ID card photo.
2. **OCR** (Tesseract.js) reads the card; the image is checked for blur and fields are compared one by one.
3. **Exact match** is required for `fullName`, `studentNumber` and `college` (plus any extra fields mapped per college). A mismatch hard-fails the application.
4. **Admin review** of the ID card is mandatory. Approval triggers a 6-digit email activation code.
5. **Activate** with the OTP. Students cannot log in before activation.

Pending registrations can be tracked at `#/verify` using the registered email.

**Where OTP mail goes:** with `SMTP_*` configured, Nodemailer sends real email. Without SMTP, each message is appended to `storage/mail.log` as a JSON line (`to`, `subject`, `text`, `sentAt`, `channel`). This is the local fallback; treat the log as a secret since it contains OTPs.

### Trade flow (sales, offers, swaps)

1. A verified seller lists an item with 3–5 photos and a price in rupees.
2. A verified buyer sends a `BUY`, `OFFER` (with price) or `SWAP` (with their own item) request.
3. The seller accepts, counters or rejects. Accepting requires a handover place and time.
4. The buyer opens **Show 6-digit handover code** (hashed, valid for 30 minutes, single-use, attempt-limited).
5. The seller enters the code and payment method (`CASH` or `UPI`) to complete the sale.
6. A PDF receipt is generated for both parties at `#/bill/:id`.

Bundles use the same request, handover-code and receipt pipeline.

### Rental flow

1. The owner lists a rental with a daily rate and maximum duration.
2. The renter books a date window; overlapping confirmed bookings are rejected.
3. The owner accepts or rejects, then marks the item **handed over** at pickup.
4. The owner marks it **returned** (optional damage note) and a rental PDF receipt is generated for both parties.

Rentals have no deposit by design (`deposit_amount` is always `null`).

### Semester kit

Built from the branch and semester on a verified profile. It lists active subjects, the cheapest active sale listing per subject, subjects covered only by an available bundle, and the total cost of the cheapest single item for each subject.

---

## Admin Capabilities

- **Dashboard:** students, active listings, sales, value sold, pending ID checks, open reports and fraud flags
- **Verifications:** approve or reject OCR-matched applications with field-by-field results
- **Reports:** resolve or dismiss, optionally removing the reported listing
- **Fraud flags:** automatic detection of 3+ open reports on a seller in 30 days, 5+ seller-declined requests by a buyer in 30 days, and prices above 1.5× the fair-price high band; clear with a note or block instantly
- **Users:** search and block/unblock (blocking deletes live sessions)
- **Oversight:** rental listings (with damage notes) and bundles, with removal
- **Colleges:** colleges, official email domains, campus meetup places and OCR label mappings
- **Subjects:** branch/semester-scoped subjects that power the semester kit
- **Activity log** and platform settings

---

## Data Model

`User` (roles, status) → `StudentVerification` / `RegistrationApplication` · `College` → `CollegeEmailDomain`, `CampusLocation`, `CollegeIdFieldMap` · `Subject` · `Listing` → `ListingImage` · `Bundle` / `BundleItem` · `Purchase` (+ `TransactionOtp`, `Review`, `TransactionReceipt`) · `Rental` (+ `TransactionReceipt`) · `Wish` · `Report` · `FraudFlag` · `Notification` · `Session` · `PlatformSetting` · `AdminAuditLog`

Money is stored as integer paise; timestamps are UTC. The full schema is in [`prisma/schema.prisma`](prisma/schema.prisma).

---

## Security

- **Passwords:** scrypt with per-user salt and timing-safe verification
- **Sessions:** random 32-byte token (SHA-256 stored), 8-hour expiry, HttpOnly cookie
- **Private files:** ID cards and receipts require a valid, expiring HMAC signature; only listing images are public
- **API:** same-origin check on the dispatcher and per-action rate limits (registration, reports, OTP resend, handover codes)
- **Admin:** role-gated actions, all written to `AdminAuditLog`
- **Uploads:** MIME-checked, size-capped, dimension-checked and re-encoded
- **OTPs:** activation and handover codes are HMAC-hashed; plaintext exists only in the email/log and the buyer's screen

---

## Testing

```bash
npm run typecheck
npm test
npm run test:e2e:install   # first time only
npm run test:e2e
```

Last full run (2026-11-24, local PostgreSQL): typecheck 0 errors, Vitest 30 tests across 3 files passing, Playwright 5 tests passing, production build succeeded.

End-to-end flows exercised manually and by test: registration → OCR → admin approval → OTP activation; listing, buy/offer/swap, handover code and PDF receipt; rentals; bundles; semester kit; fraud flags and blocking; admin and college management; and failure paths (identity mismatch, unreadable card, duplicate PRN, unauthorised admin access).

---

## Known Limitations

- Not yet tested with real SMTP delivery, real institutional ID cards, or a hosted production PostgreSQL
- Official college email domains must be confirmed and added by each college
- OCR accuracy across the full range of real ID layouts and languages is unvalidated
- Only Chromium is covered by E2E tests; no mobile, screen reader or cross-browser matrix yet
- No load testing or concurrent-sale race-condition testing at scale
- No payment gateway by design (payments happen in person)
- The development database may contain sample data; use `npx prisma migrate reset` (destructive) before a clean demo

---

## License

This project is licensed under the terms of the [LICENSE](LICENSE) file.

The UI, artwork and product copy come from the original CampusKart project; the backend is a clean Next.js/Prisma reimplementation.