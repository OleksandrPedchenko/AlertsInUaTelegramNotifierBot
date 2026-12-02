# Alerts Cron Worker

One-shot Node.js job that fetches active air raid alert state for a region and triggers a notifier.

## Requirements

- Node.js 18.18+ (Node 20+ recommended)

## Setup

1. Install dependencies:
   ```bash
   npm install --cache .npm-cache
   ```
2. Create `.env` from `.env.example` and set your real `ALERTS_API_TOKEN`, `TG_BOT_TOKEN`, and `TG_CHAT_ID`.
3. Run once manually:
   ```bash
   npm start
   ```

   This runs the dedicated alerts cron entrypoint at `src/jobs/alerts/index.js`.

   Enable or disable either scheduled job by updating its flag in `.env`:
   ```bash
   npm run disable:alerts
   npm run enable:alerts
   npm run disable:poe
   npm run enable:poe
   ```

   Run the light queue job manually:
   ```bash
   npm run start:light
   ```

   Run the editable light mock server:
   ```bash
   npm run start:light:mock
   ```

   Open `http://127.0.0.1:3010/` to edit the schedule or the exact HTML returned by the mock. Point the worker at the mock with:
   ```env
   LIGHT_POE_URL=http://127.0.0.1:3010/customs/dynamicgpv-info.php
   ```

4. Run tests:
   ```bash
   npm test
   ```

## Environment Variables

- `ALERTS_ENABLED` (optional): set `false` to make the alerts job exit without doing work. Default `true`.
- `ALERTS_API_TOKEN` (required): bearer token for Alerts API.
- `ALERTS_API_HOST` (optional): default `https://api.alerts.in.ua`.
- `ALERTS_API_PATH_TEMPLATE` (optional): default `/v1/iot/active_air_raid_alerts/{regionId}.json`.
- `ALERTS_USE_ACTIVE_ENDPOINT` (optional): if `true`, uses active alerts endpoint (`/v1/alerts/active.json`) and maps response to `A/N` based on matching criteria. Default `false`.
- `ALERTS_ACTIVE_API_PATH` (optional): endpoint path used when `ALERTS_USE_ACTIVE_ENDPOINT=true`. Default `/v1/alerts/active.json`.
- `ALERTS_ACTIVE_MATCH_CRITERIA` (required when `ALERTS_USE_ACTIVE_ENDPOINT=true`): JSON object for exact alert match (all provided keys must match exactly). Example: `{"alert_type":"air_raid","location_oblast":"Полтавська область","finished_at":null}`.
- `ALERTS_ACTIVE_STUB_FILE` (optional): local JSON file path used for stub mode in active endpoint mode. Default `response.json` (resolved from project root).
- `REGION_ID` (optional): default `19`.
- `TG_BOT_TOKEN` (required): Telegram bot token from BotFather.
- `TG_CHAT_ID` (required): target chat ID (user/group/channel).
- `ALERTS_USE_STUB` (optional): if `true`, skips external API request and uses local stub. Default `false`.
- `ALERTS_STUB_RESPONSE` (optional): stub alert state char (`N`, `A`, or `P`) for legacy endpoint mode only. Default `N`.
- `ALWAYS_SEND_TG_MESSAGE` (optional): if `true`, always sends Telegram message and skips diff check. Default `false`.
- `TREAT_P_AS_A` (optional): if `true`, converts incoming `P` status to `A` before diff check and notification template selection. Default `false`.
- `HTTP_TIMEOUT_MS` (optional): request timeout in milliseconds, default `10000`.
- `HTTP_MAX_RETRIES` (optional): number of retries for transient failures, default `2`.
- `HTTP_RETRY_BASE_DELAY_MS` (optional): linear backoff base delay in milliseconds, default `500`.
- `TG_HTTP_TIMEOUT_MS` (optional): Telegram request timeout in milliseconds, default `10000`.
- `TG_HTTP_MAX_RETRIES` (optional): Telegram request retries for transient failures, default `2`.
- `TG_HTTP_RETRY_BASE_DELAY_MS` (optional): Telegram retry base delay in milliseconds, default `500`.
- `LOCK_FILE_PATH` (optional): lock file path, default `.alerts-job.lock`.
- `STATE_FILE_PATH` (optional): persisted last-seen state file, default `.alerts-last-state.json`.
- `LOG_FILE_PATH` (optional): JSON-lines log file path (resolved from project root), default `alerts.log`.
- `LOG_RETENTION_DAYS` (optional): removes rotated files after `N` days and rotates an active file at least daily; `0` disables archive cleanup and age-based rotation. Default `7`.
- `LOG_MAX_FILE_BYTES` (optional): rotate the active JSON-lines file before the next entry would exceed this size; default `10485760` (10 MiB). A single large entry or overlapping writes can exceed the limit briefly.
- `LOG_MAX_FILES` (optional): retain at most this many older rotated files after the short overlap grace period when retention is enabled; default `7`.
- `LOKI_IP` (optional): Loki host/IP for pushing logs, default `192.168.0.41`.
- `LOKI_PORT` (optional): Loki HTTP port, default `3100`.
- `LOKI_PROTOCOL` (optional): Loki protocol, default `http`.
- `LOKI_APP_LABEL` (optional): Loki `app` label value, default `alerts-tg-bot`.
- `LOKI_TIMEOUT_MS` (optional): Loki push timeout in milliseconds, default `2000`.

