# Secrets and settings

Secrets never go in the repository, in chat, or in a `wrangler.toml`. Worker secrets are set with
`npx wrangler secret put NAME -c apps/<app>/wrangler.toml --env staging|production`, which asks for
the value. Staging and production get different values.

## Worker secrets

| Name | Worker | What it is | Who provides it | If missing |
| --- | --- | --- | --- | --- |
| `RESEND_API_KEY` | API | Resend key with "sending access" for `crumblabs.app` only | Omar creates it in Resend once the domain is verified | Invitations and password resets aren't emailed (the API logs them instead) |
| `ANTHROPIC_API_KEY` | API | Claude API key for reading menu PDFs and photos | Omar | PDF and photo imports are refused; spreadsheet imports still work |
| `CF_ACCOUNT_ID`, `CF_ANALYTICS_TOKEN` | API | Cloudflare account id and an API token with only **Account Analytics: Read**, so the cost page counts menus served per branch | Omar, in Cloudflare > My Profile > API Tokens | With guest analytics off, the cost page can't count visits and splits plans evenly |
| `NEON_API_KEY`, `NEON_PROJECT_ID` | API | A Neon API key and the project id (`menu-production`'s on production), so the cost page shows Neon's own compute and storage for the billing period | Omar, in Neon > Account settings > API keys | The database line is estimated from activity only |
| `MAPBOX_TOKEN` | API | Mapbox access token for Crumb Dispatch travel times and address search (**Matrix**, **Directions** and **Geocoding** APIs; addresses are looked up as permanent results because Dispatch stores them): a second token with the default public scopes and **no** URL restriction (server calls send no referrer), kept secret | Omar, in Mapbox > Account > Tokens | Dispatch uses straight-line estimates for travel times |
| `MAPBOX_PUBLIC_TOKEN` | API | Mapbox public token (pk.…) for the Dispatcher Console map, with URL restrictions to the dashboard and Dispatch hosts (`admin-test.crumblabs.app` and `dispatch-test.crumblabs.app` on staging, `admin.crumblabs.app` and `dispatch.crumblabs.app` on production). It reaches the browser by design | Omar, same place | The console shows no basemap |
| `GOOGLE_MAPS_API_KEY` | API | Optional. Google key restricted to the **Geocoding API**, used for address search only when `MAPS_GEOCODER` is `google` (or there is no Mapbox token) | Omar, in Google Cloud > APIs & Services > Credentials (billing must be on) | Mapbox answers address search |
| `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` | API | Guest app sign-in codes by WhatsApp: a Meta system-user token with `whatsapp_business_messaging`, and the sending number's id. The **authentication** template (copy-code button, Arabic `ar` and English `en`) is named by `WHATSAPP_CODE_TEMPLATE` (default `sign_in_code`) | Omar, in Meta Business Manager > WhatsApp Manager | No WhatsApp codes: SMS only, or test mode / 503 |
| `SMSMISR_USERNAME`, `SMSMISR_PASSWORD`, `SMSMISR_SENDER`, `SMSMISR_TEMPLATE` | API | Guest app sign-in codes by SMS (the fallback when WhatsApp fails): SMS Misr API user, its sender id and OTP template token. `SMSMISR_ENV = "2"` uses their test environment | Omar, in the SMS Misr portal | No SMS codes: WhatsApp only, or test mode / 503 |
| `PAYMOB_SECRET_KEY`, `PAYMOB_PUBLIC_KEY`, `PAYMOB_HMAC_SECRET`, `PAYMOB_INTEGRATION_IDS` | API | Guests paying online (apps/api/src/payments.ts): Paymob's secret key, public key and HMAC secret, and `PAYMOB_INTEGRATION_IDS`, the integration id for each way to pay offered at checkout as `method:id` pairs, e.g. `card:123,apple_pay:456,wallet:321` (only the methods listed are offered; wallets go through Paymob's page). Use Paymob's **test mode** keys and ids on staging: nothing is charged. In Paymob, set the transaction processed callback to `https://<dashboard host>/api/public/payments/paymob/callback` | Omar, in the Paymob dashboard > Settings / Developers | Online payment is off (cash only), or the free test checkout when `PAYMENTS_TEST_MODE` is `on` on staging |

