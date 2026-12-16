# Crumb Loyalty

Crumb Loyalty is a gamified loyalty engine: XP, levels and ranks for progression, and tokens for money off.
The spec is Omar's "Crumb Labs — Gamified Loyalty & Customer Rewards Engine" (December 2026). Mabroom launches it first.
Nothing about Mabroom is built in: every number lives in the program configuration.

## Where things are

| Part | Where |
| --- | --- |
| Rules (pure, no database) | `packages/crumb-loyalty` (`@crumb/loyalty`) |
| Tables | `packages/db/src/loyalty-schema.ts`, migrations in `packages/db/migrations-loyalty` |
| API and order processing | `apps/api/src/loyalty*.ts` |

## Financial calculation

- **Money is integers.** Money is in minor units (piastres). Reward value is counted in *value units*: minor units × 10,000.
  So 7% (700 basis points) of any amount is exact. No floating point touches money.
- **Eligible spending** is the food subtotal minus discounts and minus any part paid with tokens.
  The delivery fee is excluded by default (`eligibility.excludeDeliveryFee`).
- **Accrual.** Each order accrues `eligible × rewardRateBp` value units, whatever the XP multiplier, level or rank.
- **Milestone issuance** (the default is EGP 100). Spending waits toward the next milestone as segments that remember the rate they accrued at.
  Each completed milestone releases the value of the oldest EGP 100, at the rates it was earned at. That value becomes whole tokens, and any fraction carries forward.
  At 7% with 1 token = EGP 1, that's 7 tokens per milestone. The token count is derived from the rate, never set on its own, so the two can't disagree.
- **Immediate issuance** releases whole tokens on every order and carries the fraction.
- **A rate change** only affects spending after it. Carried spending keeps the rate it accrued at (spec test G).
- **Pending reward value** = carried spending at its own rates + the fraction of a token.

## XP, levels, ranks

- XP = eligible spending in pounds × XP rate × streak multiplier. It's kept in thousandths so 1.25× never loses a fraction, and guests see it rounded down.
- XP never expires, and spending tokens never reduces it.
- The level comes from lifetime XP through the threshold table (levels 1 to 50). The rank comes from the level (Rookie 1, Regular 11, Insider 21, VIP 31, Legend 41).

## Streaks

- A business day is the local date in the program's timezone, after taking off the day cutoff (0 = midnight).
- An order **qualifies** when its eligible spending is at least the minimum (EGP 150).
  Only the first qualifying order of a day moves the streak, and later orders that day get the same multiplier.
  Orders under the minimum earn at the multiplier the guest holds (`belowMinimumGetsMultiplier`) and don't move the streak.
- The engine keeps two values: the **consecutive days** counter, which resets when a day is missed, and the **retained multiplier**.
  Each missed day takes 0.5× off the multiplier, down to the ladder's first step, and the next qualifying day climbs to the next ladder step above it.
- **Freezes**: each calendar month gives one free freeze. Missed days are covered oldest first. A frozen day keeps both the counter and the multiplier, but doesn't move them forward.

Decisions the spec left open (configurable later if needed):
- If the misses are more than the freezes left, the streak breaks and **the freezes are kept** for another time. They aren't spent on a streak they can't save.
- A multiplier that has **fully decayed** to the first step starts again at day 1 (1×). It doesn't jump to 1.25×.
- Orders must be applied in business-day order. A late-arriving older order replays the guest's history from that day (the database layer does this).

## Ledgers and order processing

- **Tables** (`loyalty` schema): `config_versions` (every saved config, numbered per organization, newest in force), `members` (derived guest state for fast reads), `orders` (one row per processed order: the idempotency key and its latest outcome), `xp_ledger` and `token_ledger` (append-only), and `token_lots` (released tokens with their expiry).
- **When an order earns**: Dispatch records the delivery as delivered, or a source reports the order `completed`. The guest is the order's Core customer, matched by phone.
  Loyalty reacts inside `recordEvents`, in the same transaction. `ORDER_CANCELLED` reverses.
- **Replay.** After any change, the guest's live orders are replayed in time order, each under the config version it was first processed with.
  New orders write `order`, `accrue` and `issue` rows. A cancelled order writes `reverse` rows. Any other order whose outcome moved (because its streak changed) writes `recalc` rows.
  Rows are only ever added: nothing in a ledger is edited.