### Light Job Variables

- `LIGHT_ENABLED` (optional): set `false` to make the POE light job exit without doing work, including subscription fanout. Default `true`.
- `LIGHT_QUEUE` (optional): queue number, `1..6`. Falls back to xbar-style `VAR_QUEUE`, then `5`.
- `LIGHT_SUB_QUEUE` (optional): subqueue number, `1..2`. Falls back to xbar-style `VAR_SUB_QUEUE`, then `1`.
- `LIGHT_TG_CHAT_ID` (optional): Telegram chat/channel for light notifications. Falls back to `TG_CHAT_ID`.
- `LIGHT_SUBSCRIPTIONS_FILE` (optional): path to a JSON file with queue/subqueue/chat subscriptions. When set, the light job fetches POE once and processes every subscription; `LIGHT_QUEUE`, `LIGHT_SUB_QUEUE`, and `LIGHT_TG_CHAT_ID` are used only by the single-queue mode and test commands.
- `LIGHT_POE_URL` (optional): POE HTML schedule URL. Default `https://www.poe.pl.ua/customs/dynamicgpv-info.php`. Plain HTTP is accepted only for localhost mock URLs.
- `LIGHT_MOCK_HOST` / `LIGHT_MOCK_PORT` (optional): host and port for `npm run start:light:mock`. Defaults to `127.0.0.1:3010`.
- `LIGHT_USE_STUB` (optional): if `true`, skips the POE GET request and reads HTML from `LIGHT_STUB_FILE`. Default `false`.
- `LIGHT_STUB_FILE` (optional): local HTML fixture for stub mode. Default `light-example.html`.
- `LIGHT_TREAT_YELLOW_AS_GREEN` (optional): defaults to `true`. Treats POE yellow `light_3` periods as light on in messages, change comparisons, summaries, and return reminders. Set `false` to show yellow as tentative and say light may return. POE's raw statuses remain in saved state, so switching modes alone does not announce a schedule change.
- `LIGHT_SCHEDULE_IMAGE_ENABLED` (optional): defaults to `true`. Each schedule publication or revision sends one post with a compact timeline photo and the full text as its caption. If the text exceeds Telegram's photo-caption limit, the bot sends a text-only post to preserve the full schedule. Set `false` to send text only. Outage reminders remain text messages.
- `LIGHT_PIN_TODAY_SCHEDULE` (optional): defaults to `true`. The first today post is pinned per chat. Later today revisions still send their usual comparison post and update the pinned post to the current image and full schedule. On the first run after enabling this feature, or after a new day begins, the worker sends a current today snapshot and pins it. The bot needs permission to pin messages. Set `false` to disable this behavior.
- `LIGHT_SCHEDULE_IMAGE_LAYOUT` (optional): `horizontal` by default. Set `vertical` to try two side-by-side 12-hour vertical timelines, each divided into 30-minute cells. The setting changes only the generated image.

