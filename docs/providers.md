# Connect your social accounts

Sign in as the local owner. Open [Settings → Edit brand](images/edit-brand.png) for the brand you want to use. You can also start in **Channels**. The same [provider guides and FAQs](images/provider-guide.png) are available in the app.

## Buffer

1. Connect your social channels in Buffer. In [Buffer → Settings → API](https://publish.buffer.com/settings/api), create a dedicated personal key. Clear the default selection and enable the permissions you need.

   | Permission | How Postbox uses it |
   | --- | --- |
   | `account:read` | List your organizations and [channels](https://developers.buffer.com/guides/team-members.html). |
   | `posts:write` | Create an approved text draft using [saveToDraft](https://developers.buffer.com/examples/create-draft-post.html). |
   | `posts:read` | Optional. Check a saved post’s [current status](https://developers.buffer.com/types/PostStatus.html) in Buffer or scan saved drafts for Facebook and LinkedIn Page tags. |

   Read access includes posts and the queue. Status checks request only the saved post ID, channel ID and status. Page scans request only channel IDs and Facebook annotations. Leave the other permissions off. Buffer's write permission is broader than saving drafts. Treat the key as sensitive across every organization it can access.
2. Open [Connect Buffer](images/buffer-connect.png). Paste the key in **Buffer API key**, then select **Find organizations**. Postbox sends the key to Buffer for lookup without saving it. Choose your organization by name and select your existing plan.
3. Postbox copies the organization name. Expand **Customize the display name** to change it locally. Optionally enter the [key expiry date](images/buffer-expiry.png) from [Buffer’s API settings](https://support.buffer.com/en-us/articles/how-to-create-your-buffer-api-key-ShIgYVwM6j).
4. Choose **Connect and assign channels**. Postbox stores the key privately. For each [channel found](images/channel-assignment.png), select a brand and click **Assign**. Repeat for every channel you want.
5. Select the new destination when drafting. After approval, **Send to Buffer drafts** creates one draft. The local owner can use [Check Buffer status](images/buffer-status.png) on a draft with a returned ID. This preserves the original handoff record. Scheduling in Postbox creates a reminder. It never starts a background send.

### Reconnect a Buffer channel

The [planner](images/buffer-alert.png) shows owners which brand and channel need attention, including [on mobile](images/buffer-alert-mobile.png). **Channels** puts [affected accounts](images/buffer-account-alert.png) first. You can keep editing drafts while a channel is offline.

For **Disconnected**, choose **Open Buffer channels**, select **Refresh** beside the affected channel and sign in again. For **Locked**, check the plan in Buffer. For **Missing API key**, choose **Manage connection** in Postbox. **Unavailable** means the last check lacked a usable match or a specific reason. Choose **Recheck Buffer** to update that account’s channels and clear resolved warnings.

### Reuse Facebook Page mentions

Local owners can [reuse saved Facebook Pages across brands and Buffer accounts](images/shared-facebook-pages.png) on this Postbox instance. [LinkedIn company Pages](images/linkedin-tags) have a separate shared list. Existing scans work immediately. Editors, agents and connected workspaces cannot browse either list. Personal profiles are excluded.

1. If a Page is missing, tag it once in a saved Buffer draft on any connected channel for that network. Scan that channel in Postbox. You can then type `@` on another brand’s channel and select the Page without scanning again.
2. As the local owner, type `@` at the start of a word on a connected Buffer channel. Keep typing to [filter saved Pages](images/mention-dropdown.png) or [use the mobile picker](images/mention-mobile.png). Click a Page or use the arrow keys and Enter. **Scan once** or **Scan for more Pages** reads tag metadata from up to 20 saved Buffer drafts on this channel. It never requests the post body.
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
