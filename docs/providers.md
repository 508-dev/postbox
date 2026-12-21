# Connect your social accounts

Sign in as the local owner. Open [Settings → Edit brand](images/edit-brand.png) for the brand you want to use. You can also start in **Channels**. The same [provider guides and FAQs](images/provider-guide.png) are available in the app.

## Buffer

1. Connect your social channels in Buffer. In [Buffer → Settings → API](https://publish.buffer.com/settings/api), create a dedicated personal key. Clear the default selection and enable **only these two permissions**.

   | Permission | How Postbox uses it |
   | --- | --- |
   | `account:read` | List your organizations and [channels](https://developers.buffer.com/guides/team-members.html). |
   | `posts:write` | Create an approved text draft using [saveToDraft](https://developers.buffer.com/examples/create-draft-post.html). |

   `posts:read` lets an app read posts and the queue. It cannot create a draft. Postbox does not read the queue or upload media. Leave the other permissions off. Buffer's write permission is broader than saving drafts. Treat the key as sensitive across every organization it can access.
2. Open [Connect Buffer](images/buffer-connect.png). Paste the key in **Buffer API key**, then select **Find organizations**. Postbox sends the key to Buffer for lookup without saving it. Choose your organization by name and select your existing plan.
3. Choose **Connect and choose channel**. This saves the key in a private file on the Postbox server and fetches supported channels. Verify the [brand, network, provider and target](images/buffer-destination.png), give the destination a distinct name and choose **Save destination**.
4. Select the new destination when drafting. After approval, **Send to Buffer drafts** creates one draft. Check it in Buffer. Scheduling in Postbox creates a reminder. It never starts a background send.

## Metricool

Use **Add provider account → Metricool**. Give the connection a name and enter your numeric Metricool user ID. Save the account, choose **Set token** and enter the API token from [Metricool's API settings](https://help.metricool.com/basic-guide-for-api-integration-r97af). Choose **Discover targets** and then **Add destination**. Select your Postbox brand, network, Metricool account and [Metricool brand](images/metricool.png).

The API lookup is read-only. Copy approved text into Metricool yourself and record the handoff. MCP access is separate. Without API access, use a manual destination.

## Direct and manual channels

For Instagram, Threads, Facebook Pages, LinkedIn personal profiles, Mastodon or Bluesky, see the [account IDs, token scopes and posting requirements](direct.md). Add the account, set its token, discover its verified identity and map it to a destination. Direct publishing requires the operator to enable it and a person with publishing permission to confirm each post.

For Facebook Groups, Reddit, email or any other manual workflow, choose **Add destination** and leave the account on **Manual**. No key is needed.

## Frequently asked questions

**Do I need another key for each brand?** Reuse a connection with **Edit brand → Use existing account**. Choose a different channel for each mapping. Each active Buffer target belongs to one destination. Repeat Connect Buffer for another organization. Postbox allows three active destinations for each Free account. Buffer enforces its own [plan and API limits](https://developers.buffer.com/guides/api-limits.html).

**Why is my channel missing?** Check the organization and permissions of the person who created the key. Confirm the channel is connected and unlocked in Buffer, then use **Discover targets** again. Choose the matching network. The picker shows unassigned Threads, LinkedIn, Facebook Pages and Bluesky targets. Instagram needs media, so choose direct or manual handoff for it.

**Where do I replace a key?** In **Channels**, find the provider account and choose **Manage token** or **Set token**. A configured environment variable takes precedence. Update it on the server if necessary. Check discovery again, then [revoke the old key](https://developers.buffer.com/guides/authentication.html) at the provider.

**What if I see an uncertain result?** Check the intended account in Buffer first. Record whether the draft exists in Postbox before retrying. This helps prevent duplicate drafts.
