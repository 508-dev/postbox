# Connect your social accounts

Sign in as the local owner or an administrator. Open [Settings → Edit brand](images/edit-brand.png) for the brand you want to use. You can also start in **Channels**. The same [provider guides and FAQs](images/provider-guide.png) are available in the app.

## Buffer

1. Connect your social channels in Buffer. In [Buffer → Settings → API](https://publish.buffer.com/settings/api), create a dedicated personal key. Clear the default selection and enable the permissions you need.

   | Permission | How Postbox uses it |
   | --- | --- |
   | `account:read` | List your organizations and [channels](https://developers.buffer.com/guides/team-members.html). |
   | `posts:write` | Create an approved [text draft](https://developers.buffer.com/examples/create-draft-post.html) or schedule public posts when queueing is enabled. |
   | `posts:read` | Optional. Check a saved post’s [current status](https://developers.buffer.com/types/PostStatus.html) in Buffer or scan saved drafts for Facebook and LinkedIn Page tags. |

   Read access includes posts and the queue. Status checks request only the saved post ID, channel ID, status, due time, send time and final link. Page scans request only channel IDs and Facebook annotations. Leave the other permissions off. Buffer's write permission is broader than saving drafts. Treat the key as sensitive across every organization it can access.
2. Open [Connect Buffer](images/buffer-connect.png). Paste the key in **Buffer API key**, then select **Find organizations**. Postbox sends the key to Buffer for lookup without saving it. Choose your organization by name and select your existing plan.
3. Postbox copies the organization name. Expand **Customize the display name** to change it locally. Optionally enter the [key expiry date](images/buffer-expiry.png) from [Buffer’s API settings](https://support.buffer.com/en-us/articles/how-to-create-your-buffer-api-key-ShIgYVwM6j).
4. Choose **Connect and assign channels**. Postbox stores the key privately. For each [channel found](images/channel-assignment.png), select a brand and click **Assign**. Repeat for every channel you want.
5. Select the new destination when drafting. After approval, **Send to Buffer drafts** creates one draft. The owner, administrators and publishers can use [Check Buffer status](images/buffer-status.png) on a draft with a returned ID. This preserves the original handoff record. Scheduling in Postbox creates a reminder. It never starts a background send.

### Queue when a public page goes live

1. As the local owner, open [Settings → Supported sites](images/public-sites.png).
   Enter each HTTPS origin on its own line, including any subdomain you use.
   For example, `https://blog.example.org` covers only that host. Save the list.
2. Open an ordinary idea and choose **Attach page URL**. Paste the final public
   URL without credentials, query strings or fragments. **Save & check page**
   checks it now. Add the link to your post text yourself if you want it there.
3. With the [Buffer queue enabled](#queue-saved-posts-for-publication), open
   [Review & queue](images/public-page-review.png). Owners, administrators and
   publishers can select saved drafts for their own brands. Confirm the selection
   and choose **Queue when live**. Unchecked channels stay in Postbox.
   For an already live page, use **Approve & queue** instead.

Postbox checks the exact URL with an anonymous HTTPS HEAD request when you save,
review or approve, and about once a minute while drafts are waiting. You can also
use **Check now**. A 404 means **Waiting for page**. A 200 with `text/html` means
**Page live** and authorizes release of previously selected drafts to the next
Buffer slot. Redirects, other responses, private addresses, DNS errors and
timeouts pause release. Existing approvals stay pending and checks resume
automatically. A check alone never approves a draft.

Use sites that return a genuine 404 until publication. A login screen, placeholder
or custom error page that returns 200 HTML also counts as live. For a blog with
an explicit publication signal, see [EmDash](#emdash-articles).

Choose [Edit link](images/public-page-edit.png) to change or remove it. The link
applies to all brand versions of the idea. A change returns outstanding reviews,
approvals and schedules to Draft and requires fresh approval. It leaves the text
and already queued posts alone. Resolve any uncertain delivery first. To stop
one waiting draft, choose **Cancel automatic release**. Cancel or move all waiting
drafts before removing a supported site.

### EmDash articles

Set `POSTBOX_EMDASH_ORIGIN` to the blog’s HTTPS origin without a trailing slash.
Set `POSTBOX_EMDASH_BRAND_ID` to the permanent brand ID under **Edit brand → Advanced**.
Generate a dedicated random secret with at least 32 random bytes. Store it as
`POSTBOX_BRIEF_TOKEN` on both servers. Recreate the app after configuration.
The blog must implement the [brief endpoint](api.md#emdash-article-intake).

Choose **Plan social posts** on a saved article. After your normal sign-in,
Postbox opens a single idea with a first draft based on the title, excerpt and
public link. Adapt the copy per channel and save drafts. The first import seeds
the copy. Later visits preserve your changes.

[Writers](teams.md) must use the same email as their verified EmDash account.
They can open their own articles and submit channel drafts for review.
Publishing the article leaves these drafts in Postbox until someone approves release.

With the Buffer queue enabled, the local owner, administrators and publishers
can choose **Review & queue** for their assigned brands.
For an unpublished article, check the channels to release, confirm the saved
copy and select [**Queue when live**](images/queue-live.png). Unchecked drafts stay manual. To withdraw
approval, open a waiting draft and select **Cancel automatic release** or edit
its copy. A changed article URL requires a fresh review.

Postbox checks waiting drafts every minute while the app runs. After the blog
reports publication and the public link responds successfully, each selected
post goes to its channel’s next Buffer slot. The article can go live on a
schedule. For articles already live, use the regular queue confirmation below.

### Immediate EmDash notifications

Enable this to check approved channels as soon as the blog publishes. The one-minute check runs independently, including when a public page takes longer to appear.

1. Deploy the receiver first. Keep the existing EmDash brief settings. Configure a separate random secret of at least 32 bytes as `POSTBOX_EMDASH_WEBHOOK_TOKEN` in both apps’ runtime secret stores. Reusing the brief token disables the receiver. Recreate Postbox so it reads the new environment.
2. If an access proxy protects Postbox, scope a dedicated service credential to the [notification route](api.md#emdash-publication-notification). Preserve browser sign-in and protection for other routes. For Cloudflare Access use a Service Auth policy and configure `POSTBOX_CF_ACCESS_CLIENT_ID` and `POSTBOX_CF_ACCESS_CLIENT_SECRET` on the blog only. Forward the application Authorization header unchanged. Keep automatic redirects disabled.
3. Configure `POSTBOX_ORIGIN` on the [blog sender](https://github.com/508-dev/blog/pull/50) as the Postbox HTTPS origin without a trailing slash. Enable the sender last. An unauthenticated redirect to Access means the sender has yet to reach Postbox. With service headers and no application bearer, expect 401 from the configured receiver. Test 202 with a synthetic ID that cannot match any real entry in a staging instance.
4. In staging, approve one saved revision, leave a second channel unchecked and publish a test article. Verify one [queued result](images/release-updated.png) with a mock Buffer adapter. Replay the notification and check that no second attempt appears. A public HEAD failure should leave the post waiting. Check recovery after visibility returns without sending another event.

Keep the review open or return to the planner. While a release is waiting or queueing, a visible tab checks Postbox about every five seconds. [Connected workspace views](images/release-remote.png) update through the existing authenticated connection. Unsaved text stays in the editor. **Queued in Buffer** confirms a slot. The social network may publish later. For an unconfirmed result inspect the Buffer queue and sent posts before reconciling it in Postbox.

To disable immediate checks, remove the sender configuration first, remove the dedicated service credential and policy, then unset the webhook secret on Postbox. Existing approvals continue through the one-minute scan. Cancel individual approvals in Postbox to stop their release.

### Queue saved posts for publication

The owner, administrators and publishers can queue public posts for their brands. Enable `POSTBOX_ENABLE_BUFFER_QUEUE=1` on the server and recreate the app. Without this setting you can preview the selection. No direct publishing setting is required.

1. Save your edits. Open the idea and choose [**Review & queue**](images/queue-editor.png) in the footer. Opening the review sends nothing.
2. Check the [saved text, Page tags, brands and Buffer destinations](images/queue-review.png). Deselect any posts to skip. When a channel has multiple drafts, choose one. Edit copy or tags in the editor before confirming. Existing Buffer drafts must be scheduled in Buffer. Scheduled reminders and time-limited ideas are excluded because the next slot could conflict with them.
3. Check the [public release confirmation](images/queue-review-mobile.png) and choose **Approve & queue**. Each post goes to the [next available slot](https://developers.buffer.com/guides/posts-and-scheduling.html) in its own channel’s schedule. A slot could be very soon. Keep the page open until the [results](images/queue-results.png) appear.
4. Choose [**Go home**](images/queue-complete.png) to return to the planner with the result count. Postbox records the time Buffer returns in the brand’s timezone. Manage queued posts in Buffer. If approval is required there, a draft may remain unscheduled. For an unconfirmed result, inspect the queue, drafts and sent posts in Buffer before resolving it in Postbox. Check each card before another attempt. Postbox never automatically retries a public request.

### Find the published posts

Open [**Publication results**](images/publication-results.png) above the calendar, including [on mobile](images/publication-mobile.png). The brand filter applies here too. Each idea groups its channels. Choose a channel to inspect its handoff history or **View post** to open a reported link. A successful direct publish is recorded immediately. Some networks return only an ID. Postbox never opens these links for you.

**Queued in Buffer** means the channel has a slot. **Published** means Buffer reported `sent` or a direct publish succeeded. Buffer checks require `posts:read`. Postbox looks up only known IDs of newly queued posts, starting at their scheduled time, up to five per minute across the instance. No account history scan runs. Set `POSTBOX_TRACK_BUFFER=0` to disable automatic checks. You can still use **Check Buffer status** in the draft.

For temporary failures or delays, Postbox backs off from one minute to twelve hours. A new future slot defers the next check. After repeated failures, inspect the draft and check Buffer manually. Missing links, failed checks and delivery errors never trigger a resend. For an uncertain handoff, check the original account before resolving it.

### Reconnect a Buffer channel

The [planner](images/buffer-alert.png) shows owners which brand and channel need attention, including [on mobile](images/buffer-alert-mobile.png). **Channels** puts [affected accounts](images/buffer-account-alert.png) first. You can keep editing drafts while a channel is offline.

For **Disconnected**, choose **Open Buffer channels**, select **Refresh** beside the affected channel and sign in again. For **Locked**, check the plan in Buffer. For **Missing API key**, choose **Manage connection** in Postbox. **Unavailable** means the last check lacked a usable match or a specific reason. Choose **Recheck Buffer** to update that account’s channels and clear resolved warnings.

### Cross-mentions in generated drafts

1. As the local owner or an administrator, open [**Settings → Mentions**](images/mention-handles.png). Enter the exact name used in your copy. A property can have saved handles without having a Postbox brand or channel.
2. Check suggestions from connected channels and earlier local drafts. A **Name guess** is unverified. Use **View profile** to check the account, then select a suggestion or enter the handle yourself. Save only the networks you know. Editing or removing an entry affects future generations.
3. [**Mention other saved accounts in generated drafts**](images/mention-preference.png) starts on. Switch it off in the composer to remember that choice in this browser. It applies to new channel generations and accepted revisions. Opening or typing in a draft never adds a tag automatically.
4. [Review the draft cards](images/mention-generated.png). A unique exact name can match once per property. The posting brand and destination are excluded by name. Check the text before saving, especially if you post under several names.

For Facebook and LinkedIn, scan Buffer once as described below. Postbox preselects known Page tags and highlights them. Click the × to leave a name as plain text. Matching reads saved lists locally, without another scan or model request.

Threads and Bluesky use [full handles in the text](https://support.buffer.com/articles/adding-mentions-tags-in-posts-ulm0tGb2Ej). Edit the text to remove a handle. Direct Bluesky posts are plain text without mention facets. X (Twitter) is available for manual handoff only. Its counter is an estimate. Check the weighted length in X.

### Reuse Facebook Page mentions

Owners and administrators can [reuse saved Facebook Pages across brands and Buffer accounts](images/shared-facebook-pages.png) on this Postbox instance. [LinkedIn company Pages](images/linkedin-tags) have a separate shared list. Existing scans work immediately. Publishers can use tags already saved on a draft. Only owners and administrators can browse these lists. Personal profiles are excluded.

1. If a Page is missing, tag it once in a saved Buffer draft on any connected channel for that network. Scan that channel in Postbox. You can then type `@` on another brand’s channel and select the Page without scanning again.
2. As the local owner or an administrator, type `@` at the start of a word on a connected Buffer channel. Keep typing to [filter saved Pages](images/mention-dropdown.png) or [use the mobile picker](images/mention-mobile.png). Click a Page or use the arrow keys and Enter. **Scan once** or **Scan for more Pages** reads tag metadata from up to 20 saved Buffer drafts on this channel. It never requests the post body.
3. Postbox [highlights and underlines the selected name in your draft](images/inline-draft.png). Only that occurrence gets a tag. The [label below the editor](images/inline-tag-mobile.png) confirms the network. Choose **×** to remove the tag and keep the text. Editing the tagged name clears the selection. On saved drafts choose **Save changes** to keep the edit. Changes to a reviewed, approved or scheduled draft return it to draft and clear its scheduled time.
4. After approval, choose **Send to Buffer drafts**. [Check the highlighted preview](images/mention-review.png). Your saved selections start checked. Check or uncheck individual occurrences to change which ones go to Buffer. Use **View Page** to distinguish similar names. Unchecked names stay plain text. Only the Buffer copy loses the leading `@` for selected mentions. Choose up to ten tags.

Postbox remembers up to 100 Page names and IDs per scanned destination, including the company URL slug for LinkedIn, in the private `facebook-pages.json` file. Each network lists a given Page ID once. Removing the original draft from Buffer leaves the saved Page available. **Forget this channel’s scans** or archiving that destination stops its refreshes and removes Pages found only there from all brands. Pages found elsewhere stay available.

Automatic refresh is off by default. **Manage scans for this channel → Enable daily refresh** lets Postbox check that channel in the background when you open its picker or Buffer handoff, at most once every 24 hours. The existing list stays available if the check fails. No idle polling, account-wide search or automatic tagging.

If Buffer stops listing a channel, [the picker keeps its saved Pages available](images/offline-page-tags.png) for drafting. New scans and sending are unavailable. [Refresh the channel in Buffer](https://support.buffer.com/articles/refreshing-a-channel-in-buffer-7oDS4jk7l1), then choose **Recheck Buffer** inside the picker. This refreshes the account’s channels and keeps your edits in place.

## Metricool

Use **Add provider account → Metricool**. Give the connection a name and enter your numeric Metricool user ID. Save the account, choose **Manage connection → Set token** and enter the API token from [Metricool's API settings](https://help.metricool.com/basic-guide-for-api-integration-r97af). Choose **Refresh** and then **Add destination**. Select your Postbox brand, network, Metricool account and [Metricool brand](images/metricool.png).

The API lookup is read-only. Copy approved text into Metricool yourself and record the handoff. MCP access is separate. Without API access, use a manual destination.

## Direct and manual channels

For Instagram, Threads, Facebook Pages, LinkedIn personal profiles, Mastodon or Bluesky, see the [account IDs, token scopes and posting requirements](direct.md). Add the account, set its token, discover its verified identity and map it to a destination. Direct publishing requires the operator to enable it and a person with publishing permission to confirm each post.

For Facebook Groups, Reddit, email or any other manual workflow, choose **Add destination** and leave the account on **Manual**. No key is needed.

## Frequently asked questions

**Why are the counts different?** “Found” counts supported channels from Buffer. “Assigned” counts active Postbox destinations on this connection. Three found and one assigned means two more can be assigned on Free. Opening Channels shows the saved list and refreshes existing Buffer lists in the background at most once an hour per running server. Use Refresh after changes.

**What does Archive do?** Archiving a destination stops new drafts and delivery there. Old drafts keep their history. It neither removes a channel from Buffer nor cancels anything already scheduled there. You can assign the channel again as a new destination.

**How do I get expiry warnings?** In [Manage connection](images/connection-settings.png), save the key’s expiry date. The date is a reminder you supply, separate from provider authentication. Channels and Health warn seven days in advance. Set the new date when rotating the key.

**Do I need another key for each brand?** Reuse a connection with **Edit brand → Assign channels**. Choose a different channel for each mapping. Each active Buffer target belongs to one destination. Repeat Connect Buffer for another organization. Postbox allows three active destinations for each Free account. Buffer enforces its own [plan and API limits](https://developers.buffer.com/guides/api-limits.html).

**How do I add Mastodon through Buffer?** In Channels, refresh your Buffer connection, choose the brand beside the [Mastodon account](images/mastodon-assigned.png), then select **Assign**. You can now choose it in the [draft composer](images/mastodon-buffer.png). After approval, **Send to Buffer drafts** saves a draft for you to review in Buffer. This path uses the existing Buffer key. It does not need a direct Mastodon token or a server allowlist entry.

**Why is my channel missing?** Check the organization and permissions of the person who created the key. Confirm the channel is connected and unlocked in Buffer, then use **Refresh** again. Choose the matching network. The picker shows unassigned Threads, LinkedIn, Facebook Pages, Bluesky and Mastodon targets. Instagram needs media, so choose direct or manual handoff for it.

**Where do I replace a key?** In **Channels**, open **Manage connection** and choose **Manage token** or **Set token**. A configured environment variable takes precedence. Update it on the server if necessary. Check discovery again, then [revoke the old key](https://developers.buffer.com/guides/authentication.html) at the provider.

**What if I see an uncertain result?** Check the intended account in Buffer first. Record whether the draft exists in Postbox before retrying. This helps prevent duplicate drafts.

## Publish when live

Use [Publish when live](images/watch-entry.png) for an announcement that depends on a release, launch page or other public signal. Start with a regular idea and at least one saved Buffer draft. Ideas with an attached article, EmDash source or expiration keep their existing workflows.

1. As the owner, open [Settings → Supported sites](images/public-sites.png). Add the final HTTPS origin for each site you trust, including subdomains. You can also enable [optional presets](images/watch-presets.png) for specific services without granting general access to their domains.
2. Open the idea on its home instance as an owner, administrator or publisher for that brand. Choose **Publish when live** and paste the public URL. Use the suggested condition or choose another supported check. For multiple requirements, use **+ Add condition**. All conditions must match in the same check.
3. Select saved posts and choose **Save & preview**. If an agent has [prepared a proposal](writing-tools.md#propose-a-release-watch), open the proposal and choose **Check now**. A [preview](images/watch-mixed.png) never queues anything. For example, the page might say “Available now” while the API still reports “pending”.
4. [Review the URLs, expected values and copy](images/watch-review.png). Check each post you approve and choose **Approve & watch**. Requires [public Buffer queueing](#queue-saved-posts-for-publication). A fresh automatic check runs on the next worker cycle, normally within a minute, then hourly. A match puts the approved posts in the next public Buffer slots, which can be soon.
5. Look for **Watching** in the [inbox](images/watch-inbox.png) and reopen the watch for [current status](images/watch-approved.png) or [mobile controls](images/watch-mobile.png). **Check now** only previews and leaves the polling schedule unchanged. To revise conditions or change the selection, [cancel the watch](images/watch-cancelled.png), adjust the prefilled form and approve again.

### Choose a condition

| Condition | Example and matching rule |
| --- | --- |
| [Page is available](images/watch-page.png) | The final URL responds to HEAD with HTTP 200 and HTML. Placeholder pages and custom error pages can also return 200. Use a text check when the page already exists. |
| [Page contains text](images/watch-contains.png) | Look for a case-sensitive phrase in the HTML body. Avoid phrases that might also appear in a footer or announcement about a future release. |
| [Element text matches](images/watch-element.png) | For `<span id="release">Available now</span>`, enter `#release` and `Available now`. Exactly one element must have that ID and its full text must match. |
| [JSON field matches](images/watch-json.png) | For `{"release":{"status":"published"}}`, enter `release.status` and `published`. Nested object fields support exact strings, booleans and safe integers. Arrays, expressions and ambiguous duplicate keys are unsupported. |

Use final public HTTPS URLs without credentials, query strings or fragments for ordinary sites. Text checks trim outer whitespace and collapse whitespace runs on both sides. Postbox uses the original HTML without executing scripts or rendering CSS. Redirects, missing fields, duplicate IDs, responses over 2 MiB and temporary errors hold the watch. No inference runs.

### Optional presets

All presets start off. Enable only those needed under **Settings → Supported sites → Optional watch presets**. Paste a matching link to choose the built-in check automatically. The preview shows the exact endpoint. Each preset requires an exact match, including any version prefix.

- [Chrome Web Store and Firefox Add-ons](images/watch-editor.png) accept a named Chrome listing and a Firefox listing or v5 add-on API URL. Chrome reads the value adjacent to the English Version label. Firefox reads `current_version.version`. When using both, the same target must match on both stores. A newer version also waits.
- GitHub Releases accepts a public repository or its releases page and checks [the latest release](https://docs.github.com/en/rest/releases/releases#get-the-latest-release) against the tag, such as `v1.2.3`.
- npm accepts an npmjs.com package page, including scoped packages, and checks [the registry’s latest tag](https://github.com/npm/registry/blob/main/docs/REGISTRY-API.md) against the version.

Editing the idea or a selected revision invalidates approval. The [ordinary queue screen](images/watch-queue.png) blocks early queueing of watched channels. Cancellation stops remaining checks and releases. It cannot retract a handoff already in flight or a post already in Buffer. Each revision is reserved separately. Inspect each draft’s result and reconcile uncertain sends in Buffer before retrying. A completed watch alone does not prove publication.