The image renderer uses `sharp`; run `npm ci` after updating the VM. Install a font with Ukrainian Cyrillic glyphs (for example `fonts-dejavu-core` on Debian) so the timeline labels render correctly.
- `LIGHT_CHANGE_SUMMARY_PROVIDER` (optional): `local` by default; computes outage changes from POE's 30-minute cells without an API request. Set `gemini` to keep Gemini-generated summaries. Switching providers keeps the existing schedule and delivery state.
- `GEMINI_API_KEY` or `LIGHT_GEMINI_API_KEY` (optional): required only when `LIGHT_CHANGE_SUMMARY_PROVIDER=gemini` and Gemini summaries are enabled.
- `LIGHT_GEMINI_ENABLED` (optional): controls Gemini summaries only in `gemini` mode. It defaults to `true` there; set it to `false` to omit summaries.
- `LIGHT_GEMINI_MODEL` (optional): Gemini model ID. Default `models/gemini-flash-lite-latest`.
- `LIGHT_GEMINI_API_BASE_URL` (optional): default `https://generativelanguage.googleapis.com/v1beta`.
- `LIGHT_GEMINI_TIMEOUT_MS`, `LIGHT_GEMINI_MAX_RETRIES`, `LIGHT_GEMINI_RETRY_BASE_DELAY_MS` (optional): Gemini request retry settings.
- `LIGHT_GEMINI_TEMPERATURE`, `LIGHT_GEMINI_MAX_OUTPUT_TOKENS` (optional): Gemini generation settings.
- `LIGHT_GEMINI_MIN_INTERVAL_MINUTES`, `LIGHT_GEMINI_MAX_DAILY_REQUESTS` (optional): multi-group Gemini request budget. Defaults to at most one request every 5 minutes and 20 requests in any rolling 24 hours. When the budget is reached, notifications still send with raw old/new schedules.
- `LIGHT_HTTP_TIMEOUT_MS`, `LIGHT_HTTP_MAX_RETRIES`, `LIGHT_HTTP_RETRY_BASE_DELAY_MS` (optional): light job HTTP retry settings; fall back to shared `HTTP_*` values.
- `LIGHT_TG_HTTP_TIMEOUT_MS`, `LIGHT_TG_HTTP_MAX_RETRIES`, `LIGHT_TG_HTTP_RETRY_BASE_DELAY_MS` (optional): light Telegram retry settings; fall back to shared `TG_HTTP_*` values.
- `LIGHT_LOCK_FILE_PATH` (optional): default `.light-job.lock`.
- `LIGHT_STATE_FILE_PATH` (optional): default `.light-last-state.json`.
- `LIGHT_ALWAYS_SEND_TG_MESSAGE` (optional): if `true`, sends a Telegram message on every run. Default `false`.
- `LIGHT_OUTAGE_REMINDER_BEFORE_MINUTES` (optional): sends one reminder before each turn-off and turn-on transition when it starts in `N` minutes or less. Default `0` disables reminders. Reminder IDs include the date so the same time can notify again tomorrow.
- `LIGHT_CURRENT_MINUTE` (optional): override the local clock for a regular light run with an integer from `0` to `1439`; the live scenario command uses `--time HH:MM` instead.

### Local POE mock

`npm run start:light:mock` serves a horizontally scrolling 48-cell schedule builder for today and tomorrow, queues `1–6`, and subqueues `1–2`. Builder edits save automatically. The raw editor can replace exactly the HTML returned by `GET /customs/dynamicgpv-info.php`; “Load generated” copies the current builder output into the editor, and “Use schedule builder” switches the endpoint back to generated HTML. The mock still supports `POST /customs/search-disconnection.php` for compatibility, but the light worker does not call it. Changes take effect without restarting the server.

### Multiple queues and Telegram groups

Copy `light-subscriptions.example.json` to `light-subscriptions.json` and set `LIGHT_SUBSCRIPTIONS_FILE=light-subscriptions.json` in `.env` or the light systemd service. The example lists all 12 queue and subqueue keys, disabled by default. Set `enabled` to `true` and add chats to `chats` for each queue you want to track. You may remove unused keys; at least one enabled queue with a chat is required. Duplicate chat IDs within one queue are rejected. Keep `TG_BOT_TOKEN` and any Gemini API key in `.env`, not the JSON file. The local `light-subscriptions.json` file is ignored by Git.

