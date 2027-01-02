# Postbox API v1

For local MCP clients and device keys, see [AI writing tools and permissions](writing-tools.md).

Use a cookie session for human accounts. For scoped automation send `Authorization: Bearer <access-key>` over HTTPS or loopback. Send JSON objects with `Content-Type: application/json` (64 KiB by default, up to 1 MiB for writing tools and larger limits for assistant generation). Times use ISO UTC with seconds and optional three millisecond digits, ending in `Z`. Entity IDs are opaque strings. Postbox can generate brand IDs. Use the returned ID for subsequent requests.

## First run and administration

- `GET /api/v1/health` checks database availability and returns `{ok:true}` even before ownership is claimed. `GET /api/v1/setup/status` returns `{required:boolean}`. Both endpoints are public.
- When required, `POST /api/v1/setup` takes `{code}` to claim the installation without creating a brand. Existing clients may still include all three first-brand fields `id`, `name` and `timezone` together. It returns the owner setup `token` once. Exchange it immediately at `POST /auth/account`. The token has no other privileges. The browser sign-in and invitation endpoints below are available after setup.
- The owner or an administrator can call `POST /api/v1/brands`. It takes `{name,timezone}` and returns `{brand}`. Both `overview` and a custom `id` are optional on creation. Postbox generates an available ID when omitted. Send the original `id` and `edit:true` to update a brand. The ID stays fixed even if the name changes.
- The owner or an administrator can call `POST /api/v1/accounts/{id}/token`. It takes `{token}` and returns `{ok:true}`. Send a string to replace a token or `null` to clear it. Environment-managed accounts reject changes. Their state includes `settingsEnabled` and the per-account `tokenSource` (`env`, `file` or `null`).
- Owner-only `GET /api/v1/federation` returns `{peers}`. Each entry has a configured `name` and either a remote instance summary or an `error`. The server reads destinations from its own settings. No remote actions or credentials are exposed.

## Browser sessions and team access

Paths below are relative to `/api/v1`. Keep bearer tokens for scripts and agents. Browser sign-in uses an HttpOnly, SameSite=Strict cookie (Secure outside loopback) plus the returned `sessionId` in the `X-Postbox-Session` header. An explicit Authorization header takes precedence. Default sessions last up to 12 hours in memory. On login or passkey login only, send `remember: true` for a persistent session up to the `rememberDays` value from setup status. A zero limit or pending mandatory enrollment disables persistence. The response includes `remembered` and `passkey` flags. Keep the session selector across browser restarts only when `remembered` is true.

- `POST /auth/login` takes `{email,password,factor?}`. A protected account gets `{factorRequired:true}` after the password check. If a passkey is configured this response also includes `passkey: true` and a `totp` availability flag. Resubmit with the authenticator or recovery code as `factor`. An invited editor uses `POST /auth/join` with `{email,password,code}`. Successful login returns `{sessionId,enroll}`. When `enroll` is true, complete security setup before opening the workspace. Send `{}` to `POST /auth/logout` to end a session. Public authentication requests accept up to 16 KiB.
- `POST /auth/passkey-options` takes `{}` and returns `{id,options}`. Submit a verified resident credential as `{id,credential}` to `POST /auth/passkey-login`. Use the original Host and Origin.
- For SMTP recovery, `POST /auth/forgot` accepts `{email}` with a generic reply. Send `{email,code,password}` to `POST /auth/reset`, then sign in normally. Factors remain enrolled.
- Session-only `GET /auth/security` returns enrollment and policy flags. POST an `action` and `currentPassword` to start `totp`, `passkey`, `verify-email` (submit again with `code`), rotate recovery `codes`, `sign-out-others`, `remove-totp`, `remove-passkey` or change owner `policy` with boolean `required`. Complete enrollment with `confirm-totp` and `{id,code}` or `confirm-passkey` and `{id,credential}` in the same session. Adopt any returned session ID and save one-time recovery codes privately. Never log these responses.
- `GET /auth/account` returns the current email if configured and an owner flag. POST takes `{email,password,currentPassword}`. A bearer owner key is accepted only for the initial POST before a password exists. After that use a session and the current password. Editors keep their assigned email. Session changes return a replacement session ID.
- The owner and administrators can use `GET /team` to list `{teams,members}`. Each team has `id`, `name`, `role` and `brandIds`. Each member has an audit `name`, `email`, `brandIds` and, when applicable, `teamId`, `sso` or an invitation expiry `expiresAt`.
- Send `POST /team` with `{action:"saveTeam",name,role,brandIds}` to create a team. Include `id` to edit it. Returns `{team,teams,members}`. Roles are `writer`, `reviewer`, `publisher` and `administrator`. Use `{action:"assign",name,teamId}` to move a member by audit name and `{action:"deleteTeam",id}` to remove an empty team. Only the owner may manage administrator teams and their members. See [teams and brand access](teams.md).
- For [Authentik](sso.md), send `POST /team` with `{action:"invite",email,teamId,sso:true}` and optionally the exact provider `subject`. A successful assignment returns `{sso:true}` without an invitation code. Setup status includes `oidc:true` when available.
- For an invitation link, `POST /team` with `{action:"invite",email,teamId}` or individual `brandIds` in place of `teamId` returns a one-use code and expiry in Unix milliseconds. Build a private link with `/#invite=<code>` on the Postbox origin. Keep the code out of query parameters. With SMTP configured, add `sendEmail:true` from the same HTTPS origin (HTTP loopback is allowed for development). The server uses a matching Origin and Host to build the link and includes `emailed` in the response. When false, share the same link manually. The invitation is already saved. POST `{action:"revoke",name}` uses the member’s audit name. The account and team endpoints accept up to 8 KiB.

