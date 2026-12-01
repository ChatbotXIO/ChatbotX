# OpenAI model catalog

Catalog update checked on December 1, 2026 against the [OpenAI model catalog](https://developers.openai.com/api/docs/models/all) and [deprecation schedule](https://developers.openai.com/api/docs/deprecations).

## Added choices

| Capability | Model IDs | Surface |
| --- | --- | --- |
| Text and image analysis | `gpt-6.2-astra`, `gpt-6.2-sol`, `gpt-6.1-sol`, `gpt-6.1-terra`, `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.6-luna`, `gpt-5.5-pro` | AI Agent, Generate Text, Analyze Image, Extract Data, and selectors using the shared OpenAI catalog |
| Image generation and editing | `gpt-image-2.6-sunburst`, `gpt-image-2.6-flare` | Generate Image and Edit Image |
| File transcription | `gpt-transcribe` | Speech to Text model selector; existing flow schemas already accept the model ID |
| Embedding | `text-embedding-3-large` | Catalog only; the embedding resolver still uses `text-embedding-ada-002` |
| Open-weight text | `openai/gpt-oss-120b`, `openai/gpt-oss-20b` | NVIDIA NIM preset, using the workspace's NIM integration |

The NVIDIA NIM model IDs are documented on the [GPT OSS 120B](https://build.nvidia.com/openai/gpt-oss-120b/build) and [GPT OSS 20B](https://build.nvidia.com/openai/gpt-oss-20b/build) pages. They are text-only choices and are not added to vision selectors.

## Existing configurations

The native OpenAI catalog removes seven models that have shut down by December 1, 2026: `gpt-4`, `gpt-4-turbo`, `gpt-4.1-nano`, `o4-mini`, `gpt-image-1`, `gpt-image-1.5`, and `gpt-image-1-mini`. The Extract Data picker also removes `gpt-4.1-nano`, and Edit Image no longer falls back to `gpt-image-1` if model initialization fails. Other providers' catalogs have separate lifecycles and are unchanged by this native OpenAI cleanup.

At the user's request, the December 11, 2026 batch is also excluded ahead of shutdown: `gpt-5`, `gpt-5-mini`, `gpt-5-nano`, and `gpt-5-pro`. Their native OpenAI IDs and corresponding `openai/` IDs are removed from OpenAI, OpenRouter, Extract Data and OpenAI-compatible preset choices. This does not remove other GPT-5 versions such as `gpt-5.1`, `gpt-5.2`, `gpt-5.4`, `gpt-5.5` or `gpt-5.6-*`.

The remaining models whose shutdown dates are in the future stay available, including GPT-4o/4.1 (except the retired nano variant), Whisper and TTS. All defaults stay unchanged. No stored configuration is migrated or silently switched to another model. Native OpenAI and OpenRouter AI Agent create/update payloads that include removed IDs fail validation; choose a supported model when saving model settings. A partial API update that omits the model settings can still update other fields. Existing flow step model strings remain readable. In particular, `whisper-1`, the existing TTS models, and the `gpt-image-2` defaults stay in place. Adding an embedding catalog entry does not change stored vectors or the embedding resolver.

## Public API, CLI and MCP

AI Agent create/update use the shared `openaiModels` enum, so the added text models are also accepted by the existing public procedures. Flow operations accept the added model IDs through the existing step schemas. CLI and MCP consume these procedures through the generated OpenAPI spec; there are no new operations, command names, or visibility changes.

## Separate API workflows

`gpt-live-transcribe`, `gpt-realtime-whisper`, `gpt-realtime-2.1`, `gpt-realtime-2.1-mini`, `gpt-audio-1.5`, and `gpt-live-1.1` are not offered in the current file-transcription or Speech API selectors. They require separate streaming, audio Chat Completions, Realtime, or Live workflows. See [GPT Transcribe](https://developers.openai.com/api/docs/models/gpt-transcribe), [GPT Live Transcribe](https://developers.openai.com/api/docs/models/gpt-live-transcribe), and the [TTS migration notice](https://developers.openai.com/api/docs/guides/text-to-speech).
