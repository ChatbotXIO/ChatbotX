# Tính chi phí AI từ response của provider trong ChatbotX

Ngày đối chiếu: **03/12/2026**.

OpenAI, Claude, Gemini, DeepSeek và Muse chat có thể trả usage để tính chi phí bằng bảng giá tương ứng. OpenRouter chat còn có thể trả trực tiếp chi phí của request. Tuy nhiên, ChatbotX hiện chưa lưu token usage và chưa tính phí theo usage thực tế. Platform key đang trừ số bot messages cố định cho mỗi provider request.

Phạm vi là các provider và đường gọi hiện có trong project. Khả năng đọc được xác định từ source và SDK đang cài; chưa kiểm chứng bằng request trả phí trên từng model. Các trường có thể vắng mặt tùy model, endpoint hoặc khi stream bị ngắt.

## 1. Phân loại khả năng tính phí

| Mức | Ý nghĩa |
| --- | --- |
| A | Response có chi phí do provider báo; có thể ghi nhận trực tiếp khi trường đó có mặt. |
| B | Response có số lượng sử dụng; cần thêm bảng giá, model và chế độ phục vụ để tính tiền. |
| C | Cần thêm dữ liệu request, adapter hoặc xác minh hợp đồng API; response hiện tại chưa đủ. |

Chi phí suy ra ở đây là chi phí sử dụng API. Việc khớp hóa đơn cuối kỳ còn phụ thuộc ưu đãi, credit, thuế, quy tắc làm tròn và hợp đồng của tài khoản. Không coi một response thiếu usage là request miễn phí.

## 2. Các provider chat trong project

Provider được đăng ký tại [core/factory.ts](../../packages/ai/src/core/factory.ts). OpenAI-compatible có factory riêng tại [server/openai-compatible.ts](../../packages/ai/src/server/openai-compatible.ts).

| Provider | Mã trong project | Mức | Dữ liệu có thể lấy từ response | Cần thêm để tính phí |
| --- | --- | --- | --- | --- |
| OpenAI | `openai` | B | Input, output, cache và reasoning token tùy model/API | Bảng giá đúng model, cache, service tier và phí công cụ nếu dùng |
| Anthropic Claude | `claude` | B | Input thường, output, cache read/write | Giá theo model; thời hạn cache write khi có phân biệt |
| Google Gemini | `gemini` | B | Prompt, candidate, thinking, cache, tool-use prompt và chi tiết modality khi có | Giá theo model, loại dữ liệu, context tier, chế độ phục vụ và grounding nếu dùng |
| DeepSeek | `deepseek` | B | Prompt, completion, cache hit/miss | Giá đúng model và thời điểm/chế độ tính phí |
| OpenRouter chat | `openrouter` | A khi có `cost`; B nếu chỉ có token | Token, cache, reasoning và `usage.cost` | Giữ đúng đơn vị cost và phân biệt tổng phí với upstream cost |
| Meta Muse chat | `muse` | B | Prompt/completion và cached token khi provider trả | Model, Standard/Contributor và phí công cụ nếu dùng |
| OpenAI-compatible | `openaiCompatible` | C; có thể lên B theo endpoint | Các trường kiểu OpenAI nếu endpoint hỗ trợ | Xác minh usage, tokenizer và bảng giá của chính endpoint |

OpenRouter trong bảng là **chat qua `@openrouter/ai-sdk-provider`**. AI Router dùng OpenRouter Decision là một đường API khác, được phân loại riêng ở mục 6. OpenRouter hiện chỉ dùng key của workspace; các platform key cho AI Agent gồm OpenAI, Gemini, Claude, DeepSeek và Muse theo [platform-ai-credential.ts](../../packages/database/src/partials/platform-ai-credential.ts).

### OpenAI

