# Write and illustrate posts with an optional assistant

Postbox works without an AI account. The owner can add several profiles, pick a different one for each task and remove them at any time. Profiles are shared across the owner's brands. Editors need an explicit grant for text generation. Agent tokens and federated readers have no assistant access.

## Share text profiles with an editor

An operator can grant a local editor access to every currently configured text model. Review the profiles and provider spending limits first. The editor can send arbitrary prompts at your expense. Run either command in the app container, substituting the editor’s login email.

```sh
node cli.mjs text-access editor@example.org grant
node cli.mjs text-access editor@example.org revoke
```

You can grant access while an invitation is pending. The editor must sign in, then refresh and open an idea to [adapt and save channel drafts](images/editor-writing.png) for their existing brands. The grant adds batch drafting and text generation. It gives no image generation, profile management, approval or publishing rights.

New profiles and changed models require another grant. Revoking access blocks new requests immediately. A request already sent may finish. Re-inviting someone creates a fresh account without the old grant. Keep the private `inference.json.writer-*` files with your data backups.

## Start with one profile

1. Open **Settings → Writing & images → Add profile**. Give the profile a recognizable name such as “Studio models”.
2. Choose a provider. Check the suggested model IDs against the ones your account can use. Clear either model field to turn that capability off.
3. Enter the API key and choose **Save profile**. Saving is local. The first generation is the first provider request and may incur a charge.
4. Open an idea to generate brand posts or adapt channel drafts. For images, choose **Single draft & images**, select a destination and expand **Writing & image assistant**. For an existing draft choose **Edit copy** first.

[See a profile before the key is entered](images/assistant-setup.png)