- **Taking tokens back** comes from the order's own lot first, then the newest lots. If they were already spent, the balance goes below zero (the negative-balance policy is configurable later).
- **Token ledger values**: `accrue` +value, `issue` −(tokens × token value) with +tokens.
  So the sum of `value` is the pending reward value, and the sum of `tokens` is the wallet balance. `reconcileMember()` checks both against `members` and `token_lots` (spec test J).

## Acceptance tests

Tests A to G of the spec, plus the milestone examples, are in `tests/crumb-loyalty-engine.test.ts`.
A, C, G and H, plus reconciliation (J), cancellations and late orders, run against the database in `tests/loyalty.test.ts`. I (redemption) comes with the marketplace.

## API

Crumb Loyalty is a module: a platform admin switches it on per organization
(`PUT /platform/organizations/:id/modules/loyalty`), which gives Owners the `loyalty.manage`
capability. Until then the routes below answer 403 or 404.

| Route | Who | What |
| --- | --- | --- |
| `GET /api/loyalty/config` | `loyalty.manage` | `{ current, defaults, history }`; `current` is null before the first save |
| `PUT /api/loyalty/config` | `loyalty.manage` | `{ enabled, config?, note? }` saves a new numbered version (config defaults to the current one, then to `defaults`); audited as `loyalty_config` |
| `GET /api/customers/:id/loyalty` | `customers.view` | the guest's summary, for staff |
| `GET /api/public/brands/:slug/me/loyalty` | signed-in guest (Bearer) | the same summary plus the brand's `currency`, for the app |

The summary has `level` (level, xp, levelXp, nextXp, remaining), `rank` (and the next one), all
`ranks`, `tokens` (available, pendingMinor, milestoneMinor, progressMinor toward the next drop,
nextDropTokens, the soonest `expiring` lot), `streak` (days, today, activePct, nextPct, topPct,
longest, freezesLeft, qualifyingMinor) and the last 30 orders in `history`. XP is shown whole
(rounded down); money is in minor units.

## Rewards marketplace and spending tokens (Phase 3)

Tables: `loyalty.rewards` (the catalog) and `loyalty.redemptions` (migration `0003_loyalty_rewards`).

**Lifecycle (spec 10.5).**
1. **Reserved.** The guest picks a reward. Its tokens come out of the wallet straight away, from the earliest-expiring lots first. They are held for 15 minutes. The ledger gets a `reserve` row with negative tokens. Sending the same `idempotencyKey` again returns the same redemption. The member row lock makes concurrent reservations wait their turn, so one balance can't be spent twice.
2. **Confirmed.** Checkout or staff confirm the redemption and the tokens are spent. The ledger gets a `redeem` row with 0 tokens, because the reserve row already took them.
3. **Fulfilled.** Staff hand the reward over.
4. **Cancelled or expired.** The tokens go back to the lots they came from. The ledger gets a `release` row.
5. **Reversed.** The order a reward was spent on is cancelled, so the reward is given back the same way.

Redeeming never touches XP, levels, ranks or streaks (test I). The member balance always equals both the token ledger and the tokens left in lots, so `reconcileMember` covers redemptions (test J).

**Expiry.** A lot past its date is expired with an `expire` row and leaves the balance. This happens:
- lazily, whenever a guest's wallet is read or spent;
- once a day, in the worker's daily cron (`runLoyaltySweep`), which also gives back stale reservations.

**Staff adjustments** (`loyalty.adjust`) need a reason code and a note. The reason codes are goodwill, complaint, correction, missing_order, fraud, migration and other.
- Added tokens become a new lot with the program's validity.
- Removed tokens come out earliest-expiring first and can't take the wallet below zero.
- XP adjustments are `adjust` rows in the XP ledger.
- Order replays move XP by the difference they write, so an adjustment survives later replays.

| Route | Who |
| --- | --- |
| `GET/POST /api/loyalty/rewards`, `PUT /api/loyalty/rewards/:id` | `loyalty.manage` |
| `GET /api/loyalty/redemptions/by-code/:code`, `POST /api/loyalty/redemptions/:id/{confirm,fulfill,cancel}` (cancel takes `{ reverse: true }` for a used one) | `loyalty.redeem` |
| `POST /api/customers/:id/loyalty/adjustments` `{ tokens, xp, reason, note }` | `loyalty.adjust` |
| `GET /api/public/brands/:slug/me/loyalty/rewards` | signed-in guest |
| `GET/POST /api/public/brands/:slug/me/loyalty/redemptions`, `POST …/redemptions/:id/cancel` | signed-in guest |

