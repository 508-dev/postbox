# Teams and brand access

Give each person a login and assign them to one team. A team defines a role and one or more brands. Anyone with permission to publish uses the brand's existing destinations. People can draft and submit posts without receiving a provider key or a personal API token.

## Add an author

1. In **Settings → Team**, select **New team**. Give the team a name such as **Blog writers**, choose **Writer**, and select the brand connected to EmDash.
2. Select **Invite editor**, enter the person's email, and select the team. Use the same email as their EmDash account. Choose [Sign in with Authentik](sso.md) if configured, or send the invitation privately.
3. The author shares their article from EmDash, opens Postbox, drafts the channel copy and submits it for review.
4. A reviewer can approve or request changes. A publisher can confirm the exact revision and destination to [queue when the article goes live](api.md#emdash-article-intake), if public queueing is enabled.

Membership in a gateway or identity provider group alone grants no brand access. A blog invitation and Postbox access are separate assignments.

## Choose a role

| Role | Visible work | Allowed actions |
| --- | --- | --- |
| Writer | Own ideas, own EmDash briefs and own drafts on those ideas, including activity and counts | Create ideas and channel drafts, edit own copy in draft or review, submit for review |
| Reviewer | All ideas and drafts for selected brands | Draft and submit, edit copy in draft or review, approve, request changes and schedule in Postbox |
| Publisher | All work for selected brands | Reviewer actions plus delivery, public queue approval, manual handoff, archive, cancel release and resolve uncertain outcomes |
| Administrator | All brands, including new brands | Publisher actions plus manage integrations, brands, Page libraries, mentions and non-administrator teams and members |

Scheduling in Postbox records a time. Public queueing and publishing require their own enabled integration and confirmation. Publishers can reuse saved Page tags. Administrators can change the shared Page library and replace credentials for locally managed accounts. Give administrator access only to trusted operators.

The owner alone can grant or change administrator access, manage two-factor policy, set up AI access and connect other workspaces. A team cannot become the owner. Existing editors with individual brand access keep their previous permissions until assigned to a team. Agents, device keys and connected workspaces retain their separate permissions.

## Change or remove access

Use **Change team** on one member to give them different permissions while keeping their identity and work. To change everyone's role or brands together, select **Edit** on the team. Saving signs out affected members and clears their remembered devices. Move or revoke everyone before deleting a team.

Use **Revoke access** to end a person's sessions and remove their login. Their drafts and prior approvals remain in Postbox. Cancel a pending release separately if it should no longer run. Inviting the same email again creates a new identity with no automatic access to the old identity's drafts.

## How author matching works

The EmDash link contains an article ID. Postbox asks the configured blog for the brief over the authenticated server connection. Writers can open a brief only when its verified author email matches their Postbox login. Display names, bylines and fields in the browser request do not grant access. If the blog omits the email for a previously shared article, share it again from EmDash.

Postbox records ownership using its own account identifier. Older records without a known creator stay hidden from writers. A verified author can claim an unassigned EmDash brief by opening it again if it still exactly matches the untouched source. This grants no access to drafts written by someone else.