| Provider | Copy | Image generation and editing |
| --- | --- | --- |
| OpenRouter | Chat Completions | [Multimodal chat](https://openrouter.ai/docs/guides/overview/multimodal/image-generation) with image and text output. Editing also needs image input. |
| OpenAI | Chat Completions | [Images API](https://developers.openai.com/api/docs/guides/image-generation/) with inline output |
| Anthropic (Claude) | [Messages](https://platform.claude.com/docs/en/api/messages/create) | Select a second profile for images. |
| [LiteLLM](https://docs.litellm.ai/docs/image_generation), [Bifrost](https://docs.getbifrost.ai/integrations/openai-sdk) or another compatible gateway | OpenAI-compatible Chat Completions | Depends on the configured Images API routes and model. |

A profile can combine different text and image models. To use Claude for copy and OpenRouter for artwork, for example, add a Claude profile and an OpenRouter profile with only an image model. The profile menu shows profiles that have the corresponding model configured. Changing the provider or server requires a new profile. To rotate a key, edit its profile and enter a replacement. Removing a profile deletes the local entry. Revoke unwanted keys at the provider as well.

## Tidy an idea or try a fresh version

With a text profile, use **Tidy** under the [new idea brief](images/rewrite-idea.png), the saved idea’s editable brief or the [shared main post](images/rewrite-main.png) to correct grammar and improve flow. **Regenerate** tries a different opening and structure. An empty field can start from the title, or from the brief for an empty main post.

Each click sends the title and the text being rewritten to the selected provider. A blank main post uses the brief if available. Review private notes before sending. Shared-post and brief rewrites leave out brand angles. All rewrites leave out channel drafts.

[Compare versions](images/rewrite-preview.png) or [review on mobile](images/rewrite-mobile.png). **Keep original** or Escape dismisses the suggestion. **Use suggestion** changes the field in the editor. Save the idea when ready. Existing brand posts and independently edited drafts stay intact.

### Give feedback on one version

Choose **Revise…** on a brief, shared post, brand post or channel card. Enter a direction such as “Open with the ferry ride and keep the date.” Select [Revise with feedback](images/writing-feedback.png) to review the result. Each follow-up works from the latest suggestion. Closing the review clears the feedback. Channel notes, in contrast, apply to future generations until you clear them.

## Write for one brand

An idea for one brand opens with [one main post](images/single-brand.png).
Use **Writing guidance** to set the brand angle. Generate, regenerate or revise
the main post with that angle, then choose **Adapt** for the channels you want.
**Tidy** focuses on grammar and keeps your existing perspective. With manual
copies, untouched channel drafts follow the main post.

For older ideas with both saved versions, the brand version opens in the editor.
Expand **Original shared post** to read the earlier text. Clear the brand version
and save the idea to use the earlier text again. [See the mobile editor](images/single-brand-mobile.png).

## Write one post for several channels

1. In **New idea**, select one or more brands. Open a saved idea from the planner or choose **Open idea & all channels** on a draft. The full editor works before any channels are connected.
2. As the local owner, open [Edit idea](images/edit-idea.png) to change the title or brief of a manual idea. All its brands share those fields and the shared main post. Each brand has a separate angle and main post. **Save idea** stores these without creating or changing channel drafts. Imported ideas are read-only. Connected workspaces can draft with permission, but only the owner on the original instance can save idea edits.
3. Choose a writing profile. [Generate brand posts](images/brand-posts.png) makes one request per included brand using the title, its own angle and the shared main post, falling back to the brief if the shared post is empty. Remove private notes before generating. You can edit the results or regenerate just one. You can also skip this step and write a single shared post.
4. Select channels using the switches. Each channel uses its brand’s main post if filled, otherwise the shared main post. With **Manual copies**, linked drafts follow their source until you edit them. For a brand with no channels, use **Choose channels** and **Back to post** to add a destination without losing unsaved work.
5. Choose **Adapt** to generate the selected drafts. Typing or leaving a field never sends a request. Each request includes the main post, one brand’s name and angle, and the network, length rules and adjustments for up to three of that brand’s channels. Requests run in sequence. Four channels for one brand and two for another use three requests. Providers may charge for each.
6. [Compare the drafts](images/shared-review.png). Check facts, links and counters. Change an angle and update that brand, or [add a channel adjustment](images/shared-mobile.png) and regenerate just that card. Regeneration starts from the main post. Adjustments apply until cleared. **Out of date** flags generated copies whose inputs changed. A missing result leaves the previous copy intact. Retry the affected channel or edit it yourself.
7. [Save up to 32 filled drafts](images/partial-save.png) together. Empty cards and failed generations stay in the composer. Reopen the idea later to [edit saved drafts](images/inline-draft.png) and finish the remaining channels. For editable ideas this also saves any changes to the idea and brand posts in the same transaction. [Skipped drafts](images/shared-skipped.png) keep their edits while this composer stays open, including after you save other drafts. Switch them back on to finish and save them. Closing or reloading loses unsaved channel edits and adjustment notes. Saving new drafts leaves earlier drafts and their schedules unchanged. Use **Save changes** on a single existing card, or update multiple edited drafts from the footer. Each update checks the version and saves separately. A conflict stops the remaining updates and keeps your edits on screen.

[Keep editing while Postbox writes](images/brand-writing.png). If you change a source, angle, note or draft during generation, Postbox skips affected results and keeps your edits. **Stop generating** keeps completed work, ignores the current result and skips remaining requests. The provider may still finish and bill the current request. Wait for completion or stop before saving or starting another batch.

[Progress](images/writing-progress.png) counts individual results as each batch returns. For [failed items](images/writing-errors.png), expand **Details** on the affected card to see the profile, model and elapsed time. Provider errors and missing drafts have separate messages. Select **Retry** in the footer to retry only failed, unchanged items in the selection. Channel retries run one at a time so a malformed batch does not have to be repeated. Nothing retries automatically. Each retry or revision can incur a charge.

Each draft still needs its own approval and schedule. Attach any required Instagram image by editing that draft before approval.

### Adapt the call to action

Name the Page and give the main website URL in the shared post. When there are several links, say which one to feature in the brand angle. For example, “I’m the founder. Invite people to follow Tide Atlas. The main website is https://tide.example/.”

The writer is asked to avoid tagging the posting account. Name any related brand you want to introduce in the copy or angle. Postbox does not send a directory of your brands to the model. A suggested name is plain text until you confirm a tag on a supported channel.

When you ask for a call to action or include one in the post, **Adapt** gives the writer different instructions for each destination.

- For the brand’s own Facebook Page, invite people to follow this page. For another Page, use its supplied name.
- For a personal Facebook profile, name a manual custom destination **Personal Facebook** or **Facebook profile**. The writer can suggest a named Page. Select the actual tag in Facebook when posting manually.
- For LinkedIn, Threads and Bluesky, prefer the main website for a general invitation to follow along or learn more.

Use a channel note for a more specific request, such as “Invite readers to subscribe instead.” The [single-draft prompt](images/channel-cta.png) is editable. Always check the wording, links and tags before approving. A generated name alone does not create a [Facebook Page tag](providers.md#reuse-facebook-page-mentions).

## Review the result

**Formatting.** Postbox requests plain text for every generated or edited post. Buffer destinations [flag common Markdown](images/markdown-editor.png), including bold markers and formatted links. If the [handoff warning](images/markdown-buffer.png) appears, choose **Edit draft copy** to correct it and approve again, or **Send as written** to keep intentional punctuation. The warning never strips characters.

**Copy.** Edit the visible prompt or add a shortcut. Generate copy from the prompt, or choose **Edit current copy** to send the draft text with it. Postbox suggests instructions using the destination, idea title and selected brand’s angle. The private brief stays out of the request unless you include it. Verify names, claims and dates in the [preview](images/assistant-copy.png). **Apply to draft** replaces the editor contents. Check the channel limit and save separately. Saving a change to approved or scheduled copy clears approval and its scheduled time.

**Images.** Describe the picture to generate. To edit, select a local file or the last generated image and describe the changes. Check the [image preview](images/assistant-image.png) and download it before leaving the composer. Images are temporary. Postbox does not host them or automatically attach them to a draft. Use the downloaded file in your manual workflow. For [direct Instagram publishing](direct.md), convert to JPEG if needed, host it at a stable public HTTPS URL and paste that URL into the draft.

Only send content you are permitted to share with the selected provider and any upstream services. An uploaded image may include metadata. The assistant sends the prompt, plus the copy or image selected for editing. It cannot approve, schedule or publish. Neither generation nor editing runs in the background on a schedule.

## Use your own gateway

Set `POSTBOX_INFERENCE_GATEWAYS` on the Postbox server to a comma-separated list of trusted API bases including any path prefix. With Compose, add a line like this to the private project `.env` file and run `docker compose up -d --wait`. In Coolify use a runtime variable and redeploy.

```dotenv
POSTBOX_INFERENCE_GATEWAYS=https://models.example/v1,https://gateway.example/openai/v1
```

Select one of these URLs in the [gateway profile editor](images/assistant-gateway.png). Use your gateway's model names and key. Postbox appends `/chat/completions`, `/images/generations` or `/images/edits`. Use HTTPS. Plain HTTP is accepted for explicitly trusted private services. Avoid credentials, query strings and fragments in URLs. Postbox does not follow redirects.

- If the gateway returns only a URL, enable the explicit base64 option for that profile. This requests `response_format=b64_json`. Leave it off for models that already return inline data and reject that parameter. Postbox never downloads images from provider-supplied URLs.
- Use PNG, JPEG or WebP, at most 6 MiB per image. Allow at least 9 MiB for JSON requests on the generation route at your reverse proxy. Text requests time out after 30 seconds and image requests after 120 seconds. Only one generation can run at a time per instance. Wait before trying again. A timeout can still incur charges.
- Keep `inference.json` in the private data directory. It stores credentials in plaintext with file mode 0600. Protect backups, keep request bodies out of logs and set spending limits with your providers. The [API](api.md#optional-writing-and-image-assistant) returns only profile metadata.