Each chat can override notification behavior independently, even when two chats follow the same queue or one chat follows several queues. Omitted settings inherit the matching `LIGHT_*` values from `.env`:

```json
{
  "queues": {
    "6.1": {
      "enabled": true,
      "chats": [
        { "chatId": "CHAT_A", "settings": { "changeSummaryProvider": "local", "outageReminderBeforeMinutes": 10 } },
        { "chatId": "CHAT_B", "settings": { "changeSummaryProvider": "gemini", "scheduleImageEnabled": false } }
      ]
    }
  }
}
```

Allowed settings are `gavNotifications`, `changeSummaryProvider` (`local` or `gemini`), `treatYellowAsGreen`, `scheduleImageEnabled`, `pinTodaySchedule`, `scheduleImageLayout` (`horizontal` or `vertical`), `alwaysSendTgMessage`, and `outageReminderBeforeMinutes` (`0..1440`). The on/off settings take JSON booleans. Unknown keys and invalid values fail before the POE request. The old `chatIds` arrays and top-level `subscriptions` array still work; a queue entry cannot contain both `chats` and `chatIds`. The POE request, bot token, retry settings, state file, lock, and Gemini request budget remain shared.

`gavNotifications` is off for every chat unless explicitly set to `true` in its settings through JSON or the subscription Web UI. The Web UI labels this setting **ГАВ / СГАВ alerts**. When enabled, the light job reads new posts from the public `@poltavaOE` channel and sends ГАВ and СГАВ application and cancellation notices. It sends each post once per chat, including when that chat subscribes to several queues. The first run after enabling records the latest post without sending historical notices; disabling and re-enabling resets that baseline. A failed delivery retries on the next run. Channel polling depends on Telegram's public web preview format.

To convert an existing file, first preview the result, then write it with a backup:

```sh
npm run light:subscriptions:convert -- --file light-subscriptions.json
npm run light:subscriptions:convert -- --file light-subscriptions.json --write
```

The write command saves the original as `light-subscriptions.json.bak`. Run it against the file used by your scheduled bot only when that bot runs this updated code; older code does not read `chats`.

To return to `main`, stop the light job and editor, then preview and write the old `chatIds` format before switching branches:

```sh
npm run light:subscriptions:revert -- --file light-subscriptions.json
npm run light:subscriptions:revert -- --file light-subscriptions.json --write
git switch main
```

The reverse command saves a uniquely named full new-format backup beside the file. `main` cannot use per-chat settings; configure any needed notification defaults in `.env` before restarting the light job.

To edit subscriptions in a browser, start the editor when needed:

```sh
npm run light:subscriptions:web
```

It reads `LIGHT_SUBSCRIPTIONS_FILE` from `.env` and uses port 3020. If the machine has several private network addresses, pass `--host YOUR_LAN_IP`; `--file` and `--port` are also supported. Open the printed URL from another device on your network, then stop the editor with Ctrl+C. There is no access code: anyone who can reach this address can edit the file while the editor is running. Save makes a `.bak` copy and checks for changes made outside the page. Saving does not send messages; new destinations receive their first schedule on the next normal bot run.

The **Telegram chats** section uses `TG_BOT_TOKEN` from `.env` to show channel and group IDs found in the subscription file or the bot's recent pending updates. Click **Copy ID**, then add or replace a chat ID under the desired queue and save. Telegram's Bot API cannot enumerate every channel a bot belongs to: updates expire after 24 hours and may already have been consumed by another bot process or webhook. To discover a missing channel, post there or re-add the bot, then click **Refresh chats**. This lookup does not acknowledge or consume updates.

`npm run start:light` remains the systemd command. With the subscriptions file configured, each run fetches the POE schedule once, evaluates each unique queue, and sends Telegram messages to the corresponding chats. Delivery state is saved per queue and chat. If one chat fails, other successful deliveries stay recorded, and only the failed chat retries on the next run. The first run in multi-group mode sends an initial schedule to every configured chat; the old single-queue state is not reused.

