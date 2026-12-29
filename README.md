# MangoFlow (AgriFlow) — Smart Mango Logistics, Facility Matching & Booking Platform

**Tagline:** *From Farm to Facility, Smarter and Faster.*

Full-stack agricultural logistics platform migrated cleanly from Firebase to **Node.js + Express.js + MongoDB + Mongoose + JWT + bcrypt + Socket.IO** while preserving the existing HTML/CSS/JS UI, bilingual English/Telugu (`తెలుగు`) support, roles, matching engine, and all 6 phases of functionality.

---

## Tech Stack (v2.0.0 — MongoDB Edition)

- **Frontend:** HTML5, CSS3, Vanilla JavaScript (ES Modules) + Socket.IO live client
- **Backend:** Node.js + Express.js (`backend/`)
- **Database:** MongoDB (Local `8.2+` or MongoDB Atlas) via **Mongoose ODM**
- **Authentication:** **JWT (`jsonwebtoken`)** + **`bcryptjs`** password hashing + token revocation on logout
- **Real-Time:** **Socket.IO** (`notification:new`, `booking:updated`, `delivery:updated`, `delivery:location`)
- **Storage:** Local validated proof upload storage (`backend/uploads/`)
- **Maps & Routing:** Google Maps JS API & Google Routes API (with Haversine × 1.28 road-factor fallback when `GOOGLE_MAPS_API_KEY` is omitted)

---

## Folder Structure

```text
├── backend/
│   ├── config/db.js              # Mongoose connection + replica-set transaction detection
│   ├── models/                   # 18 Mongoose schemas with ObjectId refs & indexes
│   ├── controllers/              # auth, catalogue, farmer, facility, matching, booking, transport, payment, admin
│   ├── routes/                   # REST API route modules (/api/*)
│   ├── middleware/               # JWT auth, RBAC (+ role aliases), centralized error handling
│   ├── services/                 # domain, matching, atomic capacity, Socket.IO, notifications, audit, storage
│   ├── utils/                    # helpers & validators
│   ├── scripts/seedOrMigrate.js  # Idempotent MongoDB migrator/seeder (bcrypt hashes + ObjectIds)
│   ├── tests/migration.test.js   # End-to-end Node.js integration test suite
│   ├── server.js                 # Express + HTTP + Socket.IO entry point
│   ├── .env.example
│   └── package.json
├── frontend/                     # Existing UI preserved (JWT auth + Socket.IO real-time updates)
├── package.json                  # Root scripts: npm run dev / npm start / npm run seed / npm test
├── .gitignore
└── README.md
```

---

## Supported User Roles
- `admin` (server-provisioned only; self-registration blocked)
- `farmer`
- `facility_operator` (accepts alias `facility_owner`)
- `transporter` (accepts alias `transport_provider`)
- `driver` (linked to assigned `Vehicle` & `TrackingInfo` deliveries)

---

## Quick Start

```powershell
# 1. Install Node.js backend dependencies (already installed)
npm --prefix backend install

# 2. Migrate / seed initial MongoDB collections (idempotent)
npm run seed

# 3. Run the automated MongoDB integration test suite
npm test

# 4. Start MangoFlow (serves REST API, Socket.IO & frontend at http://127.0.0.1:5000)
npm run dev
```

Open **`http://127.0.0.1:5000`** in your browser.

### Seeded MongoDB Accounts
| Role | Email | Password |
|---|---|---|
| Farmer | `farmer@mangoflow.demo` | `Mango@2026` |
| Facility Owner | `facility@mangoflow.demo` | `Mango@2026` |
| Transport Provider | `transporter@mangoflow.demo` | `Mango@2026` |
| Driver | `driver@mangoflow.demo` | `Mango@2026` |
| Admin | `admin@mangoflow.demo` | `Admin@2026` |

---

## Connecting MongoDB Atlas

Replace `MONGODB_URI` in `backend/.env` with your Atlas connection string:

```env
MONGODB_URI=mongodb+srv://<username>:<password>@<cluster>.mongodb.net/mangoflow_agriflow?retryWrites=true&w=majority
JWT_SECRET=<generate-with-crypto.randomBytes(48).toString('hex')>
PORT=5000
```

When connected to MongoDB Atlas (a replica set), `services/capacityService.js` automatically switches from atomic conditional updates to full multi-document ACID **Mongoose `session.withTransaction()`** transactions!
