# vinext-starter

A clean full-stack starter running on
[vinext](https://github.com/cloudflare/vinext), with optional Cloudflare D1 and
Drizzle support.

## Prerequisites

- Node.js `>=22.13.0`

## Quick Start

```bash
npm install
npm run dev
npm run build
```

This starter does not use `wrangler.jsonc`.

## Included Shape

- edit site code under `app/`
- `.openai/hosting.json` declares optional Sites D1 and R2 bindings
- `vite.config.ts` simulates declared bindings for local development
- `db/schema.ts` starts intentionally empty
- `examples/d1/` contains an optional D1 example surface
- `drizzle.config.ts` supports local migration generation when needed

## Write protection

The deployed site does not require visitors to have an account. Read-only pages
are public, and on-site single-record submissions are protected by Cloudflare
Turnstile.

Administrative writes use a server-side site password plus Cloudflare rate
limiting:

- Excel batch imports and correction versions use `ADMIN_PASSWORD` when set.
- For compatibility with existing deployments, they fall back to
  `DELETE_PASSWORD` when `ADMIN_PASSWORD` is absent.
- Permanent deletion and device axle-profile changes continue to use
  `DELETE_PASSWORD`.

Configure hosted secrets in the hosting environment, not in the repository.

## Rail-wear Excel import

On `/wear` and `/side-wear`, AD USER, POWER USER, ADMIN and ROOT can expand
**Excel 整批匯入**. Upload the original mainline R200 workbook, select the latest
date for each monitoring point (default) or all history, and preview before saving. The original sheets
must be named `Y7-Y20上行` and `Y7-Y20下行`.

The importer maps A-point inner-edge wear to side wear and B-point tread wear to
front/tread wear. It verifies headers, item numbers, station names, mileage and
left/right rail against the same location registry used by the map. Legacy
station codes in the workbook are ignored only after station names and mileage
agree. Other measurement types are counted and explicitly excluded.

Invalid/missing dates, missing identities, unknown fields, conflicting duplicates,
negative/non-numeric values, more than two decimal places, or values outside the
site's existing input limits (side 0–20 mm, tread 0–30 mm) block the entire batch.
These input limits are not the maintenance thresholds. Zero, changes of at least
0.5 mm downward or 2 mm upward, maintenance notes, blanks and values at the
management/maintenance thresholds require review and a saved explanation.
Invalid historical columns outside the selected latest observation are reported
and excluded; selecting all history makes those errors blocking. Blank cells are
skipped, never converted to zero. No maintenance note creates a
replacement event automatically. The reviewer must supply the original inspector
or explicitly keep `原表未記載` when unknown.

The server re-parses the original file on both preview and commit, invalidates
stale previews, and inserts the complete batch plus its audit entry in one D1
transaction. Equal existing measurements are skipped; conflicting or deleted
records are never overwritten. The audit entry retains file SHA-256, filename,
scope, inserted IDs and review reason. Each measurement retains its source cell,
mileage and original note. No new database migration is needed.

Run `node --test tests/rail-wear-import.test.mjs` for parser and in-memory
transaction checks. The actual-workbook cases run when the supplied `1150830`
workbook is available in the parent directory; they never write the local or
production database.

## Useful Commands

- `npm run dev`: start local development
- `npm run build`: verify the vinext build output
- `npm test`: build the starter and verify its rendered loading skeleton
- `npm run db:generate`: generate Drizzle migrations after schema changes

## Learn More

- [vinext Documentation](https://github.com/cloudflare/vinext)
- [Drizzle D1 Guide](https://orm.drizzle.team/docs/get-started/d1-new)