Today's and tomorrow's schedules are matched by calendar date and always sent as separate posts, including on the first run. Each post has the full text in the photo caption. When tomorrow's schedule first appears, it is sent without an old/new comparison or summary request. Later changes to a published schedule show aligned “Було” and “Тепер” timelines for that date. A change only to tomorrow sends only the tomorrow post. If both days change, both are sent; a failed second day retries without resending the first. Revisions show the selected change summary when available and full old/new periods in the caption. Reminders put the full current schedule in an expandable quote. Each day's text and image show daily light-on and light-off totals as `🟢 +HH:MM · 🔴 −HH:MM`. By default, both POE green and yellow periods appear as 🟢 light on, with adjoining periods merged. Set `LIGHT_TREAT_YELLOW_AS_GREEN=false` to show yellow periods and their total as 🟡 tentative and send cautious return reminders; 🔴 always means light off.

If a successful POE response contains no schedule table and explicitly says that GPV/outages are not planned, the worker treats today as `00:00–24:00` light on (`🟢 +24:00 · 🔴 −0:00`). A previously published outage schedule then produces a normal today revision with a fixed no-schedule summary, without asking Gemini. An absent tomorrow table does not announce a cancellation: the last published schedule for that calendar date stays in delivery state until a valid replacement or date rollover. A missing queue row in a present table or an unrelated error page still fails parsing. The exact POE wording for this case has not yet been captured, so the notice matcher may need adjustment when a real response is available.

For today's revisions, a change that affects only completed 30-minute cells is saved without notifying or requesting Gemini. The current cell is still relevant until it ends; tomorrow's changes are compared across the full day. Local summaries compare outage slots and show full old and new intervals for relevant changes, including an outage start that has already passed. Period order or formatting alone does not trigger a revision. In strict yellow mode, a change only between yellow and green still sends the old/new schedule but has no outage summary.

When `LIGHT_CHANGE_SUMMARY_PROVIDER=gemini`, one batch request covers all changed queue schedules in that run, including queues followed by multiple chats. No Gemini call is made for unchanged schedules, reminders, or initial schedules without a previous version. Successful summaries are cached for the same schedule change and half-hour time slot. A failed or incomplete Gemini response falls back to the raw old/new schedule, with a 15-minute cooldown before another attempt for the same change. A rolling request budget defaults to at most one Gemini attempt every 5 minutes and 20 attempts per 24 hours; the cache keeps its 100 most recent entries. These safeguards reduce free-tier usage but cannot guarantee availability when the same Google project is used elsewhere.
The batch makes no immediate retry after a Gemini error; `LIGHT_GEMINI_MAX_RETRIES` still applies to the legacy single-queue path.

### Live light notification scenarios

Set `TG_BOT_TOKEN` in `.env`. If `LIGHT_SUBSCRIPTIONS_FILE` is configured, each case sends real Telegram messages to every subscribed chat using its assigned queue; otherwise set `LIGHT_TG_CHAT_ID` for a single demo group. Revision cases use local summaries by default. To try Gemini, set `LIGHT_CHANGE_SUMMARY_PROVIDER=gemini` and `GEMINI_API_KEY` or `LIGHT_GEMINI_API_KEY`. `no-schedule-today` uses a fixed summary, and `tomorrow-appears` skips Gemini even when a key is configured:

```sh
npm run test:light:live -- --list
npm run test:light:live -- --case initial
npm run test:light:live -- --case schedule-change
npm run test:light:live -- --case today-shorter
npm run test:light:live -- --case tomorrow-appears
npm run test:light:live -- --case tomorrow-change
npm run test:light:live -- --case double-change
npm run test:light:live -- --case no-schedule-today
npm run test:light:live -- --case off-reminder --time 20:50
npm run test:light:live -- --case tentative-on --time 15:50
npm run test:light:live -- --case midnight-off --time 23:50
npm run test:light:live -- --case midnight-tentative-on --time 23:50
npm run test:light:live -- --case schedule-and-off --time 20:50
LIGHT_SCHEDULE_IMAGE_LAYOUT=vertical npm run test:light:live -- --case initial
LIGHT_SCHEDULE_IMAGE_LAYOUT=vertical npm run test:light:live -- --case today-shorter
```

