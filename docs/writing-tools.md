# Write with an AI client

Give a local MCP client or API integration access to selected brands. The writing tools cannot submit, approve, schedule, queue, publish, archive, change settings or call a model. Your AI client receives the content you request. Use a trusted project and check the client's own data policy.

## Connect a device

1. Sign in as the owner. Open **Settings → AI & API access → New API key**.
2. Choose one device name, a [lifetime, brands and permissions](images/ai-key-permissions.png). A year is 365 days from issuance. **Never expires** keeps the key active until revocation. Newly added brands require a new key.
3. For another [connected Postbox instance](hosting.md#connect-instances), first create a dedicated key there for this device. Select that workspace on the receiving instance and paste the separate key into its password field. The source key selects the remote brands. Both keys must allow the operation. Use a different pair for each device. Keep any Cloudflare service credentials on the receiving server.
4. Create the local key. Copy it once into a private password manager or the installer below. Keep keys out of prompts, command arguments, repositories and screenshots.

### Local MCP client

On macOS or Linux with Node 22.23+ or 24, run the following from a reviewed Postbox checkout in a terminal. Substitute your HTTPS origin, without a trailing slash. Paste the local key at the hidden prompt.

```sh
bash -c 'read -rsp "Device key: " key && printf "%s" "$key" | node postbox-mcp.mjs install https://postbox.example.org'
```

This installs a standalone stdio server and a private device file under `~/.config/postbox/`. It refuses to overwrite a device file. For an update, copy only the reviewed `postbox-mcp.mjs` file to this directory. For rotation, revoke the old pair, securely remove the old device file and install the new key.

If Cloudflare Access protects the **first** server, have its administrator authorize a dedicated service token for that Postbox application using [Service Auth](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/). Add an optional `access` object to the private `device.json` with `origin` matching the top-level HTTPS origin exactly, `clientId` and `clientSecret`. Keep its mode at 0600. The client refuses mismatched origins and redirects. Skip this when only the connected workspace requires Access. The hub handles that hop.

For [Codex](https://developers.openai.com/codex/mcp/), add this block to the writing project's trusted `.codex/config.toml` on the machine running Codex. Use the same project configuration in its worktrees. Other clients can launch the same command and arguments.

```toml
[mcp_servers.postbox]
command = "sh"
args = ["-c", 'exec node "$HOME/.config/postbox/postbox-mcp.mjs"']
```

Start a new conversation. Try “List my Postbox workspaces and the channels for my travel brand.” Then ask for a main post with brand angles and drafts for selected channels. Open the [returned review link](images/ai-draft-review.png) to check copy, mentions and length warnings. An AI edit to a post in review returns it to Draft. An ambiguous Page tag blocks the change so you can resolve it in Postbox.

The device file is accessible to processes running as your OS user. Project registration controls tool discovery. Use separate OS accounts to isolate untrusted code.

## Manage keys

[Review activity](images/ai-devices.png) and revoke access in **Settings → AI & API access**. **Renew for a year** changes an active key's expiry to 365 days from today. **Remove expiry** keeps the key active indefinitely. Neither action changes the installed key. Expired and revoked keys require replacement. Check and renew a connected key on its own instance. Revoke both ends when retiring a device. Unlinking the workspace blocks use through the hub.

Protect the server's `ai-keys/` directory with your configuration backup. Local keys are stored as hashes. The hub must retain the remote key in its private mode-0600 file to authenticate requests. Restoring old files can revive previously revoked access. Review grants before reopening a restored instance.

## API contract

Use `POST /api/v1/ai/{workspace}/{tool}` with an HTTPS Bearer key and a JSON object. Use `local` for the host and `list_workspaces` with an empty body to find connected IDs. The MCP client moves the workspace argument into the path. Its [tool definitions](../postbox-mcp.mjs) specify the input fields.

| Permission | Tools |
| --- | --- |
| Any active key | `list_workspaces` |
| catalog | `list_brands`, `list_channels` |
| read | `search_ideas`, `get_idea`, `list_drafts`, `get_draft`, `get_release_watch` |
| read and create | `propose_release_watch` |
| create | `create_idea`, `save_drafts` |
| edit_ideas | `update_idea`, `add_idea_brand` to link an existing standalone idea, `set_idea_brand_enabled` to disable or re-enable a brand version |
| edit_ideas and create | `add_idea_brand` to create a new brand version |
| edit_drafts | `update_draft` with the current version in Draft |
| edit_review | `update_draft` with the current version in Review |

Use a unique requestId for each write. After a connection failure check the workspace, then reuse the same ID and payload if needed. A repeated write returns the original receipt. A changed payload or stale revision returns 409. A batch creates up to 32 new drafts atomically within one workspace. To revise an existing draft use its ID and version. Saved over-limit drafts include usage warnings.

Owner browser sessions manage keys at `/api/v1/ai-access`. GET lists metadata and recent activity. POST takes `issue` with name, brandIds, permissions, days (1–365 or explicit null), and optional workspace and remoteToken. Only issuance returns a token. Other actions take the credential ID and `renew` (365 days or null), `check` (connected expiry) or `revoke`. Existing agent and workspace grants retain their original permissions.

## Manage brands on a saved idea

Use `get_idea` to read the original idea and, when linking, the standalone version. Call `add_idea_brand` with the original idea's `id`, its current `ideaRevision`, the new `brandId` and a `requestId`. Include `existing: { "id": "…", "ideaRevision": null }` to link a standalone idea with matching shared fields. Use each idea's actual revision, including explicit null for an unedited idea. The key needs access to every brand in the resulting group. The response includes `addedId` and the current group members and revisions. An identical retry returns the saved receipt. To disable or re-enable a version, call `set_idea_brand_enabled` with that version's `id`, current `ideaRevision`, a boolean `enabled`, and a new `requestId`. This requires `edit_ideas` and access to every brand in the group. Disabled versions remain readable through `get_idea`. If disabling returns `schedule_conflict`, open **Manage brands** to review the scheduled or unresolved posts before trying again. Existing schedules remain in place. See [the owner API](api.md) for matching and conflict rules.

## Propose a release watch

Update the installed MCP client from this checkout. Use `list_drafts` to get current draft IDs and versions for one brand’s idea. With both read and create permissions, call `propose_release_watch` with the following arguments, substituting the workspace’s actual IDs and supported URLs.

```json
{
  "workspace": "local",
  "requestId": "atlas-release-001",
  "ideaId": "eabc427b-d8fa-4439-b212-c268acd5ff1c",
  "checks": [
    { "kind": "element", "url": "https://atlas.example.org/launch", "field": "release", "target": "Available now" },
    { "kind": "json", "url": "https://atlas.example.org/status.json", "field": "release.status", "target": "published" }
  ],
  "drafts": [
    { "id": "02597fc6-f20e-47d1-8519-f50b03685789", "version": 2 }
  ]
}
```

For HTTP, omit `workspace` and POST the remaining fields to `/api/v1/ai/local/propose_release_watch` or substitute the connected workspace ID for `local`. Use one to five [conditions](api.md#publish-when-live) and 1–32 saved Buffer drafts with distinct channels. The response contains `watch.id`, `watch.ideaId` and `watch.status` of `pending`. MCP adds a review link. Reuse the same request ID only for identical retries.

If the owner enabled both extension presets, the same proposal can use these checks instead.

```json
[
  { "kind": "preset", "url": "https://chromewebstore.google.com/detail/atlas/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa?hl=en", "target": "0.0.13" },
  { "kind": "preset", "url": "https://addons.mozilla.org/api/v5/addons/addon/atlas@example.test/", "target": "0.0.13" }
]
```

Use `get_release_watch` with `workspace` and `ideaId` to read status, the saved rules and the latest automatic match flags. The HTTP equivalent is POST to `/api/v1/ai/local/get_release_watch` with just `ideaId`. The response excludes observed page values. Neither AI tool fetches remote pages. Only a signed-in local publisher can [preview, approve or cancel](providers.md#publish-when-live). For connected workspaces, sign in on the source instance to approve. An agent cannot replace an active proposal or grant approval.