## Delegated workspaces

[Pair in Settings](hosting.md#connect-instances) or use the following owner operations. Paths below are relative to `/api/v1`. Bearer keys for linked workspaces stay server-side.

| Method and path | Input and result |
| --- | --- |
| GET `/workspaces` | Owner receives `{grants,links,agents}`. A local agent gets only `{links}` for its explicit assignments. The local owner’s `/state` also includes the links in `workspaces` |
| POST `/workspaces/invite` | Send `{name,brandIds,permissions}` to the granting server. Returns `{code,expiresAt}` once. Choose an audit label and an explicit list of brands. Permissions are any subset of `draft`, `review`, `deliver`, `publish`, `agent`. An empty list shares read access |
| POST `/workspaces/connect` | Send `{name,origin,code,agentName?}` to the receiving server. Returns `{link}` with its local ID, name, origin, instance ID, brand IDs, permissions and optional agent assignment |
| POST `/workspaces/revoke` | Send `{id}` with a granting server’s pending or active grant ID. Returns `{ok:true}` |
| POST `/workspaces/unlink` | Send `{id}` with a receiving server’s link ID. Returns `{ok:true}` |

The receiving server sends `{code,instanceId,requireAgent?}` to `POST /workspaces/inspect` on the granting server. This checks the invitation and returns only the source `{instanceId}`. The receiver checks for duplicate connections by that exact ID, including connections in progress under another hostname. It then sends the same fields plus `expectedInstanceId` to `POST /workspaces/redeem`. The source checks the invitation again before activating it. Both operations use the invitation as proof and reject Authorization headers. They share the limit of 20 invalid attempts per rolling minute. Valid invitations remain usable. Keep codes and redemption replies out of logs. Local owner keys are never sent across installations.

If workspace storage cannot be read or validated, the local owner’s `/state` still returns the local planner. It omits `workspaces` and includes `workspaceError` with code `workspace_storage_unavailable` and a message. Workspace operations and delegated authentication require valid storage.

For remote work, prefix the usual editorial path with `/workspaces/{linkId}`. For example, an assigned agent can use its existing local key to list links, request `GET /api/v1/workspaces/{linkId}/state`, then create an idea and draft with `POST /api/v1/workspaces/{linkId}/ideas` and `POST /api/v1/workspaces/{linkId}/drafts`. The agent uses a separate credential at the source. Its human owner’s review and delivery permissions do not apply. Replacing the agent’s local key breaks the assignment.

When the source advertises `user.canBatch: true` in a delegate snapshot, a receiving owner with **Draft** permission can use `POST /workspaces/{linkId}/draft-batch` with the [same batch payload](#save-a-batch-of-drafts) as a local save. Assigned agents cannot batch. Inference runs through the receiving owner’s local API. No writing credentials travel to the source.

A receiving owner may use `POST /workspaces/{linkId}/drafts/{draftId}/{action}` with the current version and the same payload as a local action. Use the source’s `allowedActions`. Direct publishing still needs explicit confirmation. Keep IDs grouped by workspace. A link never forwards administrative operations, assistant calls or requests to another link. A failed connection or invalid snapshot returns 502. If a write was unconfirmed, check the source before trying again. Responses are limited to 8 MiB.

## Optional writing and image assistant

Only the owner manages profiles or generates images. A signed-in editor with an [operator grant](assistant.md#share-text-profiles-with-an-editor) can use `inference/generate` for text and receives only `id`, `name`, `provider` and `textModel` for granted profiles in state. Owner state includes `inference` with the configured `gateways` and a list of `profiles` without API keys. See [provider setup and data sharing](assistant.md).

| POST path under `/api/v1` | JSON body | Result |
| --- | --- | --- |
| `inference/save` | `{name,provider,textModel,imageModel,apiKey?,baseUrl?,explicitBase64?,id?}` | Updated `{profiles,gateways}` |
| `inference/remove` | `{id}` | Updated `{profiles,gateways}` |
| `inference/generate` | `{id,kind:"text",prompt,text?}` | Suggested `{text}` |
| `inference/generate` | `{id,kind:"image",prompt,image?}` | Preview `{image}` |

Use `openai`, `openrouter`, `anthropic`, `litellm`, `bifrost` or `compatible`. The last three require an exact configured `baseUrl`. The first three require a key. Omit `id` to create a profile. When editing, supply the profile ID and both desired model fields. A blank model disables that capability. Omit the key to retain it. For custom gateways, an empty key clears the saved credential. Set `explicitBase64:true` when saving a gateway that needs an explicit inline image response format. This defaults to false on each save. Changing provider or endpoint requires a new profile.

Generation accepts 8 MiB plus 64 KiB of JSON, with prompts up to 4,000 characters, optional draft text up to 8,000 and one optional base64 PNG, JPEG or WebP data URL up to 6 MiB decoded. Supply the current text or image to edit it. A successful call never changes a draft. A busy assistant returns 409. Provider errors return 502. Check for possible charges before repeating a request.

## Accept a fare event

An intake worker can read its own scoped key from the environment. Keep credentials out of URLs and logs. This example uses the local demo's brand ID.

```js
const base = "http://127.0.0.1:3080/api/v1";
const headers = {
  Authorization: "Bearer " + process.env.POSTBOX_KEY,
  "Content-Type": "application/json",
};
const response = await fetch(base + "/ideas", {
  method: "POST", headers,
  body: JSON.stringify({
    brandId: "tide",
    title: "South Sound fare watch",
    body: "Check the Tuesday sailing and confirm availability.",
    source: "fare-feed",
    externalId: "south-sound-2030-06-10-v1",
    expiresAt: "2030-06-10T16:00:00Z",
  }),
});
if (!response.ok) throw new Error("Intake failed with HTTP " + response.status);
const { idea, duplicate } = await response.json();
```

For a manual idea spanning brands, send `POST /api/v1/ideas` with `{"title":"Island weekend","body":"Studios open on Saturday","variants":[{"brandId":"tide","angle":"Plan a ferry trip"},{"brandId":"fern","angle":"Meet the printmakers"}]}`. Each brand must be distinct and accessible in this workspace. Each optional angle is limited to 1,000 characters. All versions save together or none do. The response includes `ideas` in request order and `idea` for the first version. Use the version's own `id` to draft. Group related versions by `groupId` within a workspace. Unrelated ideas have no group ID. The shared title and body are visible to each selected brand. The state response exposes only authorized versions and their angles.

For a single brand, `POST /api/v1/ideas` requires a title (160 characters maximum) and brand ID. The brief (`body`, 8,000 characters) and expiry are optional. Omit both source and externalId for manual ideas. Supply both for events. A unique brand, source and external ID creates an immutable idea (201). Replaying that key returns the original idea with `duplicate: true` (200) even after expiry. Use a fresh external ID for a materially different offer. Expired events cannot advance to handoff. Archive stale drafts or resolve an uncertain outcome if needed.

`POST /api/v1/drafts` accepts `{"ideaId":"…","channel":"threads","text":"…"}` and returns `{draft}` (201). Use a destination ID from the idea brand's `channels` in state. Built-ins retain `instagram`, `threads`, `facebook_page`, `linkedin`, `facebook_group`, `reddit`, and `email`. Multiple independent variants are allowed. Only external idea intake deduplicates by key. Check state before repeating draft creation after a lost response.

## Public page links on regular ideas

- Local owners can read `publicSites` in state and replace it with
  `POST /api/v1/public-sites` and `{"sites":["https://blog.example.org"]}`.
  Up to 32 exact HTTPS DNS origins on port 443 are supported. Omitting a site
  with waiting drafts returns 409.
- As owner, use `POST /api/v1/ideas/{id}/page` with
  `{"articleUrl":"https://blog.example.org/summer","previousUrl":null,"ideaRevision":null}`.
  Send the current URL and revision from state, using null for missing values.
  Set `articleUrl` to null to remove the link. Changes apply to all brand versions,
  rotate the idea revision and invalidate pending approvals and schedules.
  Stale edits and unresolved deliveries return 409. Reload state after changes.
- A local user with publishing permission for the brand can send
  `POST /api/v1/ideas/{id}/check-page` with `{}`. Both idea routes return
  `{id,articleUrl,articleState}`. The [public check](providers.md#queue-when-a-public-page-goes-live)
  maps 404 to `draft`, 200 HTML to `live` and other results to `unavailable`.
  Only the first two allow a new queue approval using the linked idea fields below.

## EmDash article intake

After login, `/?emdash={id}` uses `POST /api/v1/emdash` with `{id}` and opens the
returned idea. Local owners and editors for the [configured brand](providers.md#emdash-articles)
can use this route. The browser supplies only the EmDash post ID. The server
reads `GET /api/postbox/{id}` on the configured origin using the dedicated bearer
token. The blog returns `{id,title,summary,url,live,authorEmail?}` for a shared article or 404.
Writers require a verified matching `authorEmail` from the blog. This field stays server-side.
The URL must be a post on that origin. Live articles also require a public HEAD
response of 200. Requests reject redirects.

The first request creates an editable idea keyed by brand, `emdash:{origin}` and
article ID. The response is `{id,articleUrl,articleState}` with the Postbox idea ID.
Later requests update the article link and status (`draft`, `live`, or
`unavailable`) and preserve the social copy. A changed or withdrawn link returns
pending approvals and schedules to draft for review.

For linked ideas include the reviewed `articleUrl` alongside the [public queue
fields](#public-buffer-queue). While unpublished, use `POST /drafts/{id}/queue_live`
to authorize a saved revision. A `waiting_live` draft can be edited, archived or
returned to draft with `POST /drafts/{id}/cancel_release` and `{version}`. Once
live, the worker uses the regular Buffer reservation and reconciliation flow.
Use `queue_buffer` for immediate confirmation of a live article.

### EmDash publication notification

The optional sender calls `POST /api/v1/emdash/published` with `Authorization: Bearer <POSTBOX_EMDASH_WEBHOOK_TOKEN>` and `Content-Type: application/json`.

```json
{"id":"ferry"}
```

Send exactly one field. The EmDash entry ID must contain 1–128 ASCII letters, digits, underscores or hyphens. The JSON body limit is 1 KiB. A missing integration or disabled secret returns 404. Invalid credentials return 401. The webhook secret cannot act as a user session.

A valid request receives HTTP 202 with `{"accepted":true}` even when no matching approval exists. This acknowledges a wakeup only. The worker checks waiting drafts for the configured brand, blog origin and entry ID. No notification can import a brief, change the destination URL, approve a draft or override a publication check. The normal brief and public page checks still run.

Concurrent notifications coalesce in memory, with up to 128 distinct pending IDs. A full backlog returns 429. After a restart, a missed event or a transient failure, the 60-second scan finds remaining approvals. An already reserved or unconfirmed Buffer attempt stays outside this scan. See [rollout and recovery](providers.md#immediate-emdash-notifications).

## Edit an idea

The local owner can send `POST /api/v1/ideas/{id}/edit` for a manual, unexpired idea. Send `{"ideaRevision":null,"title":"Island weekend","body":"Studios open at noon","mainPost":"Join us on Sunday.","versions":[{"id":"…","angle":"Day trip","brandPost":"Catch the morning ferry."}]}`. Include every enabled version in the idea group once. You may omit disabled versions to preserve their brand-specific fields. Use the current `ideaRevision` from state, initially null. A stale revision returns 409. The response contains `ideas` with a new shared revision. Title, body and mainPost apply to every version. Each angle (1,000 characters) and brandPost (8,000 characters) belongs to its own brand. Use empty strings to clear optional text. No channel drafts change.

Use `POST /api/v1/ideas/{id}/brands` as the local owner to add one brand to a current manual idea. Supply `{"ideaRevision":null,"brandId":"fern"}` to create a brand version with the original's shared fields and link. To link a standalone idea, also supply `"existing":{"id":"…","ideaRevision":null}`. Read both idea revisions first and send explicit `null` for an unedited idea. Linking requires matching title, brief, main post, expiry and page URL. Every brand in the group must be accessible, and each brand appears only once. A stale revision, an existing brand, a grouped candidate or conflicting shared fields returns 409. The response contains `addedId` and all `ideas` with a shared new revision and the original group ID if it already existed. Channel drafts, idea IDs, brand copy and links remain intact.

Use `POST /api/v1/ideas/{versionId}/brand-state` as the local owner with `{"ideaRevision":"…","enabled":false}` to disable a specific brand version. Send `true` to re-enable it. The version ID is the idea ID for that brand. The response returns all group versions with a shared revision and a `brandDisabled` boolean. State also includes the flag on drafts. Draft creation and publishing actions for that version return 409 while disabled. A local schedule, a Buffer post whose delivery is outstanding, an unresolved delivery or an approved release watch blocks disabling with `schedule_conflict`. Existing schedules, drafts and history remain intact.

## Save a batch of drafts

Local owners, team members and human delegates with **Draft** permission can save reviewed copies in one transaction with `POST /api/v1/draft-batch` and `{"ideaId":"…","drafts":[{"channel":"…","text":"…"}]}`. Supply 1–32 entries, up to 8,000 characters per draft and 1 MiB total. Each entry defaults to the top-level idea. Set an entry’s optional `ideaId` to another accessible version with the same nonempty `groupId` to include that brand. Each destination must be active for its version and appear only once per version. The same network can appear across brands. Returns `{drafts}` (201). An invalid entry rolls back the batch. The local owner may include the [idea edit](#edit-an-idea) as `ideaEdit` in the batch to commit both atomically. In that case the response also includes `ideas`. No drafts are approved or scheduled. Check state before repeating an unconfirmed save.

## Manage destinations

For active, managed Buffer destinations that cannot send, owner and administrator snapshots include `bufferAccountId` and `bufferIssue`. The reason is `key` when no credential is configured, `locked` or `disconnected` when reported by the last successful discovery, and `unavailable` when no usable match or specific reason is known. Discovery excludes unusable channels from `targets` and clears resolved issues.

State includes the `networks` catalog and per-brand `channels`. Use each channel's `network`, `limit`, `unit` and optional `maxBytes` for previews, `archived` to filter new draft choices and `canBuffer` or `canPublish` for delivery capability. The owner and administrators also receive `accounts`, including `env` (server variable name), `ready` (token configured), `count` (active mappings) and previously discovered `targets`. No token values are returned. These roles can call the following POST endpoints.

| Path under `/api/v1` | JSON body | Result |
| --- | --- | --- |
| `accounts` | `{"id":"harbour","name":"Harbour desk","provider":"buffer","plan":"free","remoteId":"<organization-id>"}` | `{account}` |
| `accounts` | `{"id":"print","name":"Print studio","provider":"metricool","remoteId":"123"}` | `{account}` |
| `accounts` | `{"id":"coast","name":"Coast","provider":"bluesky","remoteId":"coast.example"}` | `{account}` |
| `accounts/buffer-organizations` | `{token}` | `{organizations}` with IDs and names. Does not save the key. |
| `accounts/connect-buffer` | `{token,remoteId,name,plan}` | `{id}` of the saved account with discovered channels. Add a destination separately. |
| `accounts/{id}/discover` | `{}` | `{targets}` with IDs, names and networks |
| `channels` | `{"brandId":"tide","name":"Ferry updates","network":"threads","accountId":"harbour","targetId":"<discovered-id>"}` | `{channel}` |
| `channels` | `{"brandId":"tide","name":"Field notes","network":"custom","limit":600}` | `{channel}` |
| `channels/{id}/archive` or `accounts/{id}/archive` | `{}` | `{"ok":true}` |

Profile IDs start with a lowercase letter and contain up to 32 lowercase letters, digits or hyphens. They cannot be reused. Buffer requires a declared plan (`free` or `paid`) and a discovered compatible channel. Metricool takes a numeric user ID as a string and an optional discovered brand target. For [direct providers](direct.md), use the same slug for provider and network. Supply the exact verified `targetId` returned by discovery. Each active direct target maps to a single destination per provider. Changing a credential cannot redirect an existing draft to another profile.

For a direct Instagram draft, pass `imageUrl` on creation or edit. Use an absolute public HTTPS JPEG URL (no URL fragment, up to 2,048 characters). Approval requires it. Omit it on edit to keep the current image or set it to `null` to clear it. The URL is visible to everyone with read access to the draft.

- `POST /accounts/{id}/expiry` accepts `{expiresOn}` as a UTC calendar date or null for removing a Buffer reminder. The same optional field is accepted when connecting Buffer or replacing its key. Account data includes the date when set and Buffer target `brandId` when assigned.
- The owner and administrators receive `mentionHandles` in state. Use `POST /mentions` with `{"entry":{"name":"Island Arts","bluesky":"island.example","threads":"island_arts","twitter":"islandarts"}}`. Supply at least one handle. Include the full existing object as `previous` when replacing an entry or removing it with `entry:null`. A stale edit returns 409. Handle suggestions are computed in the browser and require explicit saving. The `twitter` network accepts only manual destinations.
- The owner and administrators can use `POST /facebook-pages` and `POST /linkedin-pages`. Both accept `{brandId,channel,mode}` for the corresponding connected Buffer destination. LinkedIn supports only company Pages with a verified organization ID and company URL in the source annotation. `scan` reads one page of up to 20 saved drafts’ tag metadata, `configure` sets boolean `automatic`, `list` returns saved names and IDs (and starts a refresh if enabled and due), and `forget` clears that channel’s scans and preference. Pages are deduplicated by ID across the local instance’s active Buffer destinations on the same network. Scan times and refresh settings remain specific to the requested channel. For an active managed destination that has lost its connection, both `list` and `saved` remain available. The `saved` mode always returns only `{pages}` and never starts a scan, even on a connected channel. Offline `list` returns `{offline:true,pages}` from the saved network list without a refresh. See [Page mentions](providers.md#reuse-facebook-page-mentions).
- On those channels, the owner and administrators can save optional `mentions: [{id,name,start}]` on a new draft, a batch entry or a versioned draft edit. The server validates the selection against the network’s shared Page library. The owner, administrators and publishers receive retained selections in draft responses. Editing without selections clears them. Sending to Buffer still requires an explicit handoff. The server never applies the stored choices on its own.
- On that destination, the owner and administrators can include `mentions: [{id,name,start}]` with `version` in `POST /drafts/{id}/buffer`. Publishers may reuse the exact selections saved on the draft. Send up to ten saved Page matches in order. Each zero-based UTF-16 offset starts at the exact name or its leading `@`. Only the outbound draft is normalized. Stale, overlapping or unknown matches fail before reservation.
- The owner, administrators and publishers can check `POST /drafts/{id}/buffer-status`. It takes `{}` and returns `{status}` for a saved Buffer draft or queued post with a known ID and active destination. The server uses only its stored channel, account and post identifiers.

### Public Buffer queue

The owner, administrators and publishers receive `bufferQueueEnabled` in state. When enabled, the idea review sends one `POST /drafts/{id}/queue_buffer` per selected saved revision. Include `version`, `ideaId`, `channel`, `confirm: true` and the exact saved `mentions` array (use `[]` for none). This separate action approves the saved text and requests public scheduling. It accepts drafts, posts in review and approved posts on active managed Buffer channels. Scheduled, expiring, duplicate and previously delivered posts are excluded.

The reservation is `queueing`. Check each returned draft. A confirmed schedule records `buffer_queued`, `bufferId` and `scheduledAt`. Approval-only results become `buffer_draft`, rejection leaves the post approved and an ambiguous or interrupted request becomes `queue_uncertain`. These roles can resolve this state after checking Buffer. A found result records `buffer_queued` without inventing a time. An absent result restores approval. Never replay a request automatically.

The UI filters out archived destinations and implicit manual presets. Existing integrations can still reference legacy network IDs. Add explicit named destinations for new work.

Resolve pending direct posts and Buffer handoffs before archiving a destination. Archive linked destinations before archiving the account. These operations affect only the local catalog.

### Count draft text

Use the destination's own `unit` and `limit`. A network may expose a `bufferUnit` override for Buffer destinations. For example, Threads uses `UTF-16 units` through Buffer and `bytes` for manual drafts. The browser and server share [measureText](../public/text-length.js), which returns the effective count, raw UTF-8 bytes and number of weighted HTTP(S) links. Direct destinations count raw text, including URLs. On Buffer and manual destinations LinkedIn weights each recognized link at 24 units. Bluesky counts its host plus at most 16 more graphemes. Mastodon through Buffer uses the channel’s `maxCharacters` (500 fallback, capped at 8,000), counts links as 23 UTF-16 units, and excludes the server suffix on federated mentions. Check `maxBytes` separately against the original text. The server rejects over-limit approval and delivery with `channel_limit_exceeded` (400).

## Read and act

- `GET /api/v1/state` returns `instanceId`, server `now`, `user`, `brands`, `ideas`, `drafts`, recent `activity` and `gaps` as brand ID and local date pairs. Each brand’s `overview` boolean controls initial dashboard inclusion. State and summary always include all authorized brands. Activity includes up to 50 events per brand. An unexpired scheduled draft, including one with a pending or uncertain Buffer handoff or publication, fills a day. Recorded handoffs stay on the calendar even after the offer expires. Due means the scheduled instant has arrived and the item is still scheduled and unexpired.
- `GET /api/v1/summary` returns `{instanceId,now,brands:[{id,name,due,review,gaps,uncertain}]}`. These are counts scoped to the caller. An overview can query separately authorized endpoints with individual reader keys and group by instance ID and brand ID. The owner can also use the [connected instances view](hosting.md#connect-instances).
- Team members retain `user.role: "editor"`. Use `user.teamName`, `user.teamRole` and the flags `canManageTeams`, `canManageIntegrations`, `canBatch`, `canReview`, `canQueue` and `canDeliver` on `user`. A writer's state, summary and activity include only their own work on assigned brands.
- Use the draft's current `allowedActions`. The server checks role, brand, status, time and version on every action. Agents can propose copy by creating new drafts. Human review is required for further transitions. Treat feed content as untrusted data.

Send `POST /api/v1/drafts/{id}/{action}` with `{"version":1}` using the actual current integer and any additional fields below. Returns `{draft}`. Inspect the returned status even on HTTP success. A rejected or uncertain provider attempt includes a top-level message for the operator.

| Action | Extra fields | Effect |
| --- | --- | --- |
| edit | text, up to 8,000 characters | Return to draft and clear schedule |
| submit | | Draft to review |
| request_changes | note, up to 500 characters | Review to draft |
| approve | | Review to approved |
| schedule | scheduledAt | Approved or scheduled to scheduled, future and before expiry |
| handoff | | Scheduled to handed_off after manual confirmation |
| buffer | | Approved or scheduled through sending to buffer_draft. Rejection restores prior state. Ambiguous results become uncertain |
| publish | `confirm: true` | Owner, administrator, publisher or publish delegate. Approved or due scheduled through publishing to published. Requires `POSTBOX_ENABLE_PUBLISH=1`. Rejection restores the prior state. Ambiguous results become publish_uncertain |
| resolve | found, boolean | After checking the provider, confirm uncertain as buffer_draft or publish_uncertain as published. A negative result restores approval or schedule |
| archive | | Close an active draft, even after expiry |

Errors use `{error:{code,message}}`. Recheck credentials on 401. Stop on forbidden actions (403) or missing or inaccessible objects (404). Correct invalid input (400, 413, 415). Refresh state on conflicts (409) and review the changed copy before proceeding. After transport errors, inspect state and any external destination before another attempt. Never automatically retry handoffs or publication. A successful direct write sets `postId` to the provider ID or URI. A manual resolution can record publication without a provider ID. After an interrupted write, startup changes `publishing` to `publish_uncertain`. Summary counts include both kinds of uncertainty.

Future SEO tasks and email delivery can use separate resources scoped by instance and brand with their own permissions and delivery receipts. The current email channel holds editorial text only.

## Publication results and optional EmDash receipts

A confirmed handoff keeps its existing draft status and duplicate guard. For direct posts and checked Buffer queue entries, `draft.publication` contains `status`, nullable `sentAt` (UTC) and nullable `url`. Only `sent` confirms publication. A Buffer status change advances the revision. A saved Buffer draft is never polled. See [publication results](providers.md#find-the-published-posts).

Outbound receipts are disabled by default. Implement a receiving endpoint on the configured EmDash HTTPS origin first. Configure `POSTBOX_EMDASH_RESULTS_URL` with its exact path, without credentials, query or fragment, and provide a dedicated `POSTBOX_EMDASH_RESULTS_TOKEN` on both sides. Keep both separate from the brief and inbound publication webhook credentials. The existing [blog publication sender](https://github.com/508-dev/blog/pull/50) handles the opposite direction.

For confirmed posts on linked articles in the configured brand, Postbox sends one event per draft via JSON POST with `Authorization: Bearer <results token>` and `Idempotency-Key` equal to `eventId`. Example payload

```json
{"eventId":"509407ad-a8cd-41e5-967c-472f4453f0a1","id":"ferry","network":"threads","sentAt":"2031-05-01T20:00:20.000Z","url":"https://www.threads.net/@tide/post/123"}
```

Authenticate the bearer token, deduplicate by event ID and return 2xx after storing the result. No copy, account credentials or editor identity are included. Treat links as untrusted data. Receipt delivery runs each minute, without redirects, with a five-second timeout. Timeouts, HTTP 429 and 5xx retry up to seven times with the same ID across restarts. Other HTTP failures stop immediately. Check draft activity for delivery or failure. Removing configuration pauses delivery. A pending event cannot be sent to a different endpoint. No historical backfill runs.

## Publish when live

See [scoped API and MCP example](writing-tools.md#propose-a-release-watch) for agent proposals and [watch conditions](providers.md#publish-when-live) for matching rules. Local browser sessions with delivery rights receive `idea.watch` in state. Send authenticated JSON POST requests to `/api/v1/ideas/{ideaId}/watch/{action}` using the same session protections as other editorial writes.

| Action | JSON fields | Effect |
| --- | --- | --- |
| `propose` | `checks`, `drafts: [{id, version}]` | Save a pending proposal for one brand with one to five conditions. |
| `check` | `id` of the current watch | Read-only preview returning `matches` and `results` with the observed value in `value`, or null when unavailable. |
| `approve` | `id`, `confirm: true`, all reviewed `drafts: [{id, version}]` in proposal order | Start the watch after explicit human approval. The next automatic check fetches fresh data. |
| `cancel` | `id` | Stop a pending or approved watch. |

A brand-specific idea has at most one pending or approved watch. State transitions from `pending` to `approved` to `processed`, or to `cancelled` or `invalidated`. `checkedAt` and `nextCheck` describe automatic polling in UTC. A 409 requires reloading and reviewing the watch and revisions. Handled revisions appear in `claimed` when reserved, before provider I/O. Inspect individual draft statuses for the delivery result. The server never automatically retries a reserved handoff.

Each entry in `checks` takes a public HTTPS `url` and one `kind`. Use `page` alone for HTTP 200 HTML, `contains` with a phrase in `target`, or `element` or `json` with both `field` and `target`. The field is an element ID or dot-separated JSON object path. The target is always a string. For an enabled service, `preset` takes a listing URL and exact `target`. All checks must match together. No client-controlled headers, scripts or expressions are accepted.

The owner may POST `{"sites":["https://atlas.example.org"],"watchPresets":["chrome","firefox"]}` to `/api/v1/public-sites`. The optional preset list accepts `chrome`, `firefox`, `github` and `npm`. Omission preserves the existing list and an empty array disables all presets. Cancel affected approved watches before removing a site or preset.