Still to come: spending a reserved discount at online checkout, the app's marketplace screen, and the dashboard's rewards editor and adjustments.

### Spending a reward on an online order

- The app reserves a discount reward (`POST /public/brands/:slug/me/loyalty/redemptions`), then sends its
  `redemptionId` with the order to `/m/:token/order/quote` and `/m/:token/order`. The guest worker passes the
  app's `Authorization: Bearer` token on to the API; a reward needs a signed-in guest.
- The quote checks the hold (the guest's own, still reserved, a `discount` reward, order at or over its
  `minOrderMinor`) and answers `discount` and the lower `total`. A reward that can't be used comes back as
  `rewardMessage` with full price, so the guest can fix the order or drop the reward.
- Placing checks the same under the guest's loyalty lock, records the order with `discount` (capped at the
  food subtotal) on the account's phone, and confirms the redemption with the order id, all in one transaction.
  `product` and `other` rewards are used at the restaurant with the code, not online.
- The discount is the order's `discount`, so it is already outside eligible spending: no XP or tokens are
  earned on the part paid with tokens. Staff changing the order keep the discount; cancelling the order
  gives the tokens back (`reverseRedemptionsForOrder`).
- Tests: `tests/loyalty-checkout.test.ts`.

## Achievements (Phase 4a)

`apps/api/src/loyalty-achievements.ts`, tables `loyalty.achievements` and `loyalty.member_achievements` (migration 0004).

- An achievement is a rule `{ kind, target }` with kind one of `orders`, `spend` (eligible minor units), `streak` (longest run of days), `level`, `redemptions` (confirmed or fulfilled), `branches` and `dishes` (distinct catalogue items). Counts come from processed orders that are not reversed.
- Unlocks give **XP only** (spec section 9): a `bonus` row in the XP ledger plus the member's XP, so `reconcileMember` stays exact. They never issue tokens, so they add nothing to reward cost.
- `checkAchievements()` runs under the guest's lock after every order is processed, after a redemption is confirmed and after a positive XP adjustment. It checks again (up to 5 rounds) because unlock XP can reach a level that unlocks a level badge. The unique `(customer, achievement)` index makes a double unlock impossible.
- A cancelled order keeps the unlock and its XP: the guest earned the moment, and taking a badge back reads badly. Its order XP is still reversed.
- Only `published` achievements inside `startsAt`/`endsAt` unlock. `secret` ones stay hidden from guests until unlocked. Nothing runs while the program is switched off.
- Staff: `GET/POST /loyalty/achievements`, `PUT /loyalty/achievements/:id`, `POST /loyalty/achievements/starter` (adds the 12 suggested ones as drafts, skipping rules the program already has). All need `loyalty.manage` and are audited.
- Guests: `GET /public/brands/:slug/me/loyalty/achievements` (progress, `unlockedAt`, `seen`) and `POST .../achievements/seen { ids }` once the app has shown the celebration.
- Tests: `tests/loyalty-achievements.test.ts`.

## Challenges (Phase 4d)

`apps/api/src/loyalty-challenges.ts`, tables `loyalty.challenges` and `loyalty.member_challenges` (migration 0005).

