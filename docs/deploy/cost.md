# Pilot running cost

**Test setup (now): $5 a month.** Workers Paid only; Neon free plan; see [test-setup.md](test-setup.md).
The figures below are for the pilot at full traffic.

Rough monthly figure for the pilot at **125,000 menu visits a month** (1.5 million a year), from
list prices as remembered on 2 October 2026. Verify before quoting; prices change. Once the
Running costs and reliability page is in use, it shows the real usage and cost per branch.

| Item | Usage at 125k visits | Cost a month |
| --- | --- | --- |
| Cloudflare Workers paid plan | ~0.6M requests (10M included), KV reads 0.25M (10M included), R2 reads 0.125M (10M included), Hyperdrive included | **$5** |
| Cloudflare Durable Objects (Crumb Dispatch live updates, once Dispatch is on) | One object per branch topic; hibernating sockets cost nothing while idle. A pilot branch with a few consoles and drivers is roughly 0.1–0.3M requests (1M included) | $0 within the paid plan; about $0.15 per extra million |
| Cloudflare Queues (analytics, once on) | ~1.1M operations (1M included) | under $0.10 |
| Neon Postgres, entry paid plan | Small catalog; analytics adds ~3M rows a month (about 1–2 GB a month before rollups) | **about $19** (usage-based; heavier if the database never sleeps) |
| Resend | Invitations and resets, far under the free 3,000 a month | $0 |
| Claude API for PDF and photo imports | Capped at $1 a job and $20 per organization a month; a few imports a month expected | **$0–20**, usually a few dollars |
| GitHub Actions | Deploys and tests; the uptime schedule stays off | $0 within the free minutes |
| Domain and DNS | `crumblabs.app` already owned; Cloudflare DNS is free | $0 |

**Total: about $25–30 a month**, up to about $45 in a month with heavy AI imports.

What moves it: Neon compute is the main variable (analytics ingest keeps the database awake more),
and dish photos, once built, will add image storage and delivery, shown separately. Traffic
itself is cheap: ten times the pilot's visits stays inside the Workers plan's included amounts.