Responses API có `usage.input_tokens`, `output_tokens`, `input_tokens_details` và `output_tokens_details`. Chat Completions dùng tên `prompt_tokens` và `completion_tokens`. Token cache và reasoning là các phần nằm trong tổng tương ứng, nên không cộng lặp vào tổng input/output. Thông tin này được mô tả trong [response reference](https://developers.openai.com/api/reference/resources/responses/methods/retrieve) và [reasoning guide](https://developers.openai.com/api/docs/guides/reasoning).

Adapter OpenAI đang cài chuyển các số này thành `usage.inputTokens`, `outputTokens`, `inputTokenDetails`, `outputTokenDetails` và `raw`. Giá phải tra theo [bảng phí OpenAI](https://developers.openai.com/api/docs/pricing), không chỉ theo nhãn provider.

### Claude

Các trường cần giữ là `usage.input_tokens`, `output_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens` và chi tiết thời hạn cache nếu có. `input_tokens` gốc không bao gồm hai nhóm cache; adapter chuẩn hóa lại thành tổng input. Xem [prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) và [bảng phí Claude](https://platform.claude.com/docs/en/about-claude/pricing).

Giữ usage gốc từng bước để không mất thông tin TTL hoặc những nhóm sử dụng ngoài số token chuẩn hóa.

### Gemini

Đường Generate Content trả `usageMetadata` gồm `promptTokenCount`, `candidatesTokenCount`, `thoughtsTokenCount`, `cachedContentTokenCount`, `toolUsePromptTokenCount` và các breakdown modality khi có. Xem [UsageMetadata](https://ai.google.dev/api/generate-content#UsageMetadata).

Adapter Google đang cài cộng tool-use prompt vào input, cộng thinking vào output và giữ `raw`. Vì vậy không cộng thinking thêm lần nữa sau khi đã dùng output chuẩn hóa. Giá và phí grounding phụ thuộc model/chế độ: [bảng phí Gemini](https://ai.google.dev/gemini-api/docs/pricing).

### DeepSeek

Giữ `prompt_tokens`, `completion_tokens`, `prompt_cache_hit_tokens`, `prompt_cache_miss_tokens` và breakdown reasoning nếu có. DeepSeek mô tả hai nhóm cache trong [Context Caching](https://api-docs.deepseek.com/guides/kv_cache/).

Adapter hiện tại giữ raw usage và chuẩn hóa cache hit. Cần dùng [bảng giá đúng model](https://api-docs.deepseek.com/quick_start/pricing/), bao gồm điều kiện thời gian áp giá nếu model có peak/off-peak; không dùng một đơn giá chung cho mọi request.

### OpenRouter chat

OpenRouter trả token usage và chi phí trong `usage.cost`; `cost_details.upstream_inference_cost` là thông tin riêng, không được cộng thêm vào tổng `cost`. Tài liệu hiện tại cho biết usage được trả tự động, gồm ở sự kiện cuối của stream. Xem [Usage Accounting](https://openrouter.ai/docs/cookbook/administration/usage-accounting).

SDK đang cài ánh xạ chi phí vào `providerMetadata.openrouter.usage.cost` và giữ usage gốc. Với tác vụ nhiều bước, thu metadata của từng bước, tránh chỉ lấy metadata bước cuối. Code ứng dụng hiện chưa đọc trường này.

### Muse chat

Muse dùng adapter OpenAI-compatible tại [core/muse.ts](../../packages/ai/src/core/muse.ts), đã bật `includeUsage: true`. Cần giữ usage gốc cùng model/chế độ để áp giá; xem [Meta pricing](https://dev.meta.ai/docs/pricing-rate-limits).

### Các preset OpenAI-compatible

Project có `custom`, NVIDIA NIM (`nim`), LM Studio (`lmstudio`), Heroku (`heroku`), Clarifai (`clarifai`) và NEAR AI (`nearai`), được khai báo tại [presets.ts](../../packages/ai/src/openai-compatible/presets.ts).

Các preset cùng đi qua một adapter. Chỉ việc có tên preset hoặc response kiểu OpenAI chưa chứng minh có thể tính đúng tiền: endpoint phải trả usage đầy đủ và có bảng giá phù hợp. Với LM Studio tự chạy, token không tự quy đổi thành một hóa đơn API của nhà cung cấp.

Factory hiện **chưa bật `includeUsage` cho streaming**. Trong SDK đang cài, tùy chọn này điều khiển việc gửi `stream_options.include_usage`. Endpoint yêu cầu tùy chọn đó có thể không trả usage cuối stream. Khi bổ sung cần kiểm tra tính tương thích từng endpoint.

## 3. Ảnh, embedding và giọng nói

| Provider và tác vụ hiện có | Mức | Đơn vị/dữ liệu cần lấy | Giới hạn của đường gọi hiện tại |
| --- | --- | --- | --- |
| OpenAI embedding | B | Token đầu vào từ `embed().usage.tokens` | App chỉ lấy vector; cần phát hiện trường hợp provider không báo usage |
| Gemini embedding | B | Token đầu vào từ `embed().usage.tokens` | App chỉ lấy vector; cần kiểm tra mapping theo endpoint |
| OpenAI tạo/sửa ảnh | B hoặc C theo model | Token theo loại dữ liệu hoặc số ảnh; model, size, quality | Worker chỉ lấy ảnh; cần giữ usage/metadata từng call và thông số request |
| Gemini tạo/sửa ảnh | B hoặc C theo model | Usage/metadata hoặc số ảnh theo đơn vị giá của model | Không giả định mọi image model đều trả đủ breakdown |
| Muse tạo/sửa ảnh | B | Số ảnh được tạo và trả thành công | Có token trong response cũng không có nghĩa tính tiền ảnh bằng token |
| OpenAI Speech-to-Text | B khi có usage/thời lượng | Token hoặc thời lượng theo model | Không có `result.usage` chung trên public result của `transcribe()` đang cài |
| OpenAI phiên âm cuộc gọi WhatsApp | B khi có thời lượng | Đường hiện tại dùng `whisper-1`; cần thời lượng và quy tắc tính phí tương ứng | Handler chỉ lưu transcript |
| Muse Speech-to-Text | B khi có thời lượng được xử lý | `audioDurationMs` khi có; đối chiếu đơn vị giây provider tính phí | Hàm trả duration tùy chọn nhưng chưa dùng để tính phí |
| OpenAI Text-to-Speech | C với response hiện tại | Dữ liệu tính phí theo model; có thể cần cả input request | SDK đang nhận audio binary, không trả token usage chuẩn hóa |
| Muse SAM phân đoạn ảnh | B theo số ảnh xử lý | Số ảnh/request được phục vụ và chính sách billing | Parser chỉ trả boxes hoặc `no_match`, không giữ billing usage |

Model embedding đang được resolver ghim là OpenAI `text-embedding-ada-002` và Gemini `gemini-embedding-001`, theo [catalog](../../packages/database/src/partials/platform-ai-catalog.ts) và [embedding-model.ts](../../packages/ai/src/server/embedding-model.ts). Không chọn đơn giá theo một model khác chỉ vì vector có cùng số chiều.

Quy tắc giá ảnh/audio phải tra đúng [OpenAI pricing](https://developers.openai.com/api/docs/pricing) hoặc [Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing). Đường speech OpenAI được mô tả tại [Create speech](https://developers.openai.com/api/reference/typescript/resources/audio/subresources/speech/methods/create); source adapter đang cài dùng binary response handler.

Meta tính Muse Image theo số ảnh, Voice Transcribe theo thời lượng audio, SAM theo ảnh/frame; không dùng chung công thức token. Project hiện chỉ triển khai SAM cho ảnh. Xem [Meta pricing](https://dev.meta.ai/docs/pricing-rate-limits). Với Muse transcription, quy tắc làm tròn và audio thực sự được xử lý cần đối chiếu [Speech-to-Text](https://dev.meta.ai/docs/speech-to-text).

Các điểm gọi cần giữ dữ liệu:

- [generate-image.ts](../../apps/worker/src/heavy/handlers/generate-image.ts) và [edit-image.ts](../../apps/worker/src/heavy/handlers/edit-image.ts): `generateImage()` có `usage` và `calls` trong SDK đang cài; ứng dụng chỉ lấy `image`/`images`.
- [speech-to-text.ts](../../apps/worker/src/heavy/handlers/speech-to-text.ts) và [whatsapp-call-transcribe.ts](../../apps/worker/src/integration/handlers/whatsapp-call-transcribe.ts): chủ yếu dùng transcript.
- [muse-transcribe.ts](../../packages/ai/src/server/muse-transcribe.ts): trả `text`, `sessionId`, `audioDurationMs` tùy chọn.
- [text-to-speech.ts](../../apps/worker/src/heavy/handlers/text-to-speech.ts): lưu audio, chưa ghi nhận dữ liệu phí.
- [sam.ts](../../packages/ai/src/server/sam.ts): kết quả nghiệp vụ không chứa usage.

Riêng `transcribe()` của SDK đang cài: sự kiện telemetry `onEnd` có thể nhận usage nếu adapter trả, nhưng public `TranscriptionResult` không có trường usage chung. Muốn thu đầy đủ phải bổ sung điểm thu phù hợp; không viết `transcript.usage` như phần chat. Duration thiếu phải để `unknown`, không suy từ độ dài transcript.

## 4. Những tính năng dùng chung khả năng này

| Tính năng | Đường gọi tiêu biểu | Dữ liệu hiện được ứng dụng giữ |
| --- | --- | --- |
| AI Agent, tự động trả lời, tool calling | [ai-agent-runner.ts](../../apps/worker/src/integration/handlers/shared/ai-agent-runner.ts), [replies.ts](../../apps/worker/src/integration/handlers/automated-response/replies.ts) | Nội dung và thống kê tool; không có token usage |
| Generate Text, Analyze Image, Extract Data | [generate-text](../../apps/worker/src/integration/handlers/generate-text/index.ts), [analyze-image](../../apps/worker/src/integration/handlers/analyze-image/index.ts), [extract-data](../../apps/worker/src/integration/handlers/extract-data/index.ts) | Text hoặc dữ liệu đã trích xuất |
| AI đặt lịch, phân loại handoff, kiểm duyệt comment | [appointment-scheduling.ts](../../apps/worker/src/integration/handlers/appointment-scheduling.ts), [handoff-reentry.ts](../../apps/worker/src/integration/handlers/ai-agent-actions/handoff-reentry.ts), [moderation.ts](../../apps/worker/src/integration/handlers/comment-automation/moderation.ts) | Kết quả nghiệp vụ |
| Dịch Inbox, preview và dịch thử | [translator.ts](../../packages/ai/src/server/services/translator.ts) | Bản dịch, phát hiện ngôn ngữ khi có |
| Viết bài bằng AI và từ feed | [post-writer.ts](../../packages/ai/src/server/services/post-writer.ts), [feed-post-writer.ts](../../packages/ai/src/server/services/feed-post-writer.ts) | Nội dung; `inputChars`/`outputChars` ở service là ký tự, không phải token |
| Tóm tắt hội thoại/cuộc gọi | [summarizer.ts](../../packages/ai/src/server/services/summarizer.ts), [call-summarizer.ts](../../packages/ai/src/server/services/call-summarizer.ts) | Bản tóm tắt |
| Nhập knowledge và tìm kiếm RAG | [process-pending-embeddings.ts](../../apps/worker/src/ai-agent/handlers/process-pending-embeddings.ts), [knowledge-base.ts](../../packages/ai/src/server/knowledge-base.ts) | Vector và kết quả tìm kiếm |

Một thao tác UI hoặc một tin nhắn có thể sinh nhiều request: embedding truy vấn, tool loop, tóm tắt, nén tóm tắt, fallback model hoặc dịch lại từng câu sau khi batch thất bại. Muốn tính chi phí phải thu toàn bộ request phát sinh, không chỉ response cuối trả cho người dùng.

## 5. Cách đọc usage của chat trong SDK hiện tại

Project khai báo `ai: ^7.0.159` trong [pnpm-workspace.yaml](../../pnpm-workspace.yaml). Public type `LanguageModelUsage` của bản đang cài có:

```ts
{
  inputTokens,
  inputTokenDetails: { noCacheTokens, cacheReadTokens, cacheWriteTokens },
  outputTokens,
  outputTokenDetails: { textTokens, reasoningTokens },
  totalTokens,
  raw,
}
```

Các số có thể là `undefined`. Đây là mô tả cấu trúc, không phải dữ liệu mà project đã lưu.

- `generateText()`: đọc `result.usage`; bản đang cài tổng hợp usage các bước. Có thể đọc `result.steps` để giữ chi tiết từng bước.
- `streamText()`: đọc `await result.usage` sau khi tiêu thụ stream; thu `step.usage` và `step.providerMetadata` qua callback `onStepEnd` để giữ chi tiết.
- `totalUsage` còn có trong SDK đang cài nhưng đã được đánh dấu deprecated; ưu tiên `usage`.
- Tổng hợp nhiều bước có thể không giữ nguyên `raw`; metadata cấp kết quả cũng không thay thế metadata từng bước.
- Không cộng cả tổng usage và usage từng bước vào cùng một bộ đếm. Raw usage và usage chuẩn hóa cũng là hai biểu diễn của cùng lượng sử dụng.

Ví dụ công thức cho một request text đơn giản, khi đã tách được các nhóm không chồng lặp và đơn giá dùng USD/1 triệu token:

```text
modelCost = (
  nonCachedInput × inputRate
  + cacheRead × cacheReadRate
  + cacheWriteByTTL × correspondingWriteRate
  + billedOutput × outputRate
) / 1_000_000

requestCost = modelCost + separatelyBilledTools
```

`cacheWriteByTTL` là tổng có trọng số theo từng TTL. Công thức này không thay thế quy tắc provider cho ảnh, audio, nhiều modality, context tier hoặc các lượt chạy nội bộ tính giá theo model khác. Với OpenRouter có tổng `cost`, ghi nhận tổng đó thay vì cộng công thức token thêm lần nữa.

## 6. AI Router qua Decision API

Các provider `typesafe`, `openrouterDecision`, `systemOneCompatible` đi qua [decision/transport.ts](../../packages/business/src/decision/transport.ts) và [adapters.ts](../../packages/business/src/decision/adapters.ts).

| Provider | Kết luận với code hiện tại |
| --- | --- |
| TypeSafe Direct | Mức C: chưa có usage/cost trong kết quả chuẩn hóa; cần xác minh response và hợp đồng giá của endpoint |
| OpenRouter Decision | Mức C: endpoint `/api/alpha/decisions` riêng; không suy rằng có `usage.cost` giống Chat Completions |
| System One-compatible | Mức C: endpoint người dùng nhập; cần contract usage và đơn giá riêng |

Transport có body response, nhưng adapter hiện chuẩn hóa về answers/model và không giữ dữ liệu billing. Đây là kết luận về code hiện tại, không khẳng định provider hoàn toàn không có API usage.

## 7. Khoảng trống giữa response và billing hiện tại

[createPlatformAdmissionFetch](../../packages/ai/src/server/platform-model.ts) chốt `succeeded` khi nhận headers HTTP 2xx, không đọc usage trong body/stream. [Usage service](../../packages/business/src/ai-platform-credential/usage-service.ts) ghi số request và khoản trừ cố định.

[PlatformAiUsageDaily](../../packages/database/src/schema/platform-ai-usage.ts) chỉ có `chargedRequests`, `releasedRequests`, `unknownRequests`, `deductionTotal` cùng các chiều ngày/owner/credential/provider/model/capability; chưa có token, thời lượng, số ảnh hay cost. Bộ tổng hợp Redis của bảng này là best effort, không đủ làm sổ chi phí chính xác từng request.

Chi tiết cơ chế đang chạy: [Platform AI providers](./ai-platform-providers.md).

## 8. Dữ liệu cần bổ sung khi triển khai tính phí theo response

Đây là đề xuất triển khai, chưa phải hành vi hiện có:

1. Thu usage ở lớp gọi model dùng chung, gồm cả BYOK nếu cần báo cáo chi phí; xử lý riêng ảnh/audio/SAM/Decision.
2. Gắn workspace, credential, provider thực sự phục vụ, model, capability, thời điểm và request ID của provider khi có. Giữ thêm ID thao tác gốc để nhóm nhiều request.
3. Lưu token breakdown hoặc đơn vị ảnh/audio; giữ phần metadata billing cần thiết, không lưu toàn bộ prompt/response vào sổ phí.
4. Ghi nhận usage của response sai schema hoặc fallback nếu provider đã phục vụ. Retry có thể là một request có phí khác; cần định danh riêng để tránh vừa bỏ sót vừa ghi trùng.
5. Phân biệt `providerReportedCost`, `calculatedCost` và `unknown`; lưu currency/đơn vị và phiên bản bảng giá. Không thay unknown bằng 0.
6. Giữ bước admission để kiểm tra quota trước khi gửi; nếu đổi sang giá theo usage thì thiết kế reserve/settlement sau response thay vì dùng khoản trừ cố định hiện tại làm phí thực tế.
7. Đối soát request có usage với dashboard/billing API của provider, đặc biệt stream bị ngắt, timeout và các request có kết quả không xác định.

Ưu tiên triển khai có thể bắt đầu từ chat OpenAI, Claude, Gemini, DeepSeek, Muse và OpenRouter; tiếp theo embedding và ảnh; audio và Decision cần adapter hoặc contract riêng như các mục trên.

## 9. Giải pháp hỗ trợ nhiều model và tính chi phí theo tính năng

### 9.1. Những phần basecode đã có thể tái sử dụng

| Thành phần hiện có | Vai trò trong giải pháp |
| --- | --- |
| [providerSdkFactories](../../packages/ai/src/core/factory.ts) và [factory.ts](../../packages/ai/src/server/factory.ts) | Điểm tạo provider/model tập trung; bổ sung thu usage cho nhóm API thay vì từng model |
| [runtime-integration.ts](../../packages/ai/src/server/runtime-integration.ts) | Xác định workspace, nguồn key và grant thực tế để gắn chi phí đúng bên |
| [platform-ai-catalog.ts](../../packages/database/src/partials/platform-ai-catalog.ts) | Catalog model/capability đang hỗ trợ; tiếp tục dùng cho lựa chọn và allowlist |
| [PlatformAiModelPolicy](../../packages/database/src/schema/platform-ai-model-policy.ts) | Quyền dùng model và mức trừ bot messages hiện tại; chưa phải bảng giá vốn provider |
| [PlatformCallMetadata](../../packages/business/src/ai-platform-credential/types.ts) | Đã có model/capability; cần thêm context attribution qua contract usage phù hợp |
| [quota-enforcement](../../packages/business/src/quota-enforcement/service.ts) | Tái sử dụng phân cấp owner/pool và snapshot chu kỳ quota khi thiết kế settlement |

SDK đang cài có `wrapLanguageModel`, `wrapEmbeddingModel`, `wrapImageModel` và lifecycle telemetry. Đây là các điểm mở rộng có thể dùng cho lớp thu usage; phải kiểm chứng callback/error/abort với đúng phiên bản SDK trước khi dùng làm nguồn billing.

`wrapProvider` hiện trả interface provider chuẩn và không giữ nguyên mọi callable shortcut như `provider(modelId)`, `.embedding()` hay `.speech()`. Vì vậy cần tích hợp qua các accessor model có type rõ ràng; thay trực tiếp bằng wrapper này sẽ không tự bao phủ được mọi caller hiện tại. Các caller lấy provider instance ở `createReplyModel`, audio và embedding cũng cần đi qua accessor được instrument.

### 9.2. Bốn phần có trách nhiệm riêng

```text
Tính năng + operation context
  → model/adapter được instrument
  → usage chuẩn hóa từng attempt
  → cost service + phiên bản giá
  → báo cáo chi phí
  → billing policy + quota settlement khi bật thu theo usage
```

1. **Thu usage:** code theo nhóm API/protocol: chat, embedding, image, audio, segmentation và Decision. Model mới dùng cùng protocol và các đơn vị đã hỗ trợ chỉ cần dữ liệu catalog/giá; đơn vị tính hoặc protocol mới cần adapter và test mới.
2. **Tính giá vốn:** một engine dùng quantity và rule có kiểu, không đặt công thức trong từng handler tính năng. Các đơn vị gồm input thường/cache read/cache write theo TTL, output, modality, ảnh, thời lượng, ký tự và tool request khi có áp dụng. Không suy mọi token thiếu thành 0.
3. **Phân bổ theo tính năng:** truyền `workspaceId`, `operationId`, `parentOperationId`, `originFeature`, `component`, `attemptId`, model yêu cầu và model thực tế khi xác định được. Context là dữ liệu mỗi operation, không phải biến global có thể bị lẫn giữa hai workspace.
4. **Thu phí khách hàng:** lưu policy riêng với giá vốn: cố định như hiện tại, pass-through hoặc markup khi được bật. Theo dõi `providerCost` và `customerCharge` độc lập; việc đo được cost không tự phát sinh một lần trừ quota nữa.

Ví dụ AI Agent có ba lượt gọi chat, một embedding tìm tài liệu và một lượt tóm tắt: tất cả cùng `originFeature = aiAgent`, các `component` tương ứng là `reply`, `knowledgeSearch`, `summarization`. Tổng của operation bằng tổng các attempt lá; không cộng thêm một dòng tổng như một khoản phí mới. Cùng engine cũng nhóm được chi phí dịch Inbox hoặc viết bài theo `originFeature` khác, không cần bảng giá model × tính năng.

### 9.3. Bảng giá có phiên bản và nguồn rõ ràng

Giá provider có thể đổi theo thời điểm. Ví dụ [Gemini 3.8 Flash pricing](https://ai.google.dev/gemini-api/docs/pricing#gemini-3.8-flash) đang công bố mức áp dụng đến 31/12/2026 và mức từ 01/01/2027; [DeepSeek pricing](https://api-docs.deepseek.com/quick_start/pricing/) có peak/off-peak. Do đó thời điểm hiệu lực và điều kiện lịch/khung giờ cũng là dữ liệu của rule.

Mỗi bản giá đề xuất giữ:

```text
provider + endpoint/product + canonicalModel + capability
+ unit + currency + rate + rateDenominator
+ điều kiện (service tier, context tier, modality, size/quality, TTL, lịch...)
+ effectiveFrom/effectiveTo + observedAt + source + version
```

Các điều kiện phải có schema Zod và matcher được hỗ trợ; không dùng một object JSON tùy ý để ngầm khẳng định engine hiểu mọi loại giá. Rule chồng lặp hoặc không khớp phải báo chưa định giá.

Tại mỗi attempt, ghi thời điểm request, rule/version và các tham số quyết định giá. Giá mới tạo phiên bản mới; request lịch sử giữ phép tính cũ. Nếu phát hiện áp sai giá, tạo correction có dấu vết, không âm thầm thay hóa đơn cũ. Với request sát thời điểm đổi giá, dùng mốc provider quy định; khi chưa rõ, đánh dấu cần đối soát thay vì cam kết tuyệt đối.

Nguồn đồng bộ giá:

- **Cost trong response:** ưu tiên ghi nhận khi provider trả đúng tổng tiền/credit cho phạm vi request, chẳng hạn [OpenRouter usage cost](https://openrouter.ai/docs/cookbook/administration/usage-accounting).
- **Catalog chính thức có giá:** xây source adapter và cập nhật định kỳ vào bản giá mới. [OpenRouter Models API](https://openrouter.ai/docs/api/api-reference/models/list-all-models-and-their-properties) có pricing; nguồn này áp cho đường OpenRouter, không tự thay thế giá gọi trực tiếp Anthropic/OpenAI.
- **Nguồn còn lại:** import bảng giá chính thức có ngày hiệu lực, lưu nguồn và bản diff để kiểm tra. Đồng bộ theo lịch là hỗ trợ vận hành, không bảo đảm phát hiện mọi thay đổi ngay khi provider áp dụng.

`observedAt` là lúc hệ thống thấy giá, khác `effectiveFrom` là lúc giá thực sự áp dụng. Chưa có rule tin cậy thì giữ usage với `costStatus = unpriced`, không lấy giá model gần giống. Model có trong catalog không tự được bật thu phí theo usage; cần đủ meter, rule giá hoặc reported cost và điều kiện quota.

Giá và cost nên dùng decimal hoặc số nguyên có scale đủ nhỏ, tránh float và tránh làm tròn lên mỗi request nhỏ. Giữ currency, tỷ giá/phiên bản quy đổi khi có; không trộn cost USD với bot messages trong cùng một cột.

### 9.4. Hiệu năng và độ tin cậy của số liệu

[Runbook hiện tại](./ai-platform-providers.md#ai-surcharge) nêu rõ ledger từng call đã bị bỏ vì tăng không giới hạn và khóa nóng owner pool. [usage-breakdown.ts](../../packages/business/src/ai-platform-credential/usage-breakdown.ts) cho phép mất hoặc lặp một khoảng flush. Thêm token vào hash đó có thể phục vụ quan sát, nhưng không biến nó thành bằng chứng tiền chính xác.

Hai giai đoạn có yêu cầu khác nhau:

| Giai đoạn | Lưu trữ phù hợp | Mức cam kết |
| --- | --- | --- |
| Quan sát giá vốn | Dùng aggregation hiện tại có thêm feature/version/status; nếu vẫn best effort thì phải ghi rõ | Ước tính vận hành, tìm model/tính năng tốn tiền |
| Thu tiền theo usage | Bằng chứng attempt tối thiểu có ID ổn định, ghi bền, dedupe và settlement có thể replay; tổng ngày là dữ liệu dẫn xuất | Chốt phí theo phần đã xác nhận, tách unknown để đối soát |

Phương án thu tiền cần thiết kế dung lượng trước: payload nhỏ chỉ chứa billing metadata, partition/retention có giới hạn, index phục vụ truy vấn tenant và xử lý theo batch khi phù hợp. Không đưa lại transaction giữ khóa quota owner suốt request AI. Nếu dùng event stream làm buffer thì phải xác định durability, acknowledgment, retention và recovery; stream Redis hiện có không mặc nhiên bảo đảm không mất tiền.

Mất kết nối sau khi provider đã xử lý hoặc process chết trước khi ghi usage vẫn có thể không biết phí thật. Phải giữ trạng thái `unknown` và tìm bằng chứng provider; nếu provider không cung cấp thì không thể tuyên bố số liệu chính xác tuyệt đối. Lỗi ghi usage không được làm SDK tưởng là lỗi provider rồi gọi lại một request đã phát sinh phí.

`UserQuota` hiện dùng số nguyên bot messages. Nếu sản phẩm chuyển sang credit tiền, mở rộng metric qua `UserQuotaService`, không thêm một bảng số dư cạnh tranh. Cần idempotency cho settlement, snapshot đúng chu kỳ và giữ `chargeModeFor`: key ChatbotX, key reseller và BYOK có bên chịu phí khác nhau. Phí gửi tin hiện tại cũng là khoản riêng với cost AI.

### 9.5. Vị trí code đề xuất khi triển khai

Các đường dẫn mới dưới đây là thiết kế, chưa được tạo:

```text
packages/ai/src/server/metering/
  context.ts                 contract attribution cho operation/attempt
  language-model.ts          usage chat generate/stream
  embedding-model.ts         usage embedding
  image-model.ts             usage ảnh
  provider-usage.ts          parse chi tiết billing của từng provider
packages/business/src/ai-cost/
  pricing-service.ts         chọn rule/version, tính giá vốn
  usage-service.ts           lưu/đọc usage và trạng thái định giá
packages/database/src/schema/
  ai-price-version.ts        lịch sử rule giá
packages/database/src/repositories/ai-cost/
  repository.ts              data access qua service
apps/builder/src/features/ai-cost/api/public.ts
                             báo cáo usage/cost cùng service với UI
apps/worker/src/schedule/handlers/sync-ai-prices.ts
                             đồng bộ nguồn giá đã hỗ trợ
```

Sửa các factory chung và đường Muse transcription/SAM/Decision đã liệt kê, cùng các caller để truyền context tính năng. Import qua exports của `@chatbotx.io/ai` và `@chatbotx.io/business`; business không import ngược ai. Giữ phần metering dùng trong builder không phụ thuộc Node-only runtime. Chưa chốt schema attempt/settlement trước khi hoàn thành tính dung lượng và chiến lược durability ở mục trên.

Khi triển khai còn cần worker contract trong `packages/worker-config`, lịch chạy và retry/idempotency; API báo cáo phải scope workspace/owner đúng quyền, Zod validation và CLI/MCP docs. Nếu thêm dữ liệu workspace thì audit purge/index/retention, migration chỉ sinh và review SQL, không tự áp dụng.

### 9.6. Thứ tự triển khai đề xuất

1. Thu usage chat/embedding và attribution cho toàn bộ đường gọi, kể cả key riêng và model không trừ surcharge. Bật quan sát, giữ cơ chế thu cố định hiện tại.
2. Thêm bảng giá version, price-source adapters và cost status; đối chiếu provider dashboard. Model chưa đủ dữ liệu giữ `unpriced`/`unknown`.
3. Hoàn thiện adapter ảnh/audio/SAM/Decision theo đơn vị thực tế, không gán công thức token chung.
4. Chỉ chuyển từng nhóm đã đủ bằng chứng sang thu theo usage sau khi có journal/settlement bền, đơn vị credit, quy tắc làm tròn và đối soát. Cùng một attempt chỉ có một chế độ customer charge.

Các kiểm thử bắt buộc trước bước 4: stream kết thúc/abort, output sai schema nhưng có usage, tool loop nhiều bước, fallback nhiều model, retry cùng operation nhưng attempt mới, sự kiện bị giao lặp, giá đổi tại ranh giới thời gian, model alias, unknown price, rollover chu kỳ quota và key reseller. Kiểm tra coverage đường gọi để một handler mới không thể dùng model chưa instrument mà âm thầm bỏ usage.
