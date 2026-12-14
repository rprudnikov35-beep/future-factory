# FUTURE FACTORY

Global platform to predict, influence and create the future.

An MVP foundation for a Telegram bot running on Cloudflare Workers with Cloudflare D1. The webhook accepts Telegram updates, deduplicates them, registers users, and handles the initial bot commands and menus.

## Stack

- Cloudflare Workers for the webhook handler
- Cloudflare D1 for application data
- TypeScript and Wrangler for local development and deployment

## Repository layout

```text
db/
  migrations/
    0001_initial.sql   Versioned initial D1 migration
    0004_cancel_manual_duplicate_posts.sql  Cancels manually published queue duplicates
  seed.sql            Season 01 forecasts, initiatives, and missions
  schema.sql          Initial D1 schema
content/
  season-01-launch.md Ready-to-post 45-day channel launch kit
src/
  index.ts            Worker routes and Telegram webhook handler
tests/
  worker.test.mjs     Node route and webhook checks
  database.test.mjs   SQLite schema and seed checks
package.json          Scripts and development dependencies
tsconfig.json         TypeScript settings
wrangler.jsonc        Worker and D1 binding configuration
```

## Local setup

1. Install Node.js 22.6 or newer.
2. Install dependencies with `npm install`.
3. Create a D1 database in Cloudflare when you are ready to use Cloudflare. This repository setup does not create Cloudflare resources.
4. Replace `REPLACE_WITH_D1_DATABASE_ID` in `wrangler.jsonc` with the D1 database ID.
5. Apply the schema locally with `npm run db:local`.
6. Load Season 01 forecasts, initiatives, and missions with `npm run db:seed:local`.
7. Copy `.dev.vars.example` to `.dev.vars` and fill the values locally. `TELEGRAM_ADMIN_IDS` is a comma-separated list of Telegram numeric user IDs. Run `/myid` in the bot to find your ID, then add it locally. For channel posting, set `TELEGRAM_CHANNEL_ID` to the channel username (for example `@yourchannel`) and make the bot an admin allowed to post. Keep all values private; `.dev.vars` is ignored by Git.
8. Run automated checks with `npm test`, then start the Worker with `npm run dev`.

Never commit bot tokens or other secrets. The Worker uses `TELEGRAM_BOT_TOKEN` to call Telegram's Bot API and `TELEGRAM_WEBHOOK_SECRET` to validate inbound requests.

## Routes

- `GET /health` — basic service health response.
- `POST /telegram/webhook` — accepts Telegram webhook updates. Requires `X-Telegram-Bot-Api-Secret-Token` to match `TELEGRAM_WEBHOOK_SECRET`.

After deployment, configure Telegram's webhook from the project folder with `npm run webhook:set -- <worker-base-https-url>`. The helper reads the token and webhook secret from `.dev.vars` without printing them. Set the bot's English command list and profile copy with `npm run telegram:profile`; this helper reads the token locally and never prints it.

User commands: `/start`, `/help`, `/menu`, `/events`, `/initiatives`, `/propose <slug> | <title> | <description>`, `/missions`, `/join <mission-slug>`, `/mission_submit <mission-slug> | <result>`, `/invite`, `/leaderboard`, `/profile`, `/points`, `/myid`, `/predict <event-slug> | <0–100 probability> | <rationale>`, `/vote <event-slug> | <choice>`, and `/results <event-slug>`. The menu has buttons for events, initiatives, missions, invites, leaderboard, profile, and points. Forecasts can be submitted from `/events` by selecting an event, tapping a suggested probability (0–100 in 10-point steps) or entering a custom whole number, then optionally adding a rationale. Share a direct forecast link such as `https://t.me/FutureFactoryGlobalBot?start=event_ai-ceo-2028` to open one specific question in the bot. A forecast can also be updated by submitting again. Predictions and votes are stored once per user and event; submitting again updates the entry. A user's first forecast earns 5 FP. A personal `/invite` link earns 10 FP when a newly referred user makes their first forecast. Set the nonsecret `TELEGRAM_BOT_USERNAME` and optional `TELEGRAM_CHANNEL_URL` values to enable invite links. `/leaderboard` ranks active participants by FP; `/profile` shows the individual contribution summary privately. On binary event resolution, the bot awards up to 50 FP using `round(50 × (1 − (probability − outcome)²))`, with probability and outcome converted to 0–1. `/results` shows aggregated vote counts.

