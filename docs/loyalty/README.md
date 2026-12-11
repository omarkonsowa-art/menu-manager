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

## Acceptance tests

Tests A to G of the spec, plus the milestone examples, are in `tests/crumb-loyalty-engine.test.ts`.
H (idempotency) and J (reconciliation) need the ledgers and come with the database PR. I (redemption) comes with the marketplace.