- A challenge has 1 to 5 steps, all of which must be reached: `orders`, `spend` (eligible minor units), `dishes` (different catalogue items), `branches` (different branches) and `category` (item quantity from one menu section, through placements).
- Only orders inside its `startsAt`/`endsAt`, inside the current run and at its `branchIds` (empty = all) count. `period` is `once`, `week` (Saturday to Friday, the Egyptian week) or `month`; weekly and monthly ones start over and can be completed once per run (`member_challenges.period` = the run's first business day, or `all`).
- `minLevel` targets a segment: guests below it neither see nor complete it.
- Completion gives **XP only** (a `bonus` ledger row), never tokens. The run is the one the processed order's business day falls in, so a late-synced order counts toward the week it was placed. A cancelled order keeps the completion; its order XP is still reversed.
- Checked after every processed order, before achievements (challenge XP can reach a level badge).
- Staff: `GET/POST /loyalty/challenges`, `PUT /loyalty/challenges/:id` (`loyalty.manage`, audited; branches and sections must belong to the organization).
- Guests: `GET /public/brands/:slug/me/loyalty/challenges` (steps with progress in the current run and the section name for section steps, `endsOn`, `completedAt`, `seen`) and `POST .../challenges/seen { ids }`.
- Tests: `tests/loyalty-challenges.test.ts`.

## Notifications (Phase 4g)

`apps/api/src/loyalty-notify.ts`, tables `loyalty.notifications` and `loyalty.notice_prefs` (loyalty migration 0006), and the Core table `core.customer_devices` (Core migration 0042: a guest's phones and their Expo push tokens, so any module can reach the guest later).

- Kinds: `tokens` (an order released tokens), `level`, `rank` (said instead of the level when an order crosses into a new rank), `badge`, `challenge` and `expiring` (tokens expiring in the next 14 days, from the daily sweep). Each is made once per `dedupeKey`, inside the change that caused it.
- **Every notice goes to the in-app inbox.** A push goes out only when the guest allowed notifications in the app (`POST .../me/loyalty/push` with the phone's token is the consent; pushes are off until then), hasn't muted that kind, outside their quiet hours (default 22:00 to 09:00 in the program's time zone; a push made in them waits until they end) and within 3 pushes per 24 hours (the rest are marked `capped` and stay in the inbox).
- No pressure: messages say what happened and what it's worth. There is no "streak at risk" or "you'll lose it" push, and no new-reward fan-out yet.
- Delivery: pushes due now go out after the request that made them commits (`loyaltyPushes` middleware). Held ones go out from the every-minute timer, which only opens the database when KV (`loyalty-push:next`) says one is due. A token Expo calls `DeviceNotRegistered` is disabled. A guest keeps at most 5 phones.
- Guests: `GET .../me/loyalty/notifications` (`{ unread, notifications }`, newest 50), `POST .../notifications/read { ids | all: true }`, `GET/PUT .../notification-prefs` (`muted`, `quietStart`, `quietEnd` in minutes after midnight; `push: false` turns pushes off), `POST .../me/loyalty/push { token, platform, lang }` and `POST .../push/off { token? }`.
- Email, WhatsApp and SMS channels are not built.
- Tests: `tests/loyalty-notify.test.ts`.

## Program simulator (Phase 5a)

`simulateProgram(config, guests)` in `@crumb/loyalty` replays each guest's orders in time order through the engine, in memory, and sums: guests, orders, eligible spending, XP, tokens released and their value (cost if every token is spent), cost as basis points of spending, value earned but not released at the end, share of orders with a streak boost, average multiplier, median level and guests per rank.

`POST /loyalty/simulate { config, days? }` (`loyalty.manage`; `apps/api/src/loyalty-simulate.ts`) runs it on the organization's real orders of the last `days` (7 to 730, default 365): every order with a guest that wasn't cancelled, including ones from before the program started, newest 200,000 at most. It answers `{ from, to, trimmed, draft, current }`, where `current` is the saved settings on the same orders (null before the first save). Nothing is written. Orders only: badge and challenge XP, staff corrections and spent tokens are left out.

The dashboard's Loyalty Settings tab has "Try these settings on past orders" above Save: the settings as typed next to the saved ones, with the change in XP, tokens and cost. Tests: `tests/loyalty-simulate.test.ts`.

## Analytics (Phase 5b)

`GET /loyalty/analytics?days=7|30|90|365` (`loyalty.manage`; `apps/api/src/loyalty-analytics.ts`), read from the ledgers so it agrees with guests' balances:

- Guests: members in all and new in the period, guests who ordered, how many came back (more than one order), on a streak now (2+ days up to yesterday), and members per rank.
- Orders: loyalty orders, all orders, and orders with a guest on them; eligible spending; share with a streak boost and the average multiplier.
- XP: from orders (order, recalc, reverse), bonus (badges and challenges), staff corrections.
- Tokens: given (issue, recalc, reverse rows), corrections, spent (confirmed or handed-over redemptions), expired, and the positive balances in wallets now with their value: the liability if every token is spent.
- Redemptions: count, guests, value to guests and cost, and the five rewards taken most.
- Badges unlocked and challenges done.

The dashboard's Loyalty page has an Analytics tab. Tests: `tests/loyalty-analytics.test.ts`.

## Experiments (Phase 5c)

An experiment tries other earning settings on a random share of guests (1% to 50%) and compares them with everyone else. Table `loyalty.experiments` (loyalty migration 0007); `apps/api/src/loyalty-experiments.ts`.

- What can change: reward rate, token release (issuance), XP rate and the streak settings. Everything else must equal the live settings.
- Grouping: a guest is in the test group when `fnv1a(experimentId + customerId) % 10000 < shareBp`. The same guest stays in the same group for the whole run. Starting saves the experiment's settings as a new config version marked with `experiment_id`; those versions never become the live settings. Orders of test guests are processed with that version, so a reversal later still uses the version the order earned with, even after the experiment ends.
- One experiment runs at a time. While it runs, saving the live settings is refused (409, "End the running experiment before changing the settings"), and an experiment can't start if the live settings changed since it was drafted.
- Two guests who spend the same can earn differently while it runs. Guests are not told they are in a test.
- Results per group: guests who ordered, orders, orders and spending per guest, share who came back, tokens given and their cost as a share of spending, average multiplier, rewards taken. Under 100 guests in a group the dashboard warns that differences are mostly luck.
- Routes (`loyalty.manage`, audited as `loyalty_experiment`): `GET/POST /loyalty/experiments`, `PUT /loyalty/experiments/:id` (a draft; once started only name and note), `POST .../:id/start`, `POST .../:id/end`, `GET .../:id/results`.
- The dashboard's Loyalty page has an Experiments tab. Tests: `tests/loyalty-experiments.test.ts`.

## Programs per brand (Phase 5d)

Each brand runs its own loyalty program (Omar, Dec 2026: brands separate for now, with a way to combine them later). Tables `loyalty.programs` and `loyalty.program_brands` (loyalty migration 0008); `apps/api/src/loyalty-programs.ts`.

- Everything in `loyalty.*` is keyed by `program_id` instead of the organization: settings versions, guest state, ledgers, lots, rewards, redemptions, badges, challenges, notices, notice choices and experiments. Members are keyed by (program, customer): Core customers stay per organization, so a guest of two brands has two separate balances.
- An order earns in the program of its branch's brand. A brand's app shows and spends only its own program. A reward from one brand can't pay for an order at another.
- A program is a group of brands. Every brand gets one on first use, named after it. Combining brands later only means pointing them at the same program in `program_brands`; no screen for that yet.
- Staff routes take `?program=`, `?brand=` or `?branch=` (default: the first brand's program). `GET /loyalty/programs` lists them. The till finds a reward code in any of the organization's programs. The dashboard's Loyalty page shows a Brand picker when there is more than one brand.
- Migration 0008 gives every existing brand a program and moves existing loyalty data to the program of each organization's oldest brand.
- Known limit: push devices are per guest, not per brand app, so with two brand apps on one phone a push can show in both apps (only one app exists today).
- Tests: `tests/loyalty-programs.test.ts`, `tests/loyalty-programs-migration.test.ts`.

## Stamp passport (Mabroom, Dec 2026)

The guest app shows loyalty as a passport of mystery Alexandria stamps. It sits on top of the engine
without changing what anything earns:

- **Points** are lifetime XP (1 per EGP times the streak, plus badge, challenge and staff bonuses).
- **Pieces**: every `stamps.piecePoints` points (default 100) tears off one piece of the current
  stamp; `stamps.piecesPerStamp` pieces (default 6) finish it. Rules: `packages/crumb-loyalty/src/stamps.ts`.
  Versions saved before stamps existed read the defaults (`stampRules()`).
- Pieces are a high-water mark (`loyalty.members.stamp_pieces`). A cancellation takes XP back but
  never a piece; the next piece waits until points reach `(pieces + 1) x piecePoints`.
- A finished stamp is written once to the stamp book (`loyalty.member_stamps`, numbered from 1)
  with the design it was, and a "stamp" notice goes to the inbox.
- **Designs** (`loyalty.stamps`): a series per program; a guest's nth stamp is the nth active design,
  repeating. `art` names a design the apps draw; `revealOrder` lists piece indexes (left to right,
  top to bottom) in the order they appear. `POST /loyalty/stamps/starter` adds Qaitbay, the Raml
  tram, Stanley Bridge and the Library. Designs are archived, never deleted.
- **Tokens** are unchanged (7% of eligible spending), separate from pieces: spending them never
  removes a piece. Levels still come from lifetime points.
- `collectStamps()` (`apps/api/src/loyalty-stamps.ts`) runs after an order (after badges and
  challenges) and after a staff XP correction. The summary's `passport` gives the current stamp's
  design (not its name: it's a mystery), pieces, points to the next piece and the book.
- The simulator reports `stampPieces` and `stampsCompleted`.
