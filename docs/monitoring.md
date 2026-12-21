# Health and telemetry

Open **Health** in the local owner's planner. The number on the button counts items needing attention at the last refresh. Acknowledge an item to quiet it until it clears, snooze for an hour, or resume it. Resolving the underlying condition clears the item. Open the draft to reconcile uncertain delivery before trying again. Health never retries a post.

[Desktop alerts](images/system-health.png) · [Mobile preferences](images/system-health-mobile.png)

## Internal checks

Postbox checks once a minute and when opening or refreshing Health. It flags unconfirmed or rejected delivery, scheduled work at least 15 minutes overdue, seven empty brand-local days, missing tokens, failed account discovery, access denied by a provider, full Buffer Free accounts and three failed AI requests in 15 minutes. Token presence alone cannot prove that an account still works. Discovery checks use the last attempt in this process. For Buffer use **Channels → Manage connection** to set a reminder seven days before key expiry. A saved date takes precedence over operator expiry settings. Health itself makes no extra calls to social providers.

In-app monitoring is on. External reporting, heartbeat requests, remote polling and scraping are off by default. Alert identities, acknowledgements and preferences persist in `alerts.json`. Health counters and recent failure samples restart with the process.

## Operator configuration

Place `observability.json` in the private Postbox data directory (`/data` in Docker), owned by the app user with mode 0600. Keep only the sections you want. Replace all illustrative values before use. Restart to load file changes. Protect this file like the provider keys and remove it before starting a copy of a production backup.

```json
{
  "trace": "langfuse",
  "traces": {
    "langfuse": {
      "url": "https://traces.example.org/api/public/otel/v1/traces",
      "publicKey": "<project public key>",
      "secretKey": "<project secret key>"
    },
    "langsmith": {
      "url": "https://api.smith.langchain.com/otel/v1/traces",
      "apiKey": "<project API key>",
      "project": "postbox"
    },
    "otlp": {
      "url": "https://collector.example.org/v1/traces",
      "headers": { "Authorization": "Bearer <collector token>" }
    }
  },
  "metricsToken": "<replace with at least 32 random characters>",
  "monitorLinks": true,
  "backupHours": 36,
  "expires": { "example-account": "2030-07-01T00:00:00Z" },
  "heartbeat": "https://monitor.example.org/api/push/<unique monitor token>",
  "notifications": [{ "type": "webhook", "url": "https://hooks.example.org/postbox" }]
}
```

Only use trusted HTTPS endpoints. The owner can choose an operator-configured trace destination, disable traces, or toggle configured PostHog and alert exports. Saved selections take precedence over startup defaults. Removing a destination from the file and restarting stops delivery to it. The browser never receives URLs, authorization headers or keys from this file.

### AI traces

Postbox sends one OTLP/HTTP protobuf span per assistant attempt. Each span contains timing, success or failure, provider, operation, model identifier and any reported input and output token counts or numeric cost. Use non-sensitive model names. Prompts, results, images, error messages, brand names and user identities are omitted. Cost estimates depend on provider usage data and model pricing at the destination.

Use the full ingestion endpoint for [Langfuse](https://langfuse.com/integrations/native/opentelemetry), [LangSmith](https://docs.langchain.com/langsmith/trace-with-opentelemetry) or a compatible collector. Use the correct region for your account. To verify ingestion run `node cli.mjs trace-test` in the app container, or `docker compose exec app node cli.mjs trace-test`. Look up the printed trace ID in the destination. This sends a synthetic event without running a model.

### Product analytics

PostHog is off by default. Each instance has its own project. As the local owner, open **Settings → PostHog** or use the PostHog button in **Health**.

1. Select your PostHog Cloud region (US or EU). Copy the project token starting with `phc_` from your PostHog project settings. Never paste a personal API key.
2. Select **Save project**. Postbox checks the format locally and keeps tracking off. Saving makes no request to PostHog.
3. Choose **Turn on tracking** when ready. Only future events are sent. Check your PostHog project after creating a draft to verify ingestion.

You can turn off tracking, replace the project or remove the token without restarting. Replacing a project turns tracking off. Removal leaves previously collected events in PostHog. Protect `posthog.json` in the data directory and backups. It contains the token and tracking preference, is written with mode 0600 and should be excluded when cloning an installation.

For self-hosted PostHog or a custom [capture endpoint](https://posthog.com/docs/api/capture), operators can still set `posthog.url` (including `/i/v0/e/`) and `posthog.token` in `observability.json`. This takes precedence and enables capture on restart unless previously disabled for that server-managed destination. The owner can toggle tracking, but only the operator can replace these credentials. Remove any saved Cloud project before switching to server configuration to prevent it from resuming if the override is later removed.

Postbox counts new ideas, drafts, approvals, scheduling, handoffs, Buffer drafts and publishing across all local brands. A random ID per event prevents linking actions into user journeys. Count events instead of unique users. No user profiles, browser tracking or session recording are enabled.

[Set up a project](images/posthog-setup.png) · [Saved with tracking off](images/posthog-saved.png)

### Uptime and metrics

- In Uptime Kuma, add an HTTPS check of `/api/v1/health` every 60 seconds with two retries. Expect HTTP 200 and `{"ok":true}`. The endpoint runs a database query even before first-run setup. Use an independent monitor outside the host to detect a whole-host outage.
- Optionally create a Push monitor with a three-minute grace period. Put its URL in `heartbeat`. The server sends a GET after a successful scheduled database check. Healthchecks.io ping URLs work too. Other incidents do not stop the heartbeat.
- Configure Prometheus with the separate `metricsToken` as a bearer token for `GET /metrics`. The endpoint reports process counters for HTTP requests and 5xx responses, AI requests, failures and tokens, plus current alert count and last check time. With no token the endpoint is absent.
- With `backupHours` enabled, have the backup job update the timestamp on `backup.ok` in the data directory **only after a successful backup**. The marker detects overdue confirmation. Test restores independently.
- With `monitorLinks` enabled the hub checks linked workspaces every five minutes using their existing scoped read access. It shows unavailable links, overdue drafts and uncertain delivery for authorized brands. No remote administrator access, credentials or new pairing is granted.

### Notifications

Configure up to eight destinations in `notifications`. Only fixed alert categories and severity or recovery messages go out. Reminders stay local. Delivery is best effort with a five-second timeout and no redirects or automatic retries. Check Health for failed outbound delivery.

| Type | Fields |
| --- | --- |
| `webhook` | `url`, optional bearer `token`. Receives a JSON object with a `text` field. |
| `slack`, `discord` | Incoming webhook `url` |
| `ntfy` | Topic `url`, optional bearer `token` |
| `gotify` | Full message `url` and application `token` |
| `email` | Resend API `token`, verified `from` and one `to` address |

External services may charge for events or messages. Configure each installation separately. [Sentry error reporting](hosting.md#optional-sentry-error-reporting) is independent.
