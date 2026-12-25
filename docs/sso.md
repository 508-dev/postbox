# Sign in with Authentik

A person needs access to the Postbox site, membership in the configured Authentik group, and an individual Postbox assignment. A Cloudflare Access rule controls the first step. Postbox checks the other two independently. Keep your existing owner login to manage the installation.

## Configure the application

1. Register a dedicated confidential OAuth2/OpenID Connect application in Authentik. Choose an asymmetric signing key and a stable subject such as the user UUID. Use a strict redirect URI of `https://posts.example.org/api/v1/auth/oidc/callback`, replacing the hostname with your Postbox hostname.
2. Include the `openid`, `email` and `profile` scope mappings. UserInfo must return the same `sub` as the ID token, the user's email and a `groups` array. Restrict the application to the Postbox users group. The issuer and authorization, token, signing key and UserInfo endpoints must use the same HTTPS origin.
3. Configure these runtime settings and restart the service.

| Setting | Value |
| --- | --- |
| `POSTBOX_PUBLIC_ORIGIN` | HTTPS origin with no trailing slash, e.g. `https://posts.example.org` |
| `POSTBOX_OIDC_ISSUER` | Exact issuer from discovery, e.g. `https://id.example.org/application/o/postbox/` |
| `POSTBOX_OIDC_CLIENT_ID` | Dedicated client ID |
| `POSTBOX_OIDC_CLIENT_SECRET` | Dedicated client secret in the server secret store |
| `POSTBOX_OIDC_GROUP` | Exact group name as returned in UserInfo |
| `POSTBOX_OIDC_DOMAIN` | Lowercase email domain without @, e.g. `example.org` |

Forward the original Host header to Postbox. Allow a normal browser to complete sign-in and return through your access gateway. The gateway's identity headers do not grant Postbox access. Keep all application credentials off the client and out of logs. Exclude callback query strings from proxy request logs.

Enabling Postbox's local two-factor requirement disables SSO sign-in and new SSO assignments. Existing local accounts and their factors remain in effect. For an SSO deployment, enforce the intended factors in Authentik.

## Assign access

In **Settings → Team**, choose the person's team and select **Sign in with Authentik**. Enter the exact email address. When Authentik does not assert a verified email, also enter the exact stable subject for this client from the identity administrator. Use the identifier returned as `sub`, which depends on Authentik's subject mode. A preassigned subject must match even if the email is verified. Changing the subject mode or issuer requires reviewing these bindings.

This creates an SSO-only assignment without sending an invitation or generating an API key. The person can open Postbox and choose SSO. They must pass the group and email checks at every sign-in.

A verified email can claim an unbound assignment or an unused, unexpired team invitation. Postbox saves the issuer and subject at the first successful login. Claiming an invitation this way consumes the invitation and creates an SSO-only login. A password account, a legacy editor without a team, the owner, a different subject or an out-of-domain identity cannot take this path. Do not assert verified status for a user-editable email without verifying ownership.

An SSO session lasts up to one hour. A restart clears these sessions and any pending authorization attempts. Removing someone from the provider group prevents future sign-ins. To end current sessions immediately, revoke the person in **Settings → Team** as well.

## Provision a writer offline

An operator with access to the data volume can assign one writer to one brand without an owner login. Stop the app first. Use the same data volume and runtime issuer and domain as the app. The command does not contact Authentik and needs no client secret. Verify the subject with the identity administrator before assigning it.

```sh
node cli.mjs add-sso-writer <brandId> <email> <subject> "Writers" --dry-run
node cli.mjs add-sso-writer <brandId> <email> <subject> "Writers"
```

Replace the angle-bracketed arguments with the actual values. The command creates the team if needed, or reuses a Writer team with the same name and only the specified brand. An exact repeat succeeds without a write. A conflicting account, subject, role, brand scope or running service blocks the change. Restart the app after provisioning.