`--time HH:MM` sets the worker's current local clock time for the run. Each case has a default time shown by `--list`; `--lead N` changes the reminder window from the default 10 minutes. Without subscriptions, `--queue 1..6` and `--subqueue 1..2` select the queue shown in the message (defaults `5.1`). With subscriptions, each configured queue is used and these two flags are unavailable. A reminder sends only if its transition falls after the selected time and within the lead window. `schedule-and-off` sends a revision to each subscribed queue and an off reminder only to queues approaching their fixed outage start. The scenarios use a demo fixture derived from all 12 POE queues captured on 6 October 2026. Three rows were adjusted to follow the cycle rules below. `schedule-change` extends today's first outage by 30 minutes; `today-shorter` and `tomorrow-change` shorten an outage by 30 minutes. `double-change` shortens one tomorrow outage and extends another in the same message. `no-schedule-today` serves a 200 OK mock HTML notice without a table and changes a previously scheduled day to all green; no Gemini key is needed for this case. These revision cases keep outage starts fixed and move each 30-minute tentative return period with the corresponding outage end. Each command starts a temporary local POE mock server, fetches its GET endpoint once, and uses isolated state, so it does not call live POE or change the mock builder at `127.0.0.1:3010` or the worker's saved state. Live scenario commands disable pinning so their temporary state cannot leave unmanaged pins in demo chats.

**Mock schedule rules:** Each queue has its own six-hour cycle times, which may differ between today and tomorrow. Subqueue 1 outage starts are on the hour; subqueue 2 starts are on the half-hour. The day contains four such cycles; a cycle may be entirely green. When an outage is scheduled, the sequence is red (no power), exactly one 30-minute tentative return period, then green (power on) until the next fixed outage start. A schedule revision changes only the end of the red period: extending it moves the tentative period later and shortens green time; shortening it does the reverse. The start of that outage does not move. The earlier `start-later` demo was removed because it violated this rule. The old definite `on-reminder` mock was removed because it skipped the required tentative return period; whether to remind before confirmed green is still to be decided. These are rules for generating mock changes; the worker still parses the actual POE schedule as received.

To fetch the **real POE schedule** and emulate the current local time, use:

```sh
npm run test:light:poe -- --time 16:50
npm run test:light:poe -- --time 17:50 --queue 5 --subqueue 1 --lead 20
npm run test:light:poe -- --time 23:50 --always
```

This command always calls the official POE schedule GET endpoint, even if `.env` points the regular worker at localhost. It sends real Telegram messages to `LIGHT_TG_CHAT_ID` (or `TG_CHAT_ID`). It keeps its own state in `.light-poe-test-state.json`, so the first run sends the current schedule and later runs send only changes or reminders within `--lead` minutes. `--always` also sends the schedule when it is unchanged. Choose a time just before a transition in the **actual POE schedule** to trigger a reminder; the examples alone do not guarantee one. A later changed schedule makes a Gemini request only when `LIGHT_CHANGE_SUMMARY_PROVIDER=gemini` is set. The emulated time uses today's local date.

## Cron Setup (Every N Minutes)

Use system cron to execute this one-shot script every `N` minutes.

Example for every `5` minutes:

```cron
*/5 * * * * cd /Users/olexandrpedchenko/projects/AlertsTgBot && /usr/bin/env node src/jobs/alerts/index.js
```

Example light job every minute:

```cron
* * * * * cd /Users/olexandrpedchenko/projects/AlertsTgBot && /usr/bin/env node src/jobs/light/index.js
```

## Project Layout

- `src/lib/`: shared one-shot job runner, lock, logger, config readers, HTTP retry client, Telegram sender, and keyed JSON state store.
- `src/jobs/alerts/`: alert-specific config, API parsing, state fingerprinting, and Telegram message text.
- `src/jobs/light/`: POE schedule job. Single-queue mode uses the configured queue/subqueue; multi-group mode uses a subscriptions JSON file and per-chat delivery state.

## Notes

- In legacy mode, successful API response is expected to be a single char: `N`, `A`, or `P`.
- In active endpoint mode (`ALERTS_USE_ACTIVE_ENDPOINT=true`), response is expected to be JSON with an `alerts` array. The worker emits `A` if at least one object matches:
  - `ALERTS_ACTIVE_MATCH_CRITERIA` (exact key/value matching).
  Otherwise it emits `N`.
