# Hosting Postbox

One installation has one owner, one running Postbox process, one PostgreSQL database and one persistent configuration directory. It can serve many brands. Use separate installations when people need independent control over accounts, access or backups.

## Docker Compose

From the checkout, use Docker with Compose v2 or newer. The first build needs registry access. The bundled database has no published port. No credentials or provider subscriptions are needed to start.

```sh
docker compose up --build --wait
docker compose exec app node cli.mjs setup-code
```

Open [the setup page](http://127.0.0.1:3080). A fresh installation waits for the code even when its health check passes. The local command issues a new 15-minute code and invalidates the previous one. Five incorrect attempts require another code. Enter your owner email and password in the same tab. If interrupted after claiming, use offline owner recovery below. The installation stays claimed even if you skip adding a brand or restart the server. You can add one later in **Settings**. If you need to run an older build that requires a local brand, add a brand before downgrading.

The default browser address is local to the Docker host. For a remote machine, use an SSH tunnel or an access-controlled HTTPS proxy. Never expose the database or send keys over plain HTTP on the network. Use a modern Docker release and check the host firewall. Change `POSTBOX_PORT` to select a different host port. Keep the Compose project name stable so the same volumes are reused.

| Volume | Contents |
| --- | --- |
| `database` | PostgreSQL 17 cluster and administrator credential |
| `connection` | Generated password for the limited Postbox database role |
| `config` | Instance ID, brands, user emails, authenticator secrets, passkey public keys, password, recovery and invitation hashes, user key hashes, provider token files, optional assistant profiles, workspace grants and links, and storage marker |

The app runs as UID 1000. It receives the connection volume read-only. Keep all three volumes private. Provider token files, workspace link credentials and [assistant keys](assistant.md) are plaintext with mode 0600, so protect the disk and encrypt backups. An environment setting for a named account takes priority over the saved file, even when the setting is explicitly empty. Remove or revoke superseded credentials separately.

### Upgrades and images

For a source install, back up, check out the desired revision, then run `docker compose up --build --wait`. This can interrupt service briefly. The app refuses a second active writer. It exits on loss of its PostgreSQL session so the container supervisor can restart it. Check outstanding Buffer outcomes after unexpected interruptions.

The [release workflow](../.github/workflows/container.yml) builds AMD64 and ARM64 images for stable `vMAJOR.MINOR.PATCH` tags reachable from main. It publishes version, `latest` and `sha-<full commit>` tags. A manual main-branch build publishes only the commit tag. A package admin must make the first GHCR package public and verify an anonymous pull before distributing the standalone Compose file.

Once a version is published, download that release's `compose.yaml`. Set `POSTBOX_IMAGE` in a private deployment environment to `ghcr.io/508-dev/postbox:<version>` or a verified digest. Run `docker compose pull` and `docker compose up --no-build --wait`. A source checkout is unnecessary in this mode. Keep the prior image reference for rollback.

## Coolify

For frequent changes, use a [Dockerfile application](https://coolify.io/docs/applications/builds/dockerfile) with a separate PostgreSQL resource. Use a dedicated database and database owner for each installation. Do not share a configuration volume, PostgreSQL database or provider tokens between installations.

1. Select the repository, desired branch and root Dockerfile. Enable [auto-deploy](https://coolify.io/docs/applications/sources/github/auto-deploy) for a development environment. Disable untrusted previews with persistent data or production credentials.
2. Set the runtime secret `DATABASE_URL` to the internal PostgreSQL URL. Use a direct connection with a persistent session, since Postbox holds a PostgreSQL advisory lock. Avoid transaction pooling. Use a private network and verified TLS for remote database access.
3. Mount a writable persistent volume at `/data`. For a bind mount, provision the directory with owner UID 1000 and mode 0700. Set the internal port to `3080`, use an HTTPS domain, and check `GET /api/v1/health`.
4. Use a single replica and a unique fixed container name per application to select [stop then start](https://coolify.io/docs/core/build-deployment-model). A rolling replacement would wait for a lock held by the old container.
5. In the app terminal run `node cli.mjs setup-code` once and finish in the browser.

For a production installation, promote the exact tested revision with an [image deployment](https://coolify.io/docs/applications/deployments/docker-image) pinned to its digest or a separately controlled release branch. Keep secrets in runtime settings. Never bake them into a build. Test upgrades and restores on isolated data first.

## Optional Sentry error reporting

Reporting is off by default. Create a Sentry project for each installation and enable data and IP scrubbing. Choose one way to supply its **public HTTPS DSN** to the server.

- Set `POSTBOX_SENTRY_DSN` as a runtime secret. An explicitly empty value disables reporting even when a file exists.
- Set `POSTBOX_SENTRY_DSN_FILE` to a mounted file path inside the container, or put the DSN alone in `sentry.dsn` in the Postbox data directory (normally `/data/sentry.dsn`). Give the app user read access and use mode 0600. When cloning a backup, remove or replace this file before starting the copy.

Set `POSTBOX_SENTRY_ENVIRONMENT` (default `production`) and optionally `POSTBOX_SENTRY_RELEASE` (defaults to `SOURCE_COMMIT` when available). Use short labels without spaces. Restart after changes. For Compose, recreate the app to pick up environment changes and send a synthetic error with

```sh
docker compose up -d app
docker compose exec app node cli.mjs sentry-test
```

In Coolify's app terminal or a native installation, run `node cli.mjs sentry-test` with the same data directory and environment as the server. Find the printed event ID in the intended Sentry project to confirm processing. An invalid DSN disables reporting without interrupting startup.

Postbox sends HTTP 5xx exceptions and unhandled browser errors or promise rejections for signed-in local owners and editors. Browser reports go through the local server. Events contain a fixed description, error category, timestamp, release, environment and available app module names and line numbers. Postbox omits raw messages, URLs, request bodies, credentials, user identifiers, drafts and prompts. There is no session replay or performance tracing. This does not cover startup failures, process crashes or outages. Monitor `/api/v1/health` independently.

Delivery is best effort with no retries or redirects. Each process attempts at most ten events per minute with two in flight and a three-second timeout. Reports can be dropped during an outage or rate limit.

## Move from SQLite

Stop the old server cleanly. Back up the **whole** data directory, including any SQLite side files. Keep the original untouched. With a copy of that directory on local storage, run from a checkout with `npm ci --ignore-scripts` and Node 22.23+ or 24.

1. Point `POSTBOX_DATA` to the copy. Set `DATABASE_URL` privately to a new, empty PostgreSQL database.
2. Run `node cli.mjs migrate-postgres` before starting the app. This reads either `growth.sqlite` or `postbox.sqlite`. Two candidate databases, a mismatched instance, an existing migration marker or a populated target stop the import.
3. Start with the same data directory and database. Keep `config.json`, `postgres.enabled` and any provider files together. In Docker mount the migrated directory at `/data` and make it private to UID 1000. Verify the brand counts, schedules and history. Resolve uncertain Buffer drafts with the provider before any retry.

The importer leaves the SQLite source in place. After migration Postbox refuses to fall back to SQLite. A pre-migration backup can only be used for rollback after accounting for later changes. Do not remove the marker to bypass a database mismatch.

## Back up and restore

For Compose, stop writes and use a private directory outside the checkout. Replace the example backup path with an unused location. Run the following from the project directory.

```sh
umask 077
backup=$(mktemp -d "$HOME/postbox-backup.XXXXXXXX")
echo "$backup"
docker compose stop app
docker compose exec -T db pg_dump -U postbox -Fc postbox > "$backup/postbox.dump"
docker compose run --rm --no-deps -T app tar -cf - -C /data . > "$backup/config.tar"
docker compose start app
```

Check both commands succeeded and secure the backup. The logical dump and configuration are a pair. Use the equivalent database dump and volume snapshot for a managed PostgreSQL installation. For a full cold volume backup, stop both services and snapshot all three volumes together.

Restore into a **fresh** isolated project with a new database. Keep the same PostgreSQL major version for the initial restore. In a checkout with the backup path set, use

```sh
docker compose -p restored build app
docker compose -p restored up --wait db
docker compose -p restored exec -T db pg_restore -U postbox --exit-on-error --no-owner -d postbox < "$backup/postbox.dump"
docker compose -p restored run --rm --no-deps -T app tar -xf - -C /data < "$backup/config.tar"
POSTBOX_PORT=3081 docker compose -p restored up --no-build --wait
```

Confirm the original owner can sign in, check drafts, schedules and unresolved handoffs, and keep the test installation isolated from live provider actions. Never operate two live copies of one installation.

## Users and recovery

Use HTTPS with the original Host header or run on loopback. After the initial claim the browser exchanges a one-use owner key for an email login. For CLI setup or a legacy owner without a password, choose **Set up owner login**. Already have an email login? It stays valid. Owner keys cannot access the API after setup. Use 15–256 characters. Postbox stores salted scrypt password hashes.

### Two-factor sign-in and recovery

Open **Settings → Account security** (editors use **Account → Account security**). Add a passkey on your HTTPS hostname or localhost, or scan the authenticator QR code and enter the six digits. Save the eight single-use recovery codes separately. Each account supports one passkey and one authenticator. Sign in with a verified passkey directly or with your password plus an authenticator or recovery code. If your only method is a passkey, use it for routine sign-in.

Use your password plus a recovery code to sign in after losing a device. Replace the missing method and regenerate codes. After enrolling, the owner can require two-factor sign-in. Members must then enroll before opening the planner. This blocks CLI editor tokens and [Authentik sign-in](sso.md). For SSO deployments, configure two-factor authentication in Authentik. Scoped agents, readers and existing workspace grants remain separate. Remove the requirement before removing the last method, or enroll another method first.

### Optional SMTP

Set `POSTBOX_SMTP_HOST`, `POSTBOX_SMTP_FROM` and optionally `POSTBOX_SMTP_PORT` (587 by default, implicit TLS on 465, otherwise STARTTLS required). Supply both `POSTBOX_SMTP_USER` and `POSTBOX_SMTP_PASSWORD` for authenticated SMTP. Use private server settings and recreate the app. Leave the host unset to disable email recovery and sending invitations through Postbox. Owners can still copy a link or open a draft in their email app.

Choose **Verify email** in Account security and enter the emailed code. **Forgot password?** sends a 15-minute code only for verified addresses. Resetting a password keeps two-factor requirements intact. A changed email needs verification again. Pending codes expire on restart.

### Session duration and trusted devices

On a private device, select [Keep me signed in](images/passkey-first.png) before signing in with a passkey or password. Postbox remembers the browser for up to 30 days across tabs, browser restarts and deployments. The deadline is fixed at sign-in. Without that choice, the login lasts up to 12 hours in the current tab and ends on a service restart. Cloudflare Access and other upstream identity checks keep their own deadlines. Postbox never treats proxy headers as proof of sign-in.

Set `POSTBOX_REMEMBER_DAYS` to a whole number from 1 to 30 on the app, then redeploy. Zero disables remembered sessions. Invalid settings also disable them. Reducing the limit shortens existing sessions from their original start time. The browser needs cookies and local storage. It stores a random selector separately from the HttpOnly cookie. Only a combined digest and times are saved on the server in the private login record. When restoring old backups, remove `login.devices` from each restored user before starting the service to prevent old sessions from becoming valid again.

Sign out on shared devices. Each browser profile has one session cookie per host. **Account security → Sign out other devices** requires your password and leaves this tab signed in for up to 12 hours. Password changes and factor changes revoke previous sessions. On a browser where you’ve used a passkey, choose [Use email and password](images/passkey-email.png) and then [use a code](images/passkey-fallback.png) if the passkey isn’t available.

Use **Settings → Team** to assign [roles and brands](teams.md) to team members or revoke access. [Authentik](sso.md) assignments require no invitation code. Use **Change team** to update an existing member’s access without replacing their account.

For a password login, choose **Invite editor**. A one-use invitation expires in 24 hours. Share the link privately with the intended recipient. **Open email draft** prepares a message in your mail app for you to send. With SMTP configured, **Email the invitation link** sends it through Postbox. If delivery cannot be confirmed, copy the same link from the result screen. Recipients need the invited email and the link. The browser removes the link fragment on open. Reopen the original link after a reload or if an external access gateway drops the fragment during login. An invitation cannot grant access through a separate gateway. To replace an old code or lost link, reset an editor password or replace individual brand grants, revoke and re-invite the editor. Existing content remains. Earlier CLI tokens are managed separately.

Stop the app before editing `config.json` or issuing offline CLI commands. For Compose use `docker compose stop app` and `docker compose run --rm --no-deps app node cli.mjs add colleague editor tide` for a brand whose ID is `tide`. Use `reader` for federation and `agent` for intake. A comma-separated list scopes access to multiple IDs. Retrieve the resulting `/data/colleague.key` privately, remove it after secure transfer, then `docker compose start app`.

If the owner loses all sign-in methods, use the same stopped-app procedure with `node cli.mjs reset-owner`. It clears the owner email login and factors, keeps the workspace policy, invalidates the old key and writes a private `<owner>-recovery.key` file without overwriting an existing one. Use it once in **Set up owner login**. Keep key files out of source control and logs. Avoid downgrading to a build that ignores two-factor policy or accepts old owner keys.

## Connect instances

### Work with another team’s posts

For example, the owner of Harbour Studio can let Alex at River House schedule posts for Tide Atlas. Both installations need a claimed owner and a version of Postbox that supports invitation inspection. The receiving server must be able to reach the granting server directly over public HTTPS.

1. At Harbour Studio, open **Settings → Connected Postbox instances**. In [Invite a workspace](images/workspaces-invite.png), enter an audit label such as **Alex via River House** and choose the brands to share. Select only the permissions you want to grant.
2. Choose **Create invitation**. Share the single-use code privately with the receiving owner. It expires in 15 minutes. Anyone with the code can redeem it during that time.
3. At River House, open the same settings. Under **Connect a workspace**, name the workspace **Harbour Studio**, verify the granting server address and enter its code. An example address is `https://studio.example`. Select a local agent only if the granting owner has allowed it. Choose **Connect workspace**.
4. Choose **Harbour Studio** in the planner to work directly on its posts. Check the workspace and host shown in the drawer. The original server keeps the data, checks permissions on each request and records [draft activity](images/workspaces-scheduled.png) under the audit label.
5. Choose **All workspaces** for the [combined planner](images/workspaces.png) or [mobile view](images/workspaces-mobile.png). Opening an item switches to its workspace and loads it again. Use **Refresh** for current remote reminders. Unavailable workspaces are listed separately. Return to **Local workspace** to manage connections.

| Permission | Access on the selected brands |
| --- | --- |
| Read, always included | Brand destinations, ideas, draft text, schedules, reminders and recent activity |
| Draft | Create ideas and drafts, edit drafts in progress or review, and submit them |
| Review | Approve, request changes and schedule |
| Deliver | Confirm manual handoff, create Buffer drafts and reconcile Buffer outcomes |
| Publish publicly | Confirm a live post and reconcile public outcomes. The source must also enable direct publishing |
| Agent access | Let one explicitly assigned receiving agent read the shared brands and create ideas and new drafts. Its activity adds ` (agent)` to the label |

Choose a different audit label for each recipient. The receiving owner acts under that label. A connection grants no access to another workspace through this one. Archiving, provider and brand administration, assistant use, and grant management stay local. Scheduling never sends a post on its own.

If the source moved to a new hostname, unlink its old address before connecting again. A duplicate connection leaves the invitation usable until it expires. If a connection or unlink succeeds but the planner fails to refresh, choose [Retry loading](images/workspaces-retry.png) to reload without repeating the change. In [All workspaces](images/workspaces-fallback.png), opening a cached local item [reloads it locally](images/workspaces-recovered.png). A [workspace storage warning](images/workspaces-storage.png) means local work can continue while the operator checks the file, its permissions and the instance ID. Preserve the original file and check backups before making repairs.

**To stop access**, choose **Revoke** on the granting server. This invalidates a pending code or blocks future requests for that grant, including agent access. It cannot cancel an already accepted provider request. **Unlink** on the receiving server removes its saved connection only. Revoke and pair again to change scope. If pairing was interrupted, inspect outgoing grants and revoke any unused grant before issuing another invitation.

The receiving server supports up to eight distinct connections. Use a public HTTPS DNS name with no path, credentials, query or fragment. All resolved addresses must be public. Redirects, local hosts and private networks are refused. A proxy requiring interactive sign-in ahead of the API will block pairing. No environment changes or restarts are needed to pair.

### Cloudflare Access in front of the granting server

Create a [dedicated service token](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/) per receiving instance. Attach a **Service Auth** policy matching only that token to the granting Postbox application. Keep existing human login policies. No public API bypass is needed.

On the receiving server, put `workspace-access.json` beside `config.json` in the private data directory. Use a secret manager or a private editor, make the file readable only by the app user (mode `0600` on Linux), and protect it in backups. Each key must match a canonical HTTPS origin exactly, including a nonstandard port, with no trailing slash. Replace these example values privately.

```json
{
  "https://studio.example": {
    "clientId": "example-client.access",
    "clientSecret": "example-secret"
  }
}
```

Postbox reads the file for each outgoing workspace request. A missing file leaves direct HTTPS connections unchanged. An invalid file prevents outgoing workspace requests. Cloudflare receives its two service headers during invitation inspection, redemption and delegated requests. Postbox still requires its own invitation and scoped grant. Never enter service credentials in the invitation form. Use the normal pairing steps above after installing the file.

Rotate the token before its expiry and replace the file atomically. To disconnect, revoke the Postbox grant, unlink the workspace, remove the credential entry and revoke the dedicated service token in Cloudflare.

### Write for a connected workspace

With **Draft** permission, the receiving owner can open a shared idea in the [full composer](images/remote-compose.png). Both servers need batch support. Older sources keep the single-draft flow. Check the destination next to **Save** on [desktop or mobile](images/remote-compose-mobile.png). The receiving server uses its own writing profile only when you request generation. This can send the main post, shared brand name, angle, adjustments and channel rules to that profile’s provider. Choose **Manual copies** to work without inference. Only selected drafts save on the granting server. Each save stays within one workspace.

Protect `workspaces.json` in the private configuration volume. The granting side stores hashes of codes and access keys. The receiving side stores scoped credentials in this file with mode 0600. Review grants after restoring a backup because older configuration can restore previously revoked grants. Keep owner keys and provider secrets on their own installations.

### Counts only

The owner can also open **Settings → Connected Postbox instances** for a [read-only summary](images/federation.png). Each peer needs its own brand-scoped reader key. An unavailable peer does not hide healthy ones. No remote draft copy, provider keys or editing permissions are requested.

On the receiving server, set `POSTBOX_PEERS_FILE` to the path of a private JSON file readable by the app, for example `/data/peers.json`. Supply a list of up to 32 objects. Each object has a display `name`, an HTTPS `origin` without a path, and the scoped reader `token` from that installation. Use only trusted origins. HTTP is accepted solely for loopback testing. Redirects are refused.

```json
[
  {"name":"Harbour studio","origin":"https://studio.example","token":"<brand-scoped reader token>"}
]
```

Restart after setting the path. Subsequent file changes are picked up by **Refresh summaries**. The view reports due, review, gap and reconciliation counts separately per instance. Revoking the reader at the source stops future access.