Admin commands: `/ai_draft <brief>`, `/ai_queue`, `/ai_show <id>`, `/ai_publish <id>`, `/ai_reject <id>`, `/admin_help`, `/admin_stats`, `/post_queue`, `/post_cancel <slug>`, `/post_retry <slug>`, `/event_add <slug> | <title> | <description>`, `/event_resolve <slug> | yes or no | <source URL> | <notes>`, `/initiative_add <slug> | <title> | <description>`, `/initiative_queue`, `/initiative_review <slug> | approve or reject`, `/mission_add <slug> | <title> | <description> | <points>`, `/mission_queue`, and `/mission_review <mission-slug> | <participant-telegram-id> | approve or reject`. New events and missions are opened immediately; new initiatives are published immediately. Participants can propose initiatives; admins review those proposals. Approving a participant-submitted initiative adds 15 FP once to its creator's ledger. Approved mission submissions add the configured points to the participant's ledger. Resolving a binary event records the result, closes the event, and scores forecasts in the same D1 batch. Admin commands are limited to listed Telegram IDs in a private bot chat. Creations and reviews are recorded in `audit_logs`.

Webhook updates are keyed by Telegram's `update_id`, so completed redeliveries are acknowledged without reprocessing. Sender data is upserted into `users`.

## Database

The current schema is in `db/schema.sql`: `users`, `events`, `predictions`, `prediction_drafts`, `votes`, `initiatives`, `missions`, `mission_members`, `point_ledger`, `event_results`, `audit_logs`, `webhook_updates`, and `referrals`.

`db/schema.sql` is the current schema snapshot; `db/migrations/` is the source for applying versioned changes. `db/seed.sql` contains Season 01 forecast questions and resolution rules. Migration `0002_scheduled_channel_posts.sql` adds ten launch posts to a D1 queue. Migration `0004_cancel_manual_duplicate_posts.sql` preserves but cancels the nine launch posts already published manually. A 15-minute Cron Trigger publishes at most one due, uncancelled post per run after `TELEGRAM_CHANNEL_ID` is configured and the bot can post in that channel. Use `/post_cancel <slug>` to cancel an individual scheduled post. `content/season-01-launch.md` contains the launch sequence and editorial cadence. Migration `0005_prediction_drafts.sql` stores a participant's in-progress button-driven forecast so the interaction can continue across Telegram messages. Migration `0006_ai_content_drafts.sql` adds a private AI editorial draft queue. Apply migrations before deploying: `npm run db:local` for local development or `npm run db:remote` for the configured remote D1 database. `npm run db:seed:remote` writes starter content to a remote database.

## Checks

`npm test` runs Node tests for health, route handling, webhook configuration/input validation, and applies the schema and seed to an in-memory SQLite database. It does not require Cloudflare or Telegram credentials. `npm run typecheck` checks the Worker TypeScript source.

## Deployment

Deployment needs account-specific Cloudflare resources and is not preconfigured. After creating D1 and filling in its ID, apply migrations with `npm run db:remote`. Add `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, and `TELEGRAM_ADMIN_IDS` as Wrangler secrets, then deploy with `npm run deploy`. Configure Telegram's webhook URL and matching secret token separately. Keep secrets out of `wrangler.jsonc` and source control. Sample content can be loaded remotely with `npm run db:seed:remote` after reviewing `db/seed.sql`.


## AI editorial drafts

The Worker can use the native Cloudflare Workers AI binding (`AI`) with the `@cf/zai-org/glm-4.7-flash` model. Admins can generate a draft with `/ai_draft <brief>`, review it with `/ai_queue` and `/ai_show <id>`, then explicitly publish it with `/ai_publish <id>` or reject it with `/ai_reject <id>`. Drafts are never published automatically. Generation is restricted to admins and capped at two drafts per rolling 24 hours. The model is instructed not to invent facts, dates, sources, or citations; include source notes in the brief when factual claims need support.

Workers AI currently includes a daily free allocation of 10,000 Neurons. Usage beyond that may be billed on a Workers Paid plan, so monitor the Cloudflare Workers AI dashboard. The feature uses a free-tier-compatible model and a conservative request cap.