- The first matching alert’s `alert_level` is stored as `alertLevel` and displayed as `🟡 Жовтий рівень` or `🔴 Червоний рівень`. Level changes also trigger notifications. Missing or unsupported levels omit the level line. The active endpoint mock (`response.json`) includes both levels.
- If both `ALERTS_USE_STUB=true` and `ALERTS_USE_ACTIVE_ENDPOINT=true`, stub data is loaded from `ALERTS_ACTIVE_STUB_FILE` instead of `ALERTS_STUB_RESPONSE`.
- For active development without consuming API limits, set `ALERTS_USE_STUB=true`.
- Notifications are sent via Telegram Bot API `sendMessage`.
- Notification is sent only when current state differs from the previously stored state.
- Set `ALWAYS_SEND_TG_MESSAGE=true` to bypass the diff check and notify on every run.
- Set `TREAT_P_AS_A=true` if your business rule requires treating partial alert (`P`) as full alert (`A`).
- The job uses a lock file to avoid overlapping runs.
- Logs are emitted as JSON lines for easier ingestion in production logging systems.
- Logs are persisted to `LOG_FILE_PATH` (default `alerts.log` in project root). The default `.gitignore` already excludes `*.log`.
- Both jobs may share this file. Rotation renames it to a unique `*.log` archive and opens the active path for each append, so concurrent runs do not retain a stale file descriptor. Old archives are pruned at logger startup without reading their contents. Recently rotated files have a one-minute grace period before pruning to protect writes already in progress; archive count can temporarily exceed `LOG_MAX_FILES`.
- No `logrotate` setup is needed. Existing `.env` files can keep `LOG_FILE_PATH` and `LOG_RETENTION_DAYS`; the new limits are optional. On the first run after upgrade, an oversized historical file becomes an archive. Review disk space for that one-time archive; later starts remove it according to the configured limits and age after the grace period.
- Logs are also buffered during a run and pushed to Loki after the job finishes at `LOKI_PROTOCOL://LOKI_IP:LOKI_PORT/loki/api/v1/push` with `app`, `level`, and `job` stream labels.
- Actionable job and pin failures use `level=error` for Grafana alerts. Expected overlaps, retries, and optional Gemini or image fallbacks use lower levels. A malformed state file stops the run without overwriting it; inspect or restore that file before retrying. A lock owned by a dead process is removed automatically; concurrent recovery is guarded by a temporary `.recovery` file. An invalid lock owner or stale recovery guard fails visibly and needs manual cleanup.
- If Loki itself is unavailable, the logger reports the push failure to stderr and the JSON-lines file remains the local record. Grafana cannot alert on logs that Loki did not receive, so monitor Loki ingestion separately.
- If a POE page fails schedule parsing, the light job saves up to the first 256 KiB as `.light-poe-parse-failure.html` beside `LIGHT_STATE_FILE_PATH` with file mode `0600`. A warning logs the queue, HTTP status, full and saved byte counts, SHA-256 hash, and path, without sending the HTML to Loki. A later parse failure overwrites the snapshot; the original error still fails the run.

### CPU and performance dashboard

Each enabled `alerts` and `light` execution writes one INFO-level `job_performance` JSON event, including failed and lock-skipped runs. It records a `runId`, status, CPU user/system/total milliseconds, elapsed milliseconds, CPU utilization, notification count, and whether an image was rendered. `job_phase_performance` events measure state I/O, fetching, HTML parsing, schedule comparison, notification preparation, Telegram delivery, Gemini processing, image rendering, and light fan-out operations when those paths execute. Search for a `runId` in the dashboard's detailed log panels to see the related phases. The events use the existing Loki logger and flush with the job's other logs. `runId` stays in the JSON line, not in Loki labels.

Both event types also record current RSS, V8 heap used and allocated, V8 heap limit and utilization percentage, external memory, and array buffers, all in bytes except the percentage. `peakRssBytes` is the operating system's lifetime process peak; `peakObservedHeapUsedBytes` is the largest heap value sampled at job and phase boundaries and can miss a brief spike. The signed `*DeltaBytes` fields compare each phase or job end with its start; garbage collection can make them negative. The job event adds `processWallMs` and `processCpuMs` (user, system, and total) measured from process start, including module loading and logger initialization that precede the existing job timer. These process values end when the performance event is emitted, before its final Loki flush. They are meaningful for the one-shot Node.js services and are not Cloudflare Workers metrics.

