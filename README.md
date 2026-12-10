# Gfloge

Self-hosted personal flight tracking with a logbook at its heart. Gfloge runs on your own server: a board for upcoming flights, a searchable logbook, trips, statistics, airport and airline reference data, and optional live positions from free providers.

No third-party account is required to use Gfloge. Manual entry is a first-class way to add a flight, and every provider-dependent surface shows an honest "unknown" or "unavailable" state instead of inventing data.

## What is in the app

- **Board** — upcoming and active flights, notices, and a live map.
- **Logbook** — flown and planned flights, filters, editing, and CSV import/export.
- **Trips** — group flights into trips with a multi-leg overview, map, and layover warnings.
- **Add flight** — search schedules where a provider is configured, or enter a flight manually. Selecting a search result fills the route, local times, airline, and aircraft type into the manual form.
- **Explore** — flight discovery where configured, plus airports, airlines, and aircraft type reference pages.
- **Flight detail** — status, route, times and map, with aircraft type, manufacturer and registered owner enriched from adsbdb when a registration is known.
- **Historical lookup** — optional ADS-B quarters and US DOT months, with daily catalogue discovery, worker-managed downloads, retention policies, disk budgets and coverage oversight.
- **Stats** — totals, distance-by-year, airline, aircraft-type and tail-number rankings, plus a shareable **Year in review** with story cards and image export.
- **Travel risk** — country lookup with advisory and conflict information.
- **Share links** — read-only public flight and trip pages.
- **Light and dark themes** with a midnight map in both.
- **Installable PWA** — add Gfloge to your home screen, with a full-screen shell, app shortcuts and an offline cached app shell.

Status: early self-hosted build. The core app is usable and manual-first; provider coverage is deliberately optional.

## Start here

Prerequisites: Docker with the Compose plugin. Node 22+ is only needed for local development.

```bash
git clone <this-repo> gfloge
cd gfloge
cp .env.example .env
```

Edit `.env` and set at least:

```bash
GF_DB_PASSWORD=change-me
GF_SECRET=<output of: openssl rand -hex 32>
GF_HTTP_PORT=8080
GF_SEED_DEMO=0
```

Then start the stack:

```bash
docker compose up -d --build
docker compose ps
```

Open <http://localhost:8080>. On an empty instance, `/setup` asks you to create the administrator. Set `GF_SEED_DEMO=1` instead to explore a clearly labelled demo dataset; the demo logins are printed on first boot and documented in [`docs/architecture/DEPLOYMENT.md`](docs/architecture/DEPLOYMENT.md).

The full deployment contract — upgrades, backups, TLS, sizing, and resetting demo data — lives in [`docs/architecture/DEPLOYMENT.md`](docs/architecture/DEPLOYMENT.md).

### Published Docker image (future)

There is no published image yet. Compose currently builds `ghcr.io/gfloge/gfloge:local` from this repository. When the image is published to GHCR, the same image will serve both roles by setting `GF_ROLE=api` or `GF_ROLE=worker`; `docker compose pull && docker compose up -d` will replace the local build. Until then, use `docker compose up -d --build`.

## Local development

Prerequisites: Node 22+, npm 10+, and PostgreSQL 16 running locally.

```bash
npm ci
cp .env.example .env
# Set GF_DB_PASSWORD, GF_SECRET, and either DATABASE_URL or the GF_DB_* values.
set -a; . ./.env; set +a

npm run dev:api      # API + migrations on http://localhost:8080
```

In a second shell:

```bash
set -a; . ./.env; set +a
npm run dev          # Vite on http://localhost:5173, /api proxied to 8080
```

The API applies pending migrations and ensures the bundled airport/airline reference set on startup. If the instance is empty, open `/setup` to create the administrator.

Useful checks before a commit:

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

## Data sources and provider priorities

**adsbdb and OpenSky remain the best value for the least setup.** adsbdb needs no account at all and now fills in aircraft type, manufacturer and owner; OpenSky only needs a free account and OAuth2 client credentials for live and previous-day flight data. Both are optional, and manual flight entry works without either.

