# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [0.2.0] - Unreleased

Crossly for Google Sheets becomes **Crossly for Google Workspace**: one Apps Script project and one Marketplace
listing for Gmail, Drive, Calendar, Docs and Sheets.

### Added

- Google Workspace add-on (`addOns` in `appsscript.json`, CardService UI): a shared homepage (sign-in state,
  30-day sales, search), and universal actions Open Crossly, Settings and Sign out.
- Gmail: a contextual trigger on the open message (`gmail.addons.current.message.readonly`). It recognises sale,
  offer, shipping and buyer-message emails from 20+ marketplaces by sender domain, and finds the Crossly order
  (`GET /v1/orders?orderNumber=`) or the conversation, offer or listing (`GET /v1/search`). From the card you
  can add tracking (`POST /v1/orders/{id}/tracking`), message the buyer (`POST /v1/orders/{id}/message`), reply
  (`POST /v1/inbox/{id}/reply`), and accept, counter or decline offers (`POST /v1/inbox/{id}/offer`,
  `POST /v1/offers/{id}/respond`). Other mail gets a search box.
- Drive: select photos, grant per-file access (`drive.file` + `requestFileScope`), then **Create item**.
  `POST /v1/ai/magic-listing` suggests the details and `POST /v1/inventory` saves an unlisted item.
- Calendar: the next 7 days of the Crossly calendar (`GET /v1/calendar`), and scheduling a listing's publish
  (`POST /v1/listings/schedule`).
- Docs: insert a listing's details (`GET /v1/listings/{id}`) or a sales summary table
  (`GET /v1/analytics/summary`) at the cursor.
- Sheets: a side panel with the same pull and push as the menu.
- Sign in with Crossly: OAuth 2.0 authorization code + PKCE through the apps-script-oauth2 library, with
  `resource=https://crossly.net/api/v1`, refresh tokens and revoke on sign-out. The client id comes from the
  script property `CROSSLY_OAUTH_CLIENT_ID`. Personal access tokens remain as the fallback.
- `src/detect.js` (marketplace email detection), `src/auth.js`, `src/cards.js`;
  `manifests/editor-addon.appsscript.json` and `npm run manifest:editor` for the legacy bound editor menu.
- `MARKETPLACE.md` with the store listing copy and screenshot plan. The README covers per-app behaviour, the
  scope justifications and the full publish checklist.
- Tests: email detection, card flows (with a recording CardService fake), manifest scopes and triggers, and the
  new core helpers.

### Changed

- `appsscript.json` is now the Workspace add-on manifest. Scopes: `script.external_request`, `script.locale`,
  `gmail.addons.execute`, `gmail.addons.current.message.readonly`, `drive.addons.metadata.readonly`,
  `drive.file`, `calendar.addons.execute`, `documents.currentonly` and `spreadsheets.currentonly`.
  `script.container.ui` moved to the editor variant. `urlFetchWhitelist` is still `https://crossly.net/` only.
- `crosslyEnv_()` reads the spreadsheet and UI lazily, so the shared code also runs outside Sheets. Token lookup
  prefers the OAuth token, then the PAT.
- CI checks the new scope list and `urlFetchWhitelist`, and `npm run check` covers every source file.

## [0.1.0] - 2026-11-27

### Added

- Crossly menu (Extensions → Crossly): Set API token…, Pull inventory / listings / orders / sales,
  Push stock changes, Push price changes, Clear API token.
- Token validated with `GET /v1/me` and stored in the user's UserProperties only.
- Full pagination (`limit=100`, stop on a short page) for `/v1/inventory`, `/v1/listings`,
  `/v1/orders`, `/v1/sales`.
- Edit detection against a hidden per-tab snapshot; stock pushed through
  `POST /v1/inventory/bulk-quantity` (5,000 items per call), prices through `PATCH /v1/listings/{id}`.
- Rate-limit handling: `X-Quota-Remaining`/`X-Quota-Reset` throttle, `Retry-After` on `429`,
  backoff on `502`/`503`/`504`, no retry on `retry_storm`.
- Node test suite (node:test + node:vm fakes of the Apps Script services), ESLint, CI, and a tagged
  release that zips the clasp project with a build-provenance attestation.

[0.2.0]: https://github.com/crossly-dev/crossly-sheets/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/crossly-dev/crossly-sheets/releases/tag/v0.1.0