Open [Alerts Bot — CPU & RAM Performance](http://192.168.0.41:3000/d/alerts-bot-cpu-performance) in Grafana. It defaults to 24 hours with one-minute refresh; use the time picker for 7 or 30 days, the job filter for `alerts` or `light`, and the CPU threshold field for comparison. The RAM section shows process-lifetime peak RSS, RSS at job completion, used and sampled peak JavaScript heap, heap utilization, and average net memory change by phase. The dashboard source is [`grafana/performance-dashboard.json`](grafana/performance-dashboard.json). To reapply it after a Grafana reinstall, set `GRAFANA_URL` and an existing `GRAFANA_TOKEN` (or `GRAFANA_USER` and `GRAFANA_PASSWORD`) in your shell, then run `node scripts/deploy-performance-dashboard.js`. Optional `GRAFANA_LOKI_UID` selects a datasource if Grafana has more than one Loki source; `GRAFANA_FOLDER_UID` selects a folder. The script uses the fixed dashboard UID, checks the saved datasource, runs sample LogQL queries, and compares alert rules before and after. Never put credentials in the repository.

CPU time is process-wide CPU consumed while a measurement is open; wall time includes waiting for HTTP, Telegram, timers, and disk. CPU utilization is CPU time divided by elapsed time, so it can exceed 100% when native code uses multiple threads. Phase measurements are **inclusive**: for example, image rendering inside notification preparation appears in both phases. Do not add phase CPU values to estimate job CPU. A phase can also include unrelated process work. Native `sharp`, machine hardware, startup, and runtime differences make local CPU an approximate indicator for Cloudflare Workers, not an equivalent billable CPU measure. The 10 ms line is a reference, not an alert.

After 24 hours, compare polling and notification-producing runs, inspect p95 and maximum CPU by job, then sort phase panels to find expensive parsing, rendering, or delivery. Filter a high-CPU run by its `runId` and inspect phase logs. No CPU alerts are installed; consider one only after collecting a baseline and choosing a threshold that matches local behavior.

### Missing job execution alerts

Grafana evaluates separate `AlertsTgBot: missing Alerts success` and `AlertsTgBot: missing Light success` rules every minute. Each fires when its job has no successful `job_performance` event in Loki for five minutes. Both timers run every minute, so this covers about five missed or failed executions without waiting through an additional pending period. A skipped or failed run does not count as success. The rules use the existing `TG Notification` contact point, fire on Grafana No Data or query errors, and return to normal after a new successful event is evaluated. The existing error-log alert remains separate.

To restore these rules after a Grafana reinstall, first restore the existing `AlertsTgBot: error logs` rule and `TG Notification` contact point. Set `GRAFANA_URL` and `GRAFANA_TOKEN` (or `GRAFANA_USER` and `GRAFANA_PASSWORD`) in your shell, then run `node scripts/deploy-missing-execution-alerts.js`. The script creates or updates only the two missing-success rules in the error rule's folder and evaluation group. Keep Grafana credentials out of the repository.

For failures that occur before the app can write or push a log, see the [systemd journal to Loki proposal](docs/systemd-journal-to-loki-proposal.md). It is a follow-up design, not a deployed collector.
- The light job fetches the POE schedule with one GET request, parses today/tomorrow tables, and sends a Telegram message only when the selected queue/subqueue schedule fingerprint changes.
- For light job development without touching POE, set `LIGHT_USE_STUB=true`; by default it parses `light-example.html` from the project root.
- Changed light notifications use local outage calculations by default. With `LIGHT_CHANGE_SUMMARY_PROVIDER=gemini`, they send normalized previous/current segments to Gemini using `models/{model}:generateContent`. Either summary appears above an expandable quote with `Було` / `Тепер`; the quote still contains the full old and new schedules if summarization fails.
- The light job also sends one reminder before each turn-off and turn-on transition when `LIGHT_OUTAGE_REMINDER_BEFORE_MINUTES` is set. Sent reminders are persisted in `LIGHT_STATE_FILE_PATH` and keyed by date so they can recur on later days.