| Provider | Status | Credentials | What it provides |
|---|---|---|---|
| **adsbdb** | Implemented | None | Registration/hex → aircraft type, manufacturer, registered owner; callsign → route enrichment is still planned |
| **OpenSky Network** | Implemented | Free account, OAuth2 client id + secret | Live state vectors and previous-day flight batches |
| **adsb.lol** | Implemented | None today | Keyless live positions, useful as a fallback |
| **AirLabs** | Implemented | BYO free/paid API key | Near-departure schedules (about 10 hours ahead) |
| **Ryanair timetable** | Implemented | None | Ryanair routes on upcoming dates only |
| **NOAA Aviation Weather Center** | Planned | None | Worldwide METAR/TAF, public domain |
| **AeroDataBox** | Planned (optional premium) | BYO RapidAPI/portal key | Future schedules up to 365 days, status, history |

### First steps for OpenSky

1. Create a free account at <https://opensky-network.org>.
2. Create an API client (OAuth2 client credentials) in the account settings.
3. Put the values in `.env`:

   ```bash
   GF_OPENSKY_CLIENT_ID=...
   GF_OPENSKY_CLIENT_SECRET=...
   ```

   Or save them in Settings → Data sources. Instance credentials stored there are encrypted in the database and take precedence over the env fallback. Prefer Settings for day-to-day management.
4. Restart the API/worker, then check `/api/health` and Settings → Data sources for provider status.

OpenSky tokens expire after 30 minutes; the adapter refreshes them. Prefer `icao24`-filtered position polls where possible because they cost the least credit. See [`API_RESEARCH.md` §3.1](docs/architecture/API_RESEARCH.md) for quota details.

### First steps for adsbdb

No account or key is required.

1. Add an aircraft registration to a flight (or edit an existing one). Gfloge looks it up automatically, caches the result, and fills in type, manufacturer and registered owner.
2. Existing flights with a registration but no type are enriched the first time their detail page is opened.
3. The airframe adapter is on by default. To be explicit, or to disable it in Settings:

   ```bash
   GF_PROVIDERS_AIRFRAME=adsbdb
   ```

   Callsign→route enrichment is not shipped yet. When it lands it will use the same adapter and the `GF_PROVIDERS_ROUTE` slot.

**Licensing:** adsbdb's callsign→route data may not be copied or republished as a database. Cache responses for operational use only, show attribution (PlaneBase for aircraft, David Taylor/Jim Mason for routes), and never add a bulk route export.

Implementation detail for both adapters — request shapes, caching, failure states, and the build order — is in [`docs/architecture/API_RESEARCH.md`](docs/architecture/API_RESEARCH.md) and [`docs/architecture/PROVIDER_ARCHITECTURE.md`](docs/architecture/PROVIDER_ARCHITECTURE.md).

## Documentation

- [`docs/README.md`](docs/README.md) — index and reading order.
- [`docs/architecture/DEPLOYMENT.md`](docs/architecture/DEPLOYMENT.md) — Compose, env file, backups, upgrades.
- [`docs/architecture/API_RESEARCH.md`](docs/architecture/API_RESEARCH.md) — verified provider research and licensing.
- [`docs/architecture/PROVIDER_ARCHITECTURE.md`](docs/architecture/PROVIDER_ARCHITECTURE.md) — provider interface and failure policy.
- [`docs/product/FEATURE_ROADMAP.md`](docs/product/FEATURE_ROADMAP.md) — phased roadmap.

## Security notes

- Keep `.env` out of version control; it contains `GF_DB_PASSWORD` and `GF_SECRET`.
- `GF_SECRET` signs sessions and encrypts stored provider credentials. Use a unique 32+ character value and keep it stable across restores.
- Put TLS at the edge (Caddy, nginx, Traefik) and set `GF_TRUST_PROXY=1`.
- Do not expose the database port publicly.

## License

GPL-3.0. See [`LICENSE`](LICENSE).
