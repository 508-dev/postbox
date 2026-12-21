# Write and illustrate posts with an optional assistant

Postbox works without an AI account. The owner can add several profiles, pick a different one for each task and remove them at any time. Profiles are shared across the owner's brands. Collaborators, agent tokens and federated readers cannot use them.

## Start with one profile

1. Open **Settings → Writing & images → Add profile**. Give the profile a recognizable name such as “Studio models”.
2. Choose a provider. Check the suggested model IDs against the ones your account can use. Clear either model field to turn that capability off.
3. Enter the API key and choose **Save profile**. Saving is local. The first generation is the first provider request and may incur a charge.
4. Open an idea, choose a destination and expand **Writing & image assistant**. For an existing draft choose **Edit copy** first.

[See a profile before the key is entered](images/assistant-setup.png)

| Provider | Copy | Image generation and editing |
| --- | --- | --- |
| OpenRouter | Chat Completions | [Multimodal chat](https://openrouter.ai/docs/guides/overview/multimodal/image-generation) with image and text output. Editing also needs image input. |
| OpenAI | Chat Completions | [Images API](https://developers.openai.com/api/docs/guides/image-generation/) with inline output |
| Anthropic (Claude) | [Messages](https://platform.claude.com/docs/en/api/messages/create) | Select a second profile for images. |
| [LiteLLM](https://docs.litellm.ai/docs/image_generation), [Bifrost](https://docs.getbifrost.ai/integrations/openai-sdk) or another compatible gateway | OpenAI-compatible Chat Completions | Depends on the configured Images API routes and model. |

A profile can combine different text and image models. To use Claude for copy and OpenRouter for artwork, for example, add a Claude profile and an OpenRouter profile with only an image model. The profile menu shows profiles that have the corresponding model configured. Changing the provider or server requires a new profile. To rotate a key, edit its profile and enter a replacement. Removing a profile deletes the local entry. Revoke unwanted keys at the provider as well.

## Write one post for several channels

1. Select the brands in **New idea** and give each an optional angle. As the local owner, open any version of the saved idea to see [the full composer](images/shared-compose.png). It shows all related brands in this workspace. If a Buffer channel is missing, open **Channels**, check the [suggested brand](images/brand-suggestion.png) and choose **Assign**.
2. Write the main post or choose **Use idea brief**. Remove private notes before generating. Use the [switches](images/shared-picker.png) to include or skip channels. Click a channel name in the top row to jump to its draft.
3. Choose a writing profile or [set one up](images/shared-setup.png) and choose **Back to main post**. With **Manual copies**, linked drafts follow the main post until you edit them. No provider receives a request in manual mode.
4. Choose **Adapt** to generate the selected drafts. Typing or leaving a field never sends a request. Each request includes the main post, one brand’s name and angle, and the network, length rules and adjustments for up to three of that brand’s channels. Requests run in sequence. Four channels for one brand and two for another use three requests. Providers may charge for each.
5. [Compare the drafts](images/shared-review.png). Check facts, links and counters. Change an angle and update that brand, or [add a channel adjustment](images/shared-mobile.png) and regenerate just that card. Regeneration starts from the main post. Adjustments apply until cleared. **Out of date** flags generated copies whose inputs changed. A missing result leaves the previous copy intact. Retry the affected channel or edit it yourself.
6. Save up to 32 selected drafts together. [Skipped drafts](images/shared-skipped.png) keep their edits while this composer stays open, including after you save other drafts. Switch them back on to finish and save them. Closing or reloading loses unsaved work, including the main post and changes to angle notes. Use the idea brief for a reusable starting point.

Each draft still needs its own approval and schedule. Attach any required Instagram image by editing that draft before approval.

## Review the result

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