## Worker settings (not secret, in `wrangler.toml` under `[env.*.vars]`)

| Name | Worker | Value |
| --- | --- | --- |
| `APP_BASE_URL` | API | `https://admin.crumblabs.app` (links in emails) |
| `GUEST_BASE_URL` | API | `https://menu.crumblabs.app` (QR links) |
| `EMAIL_FROM` | API | `Menu Manager <no-reply@crumblabs.app>` |
| `MENUS_SERVED_DATASET` | API | `menus_served` (`menus_served_staging` on staging): the dataset the cost page reads |
| `PAYMENTS_TEST_MODE` | API | Staging only: `on` offers online payment with a test page of our own (Pay or Decline, no money) while Paymob isn't set up. Ignored on production addresses |
| `APPLE_PAY_DOMAIN_ASSOCIATION` | Guest | Apple Pay on the web menu (Paymob Pixel): the whole text of Apple's `apple-developer-merchantid-domain-association` file (Apple Developer > Merchant IDs > your ID > Merchant Domains > Add Domain > Download), served at `/.well-known/apple-developer-merchantid-domain-association` so Apple can verify the domain. One per guest worker (menu.crumblabs.app, menu-test.crumblabs.app) | Omar, from the Apple Developer account | 404 there; Apple Pay can't be verified for the domain |
| `MAPS_GEOCODER` | API | Optional: `google` to search addresses with Google instead of Mapbox (needs `GOOGLE_MAPS_API_KEY`). Unset means Mapbox |
| `IMPORT_AI_*` | API | Optional AI import limits (model, prices, $1 per job, $20 per organization a month, 3 jobs per branch a month) and `IMPORT_AI_USD_PER_CREDIT` (default $0.01: restaurants see AI use in credits, never dollars); defaults in `apps/api/src/ai-import.ts` |

## Bindings (ids in `wrangler.toml`, not secret)

| Binding | Workers | Resource |
| --- | --- | --- |
| `HYPERDRIVE` | API | Hyperdrive config holding the Neon connection string (the database password lives inside Hyperdrive, not in the Worker) |
| `MENU_KV` | guest, API | KV namespace with the published-menu pointers |
| `SNAPSHOTS` | guest, API | R2 bucket (EU) with the published menu snapshots |
| `MENUS_SERVED` | guest | Analytics Engine dataset, one point per menu served |
| `API` | dashboard | Service binding to the API Worker |

## GitHub (Settings → Environments → staging / production → secrets)

| Name | Used by | What |
| --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | Deploy workflow | Token from the "Edit Cloudflare Workers" template, limited to this account and zone |
| `CLOUDFLARE_ACCOUNT_ID` | Deploy workflow | Account id |
| `DATABASE_URL` | Deploy workflow (migrations only), Database backup workflow | Neon **direct** connection string for that branch |
| `BACKUP_PASSPHRASE` | Database backup workflow | Long random passphrase the daily dumps are encrypted with. Keep a copy in the password manager: without it the backups can't be opened |

## Session secrets

None needed. Sign-in sessions, invitations and reset links are random 32-byte tokens; only their
SHA-256 is stored in the database, so there is no signing key to set or rotate. Signing everyone
out is `UPDATE sessions SET revoked_at = now()`.

## Analytics, uptime and scheduled releases

| Name | Worker | What |
| --- | --- | --- |
| `INGEST_TOKEN` | guest and analytics service, once analytics is switched on | Shared random string the queue consumer sends to the ingest endpoint |
| `OPS_TOKEN` | API, and the uptime workflow's GitHub secret | Bearer token for the uptime checker; unset means those endpoints don't exist. The checker's `OPS_API` is `https://admin.crumblabs.app/api` (the dashboard forwards `/api` to the API) |

| `INTERNAL_TOKEN` | API | Bearer token for running scheduled releases by hand (`POST /api/internal/scheduled-releases/run`). Optional: the every-minute cron calls the code directly, and unset means the endpoint refuses every call |

Generate random values with `openssl rand -base64 32`.
