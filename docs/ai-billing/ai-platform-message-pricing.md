# Platform AI message pricing

> **Lưu ý (cập nhật 2026-12-02):** số trừ cho mỗi model do **admin tự nhập** trong form sửa key của provider (cùng chỗ nhập API key) (code không có bảng giá cố định). Tài liệu này chỉ là **gợi ý** tại thời điểm viết. Catalog OpenAI đã đổi (đã gỡ `gpt-5`, `gpt-5-mini/nano/pro`, `gpt-4`, `gpt-4-turbo`, `gpt-4.1-nano`, `o4-mini`, `gpt-image-1*`; đã thêm GPT-6.x/5.6, `gpt-image-2.6-*`, `gpt-transcribe`), nên các dòng của model đã gỡ đã bị xóa. Các model mới **chưa có giá/số trừ gợi ý** trong tài liệu này.

## Mục tiêu

Tài liệu này quy định cách trừ **AI messages** khi workspace dùng API key của platform. Người dùng chỉ thấy số nguyên AI messages; hệ thống có thể dùng token và các đơn vị của provider để tính số message phải trừ.

Phạm vi chỉ là platform key. Khi workspace dùng key riêng (BYOK), platform không trừ AI messages.

## Khái niệm

- **AI message** là đơn vị usage của sản phẩm, không phải một inbound hay outbound inbox message.
- **AI operation** là một thao tác hoàn chỉnh mà người dùng hoặc automation kích hoạt, ví dụ một AI Agent reply, một lần chạy AI flow step, một Router evaluation, hoặc một AI File reindex job.
- **Price book** là bảng cấu hình versioned theo provider, model, capability và thời điểm hiệu lực. Nó lưu hệ số quy đổi; không hard-code giá provider trong runtime.

Một inbox message có thể tạo ra nhiều AI operation. Ngược lại, một AI Agent operation có thể gọi model nhiều lần do tool-loop, retry hoặc fallback.

## Công thức tính cho text model

Với mỗi lần model gọi provider, tính usage thô:

```text
rawMessages =
  inputTokens / 1,000 × inputMessagesPer1K
  + outputTokens / 1,000 × outputMessagesPer1K
  + cachedInputTokens / 1,000 × cachedInputMessagesPer1K
  + reasoningTokens / 1,000 × reasoningMessagesPer1K
```

Nếu provider không trả riêng `reasoningTokens`, chúng được tính trong `outputTokens`. Nếu provider không trả cached-token usage, dùng input rate thông thường.

Mỗi model có `inputMessagesPer1K` và `outputMessagesPer1K` riêng. Các hệ số dưới đây là price book khởi tạo đề xuất, không phải giá API công khai của provider.

## Quy tắc làm tròn

Không trừ phần lẻ cho người dùng. Cộng toàn bộ `rawMessages` trong cùng một AI operation rồi làm tròn lên đúng một lần:

```text
chargedMessages = ceil(sum(rawMessages của AI operation))
```

- Một operation đã gọi provider và có usage dương luôn trừ ít nhất 1 AI message.
- Request bị chặn trước khi gửi tới provider trừ 0.
- Provider thất bại trước khi tiêu usage trừ 0; nếu upstream đã nhận request nhưng chưa xác định usage, giữ trạng thái `unknown` để đối soát.
- Không làm tròn từng HTTP call hoặc từng RAG chunk. Việc đó sẽ tính quá cao cho Agent tool-loop và AI File indexing.
- Hệ thống reserve số nguyên trước khi gọi provider, sau đó settle theo `chargedMessages` lúc operation hoàn tất.

## Quy đổi text model

`Ví dụ chuẩn` trong bảng là một request có 1K input và 500 output tokens.

| Provider | Nhóm rẻ | Nhóm tiêu chuẩn | Nhóm premium |
|---|---|---|---|
| OpenAI | `gpt-5.4-nano`, `gpt-4o-mini` — input `0.15`, output `0.75`; ví dụ chuẩn `0.53` | `gpt-5.4-mini`, `gpt-4.1-mini`, `gpt-4.1`, `gpt-4o` — input `0.75`, output `3.75`; ví dụ chuẩn `2.63` | `gpt-5.4-pro`, `gpt-5.2-pro`, `gpt-6-astra` — input `5`, output `25`; ví dụ chuẩn `17.5` |
| Gemini | `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite` — input `0.15`, output `0.75`; ví dụ chuẩn `0.53` | `gemini-3.5-flash`, `gemini-3.6-flash`, `gemini-3.7-flash`, `gemini-3.8-flash` — input `0.25`, output `1.25`; ví dụ chuẩn `0.88` | `gemini-3.1-pro-preview` — input `1`, output `5`; ví dụ chuẩn `3.5` |
| Claude | `claude-haiku-4.5` — input `0.35`, output `1.75`; ví dụ chuẩn `1.23` | `claude-sonnet-4.5`, `claude-sonnet-4.6`, `claude-sonnet-5` — input `1`, output `5`; ví dụ chuẩn `3.5` | `claude-opus-4.6`, `claude-opus-4.8`, `claude-opus-5.5` — input `1.75`, output `8.75`; ví dụ chuẩn `6.13` |
| DeepSeek | `deepseek-flash` — input `0.10`, output `0.40`; ví dụ chuẩn `0.30` | `deepseek-v4-pro` — input `0.35`, output `1.50`; ví dụ chuẩn `1.10` | Chưa bật platform key ở giai đoạn đầu |
| OpenRouter | `deepseek/deepseek-flash`, `google/gemini-3.5-flash-lite`, `meta-llama/llama-4-scout` — input `0.15`, output `0.75`; ví dụ chuẩn `0.53` | `google/gemini-3.8-flash`, `openai/gpt-5.4-mini`, `anthropic/claude-haiku-4.5`, `mistralai/mistral-medium-3-5` — input `0.75`, output `3.75`; ví dụ chuẩn `2.63` | `anthropic/claude-opus-*`, `openai/gpt-*-pro`, `x-ai/grok-*`, `qwen/*-max` — input `2–5`, output `10–25`; ví dụ chuẩn `7–17.5` |
| Muse | Không public platform key cho tới khi có bảng giá upstream ổn định | `muse-spark-1.2`, `muse-spark-1.3` chỉ được bật sau khi có rate riêng | `muse-wonder-1.0` chưa bật platform key |

OpenRouter phải có rate theo đúng `model`, không dùng một rate chung theo provider vì giá phụ thuộc model upstream và routing.

## AI Router

AI Router là Decision API, không phải lúc nào cũng trả token usage đáng tin cậy. Vì vậy dùng mức cố định trên mỗi evaluation, cấu hình theo provider kind và model tier.

| Router provider | Nhóm rẻ | Nhóm tiêu chuẩn | Nhóm premium |
|---|---:|---:|---:|
| TypeSafe Direct | 1 message / evaluation | 3 messages / evaluation | 8 messages / evaluation |
| OpenRouter Decision | 1 message / evaluation | 3 messages / evaluation | 8 messages / evaluation |

Quy tắc này áp dụng cho Global Router, flow step `evaluate-decision`, và comment moderation. Nếu một Router provider bắt đầu trả token usage đáng tin cậy, chuyển model đó sang price book token-based thay vì fixed rate.

## Image, audio và embedding

Các capability không có đơn vị token hoặc không có usage token đáng tin cậy vẫn trừ AI messages theo đơn vị upstream.

| Capability | Nhóm rẻ | Nhóm tiêu chuẩn | Nhóm premium | Phạm vi làm tròn |
|---|---:|---:|---:|---|
| Generate hoặc edit image | 10 / ảnh | 30 / ảnh | 60 / ảnh | Mỗi ảnh output |
| Image segmentation | 5 / ảnh | — | — | Mỗi ảnh |
| Speech-to-text | 1 / phút audio | 2 / phút audio | 4 / phút audio | Mỗi audio hoặc call recording |
| Text-to-speech | 0.25 / 1K ký tự | 0.5 / 1K ký tự | 1 / 1K ký tự | Mỗi audio output |
| Embedding / RAG indexing | 0.05 / 1K tokens | — | — | Toàn bộ file hoặc reindex job |

Sau khi cộng usage của phạm vi làm tròn, áp dụng `ceil()` như text model. Ví dụ một file có 45K embedding tokens sẽ tốn `45 × 0.05 = 2.25`, nên trừ 3 AI messages; không phải trừ 1 message cho từng chunk.

## Ví dụ

### AI Agent trả lời với Claude Sonnet

```text
Input: 2,200 tokens
Output: 700 tokens

raw = 2.2 × 1 + 0.7 × 5 = 5.7
charged = ceil(5.7) = 6 AI messages
```

### AI Agent tool-loop dùng hai model

```text
Call 1, Gemini Flash:
1,200 input × 0.25 / 1K + 300 output × 1.25 / 1K = 0.675

Call 2, Claude Sonnet:
1,500 input × 1 / 1K + 500 output × 5 / 1K = 4

Một Agent reply:
raw total = 4.675
charged = ceil(4.675) = 5 AI messages
```

Không làm tròn từng call: `ceil(0.675) + ceil(4)` cũng ra 5 trong ví dụ này, nhưng sẽ tính quá cao khi Agent có nhiều call nhỏ.

### AI Flow Step dùng DeepSeek Flash

```text
Input: 600 tokens
Output: 400 tokens

raw = 0.6 × 0.10 + 0.4 × 0.40 = 0.22
charged = ceil(0.22) = 1 AI message
```

### AI Router Global Router

```text
Model được xếp nhóm tiêu chuẩn
charged = 3 AI messages cho một evaluation
```

## Phạm vi của một AI operation

| Tính năng | Một operation là |
|---|---|
| AI Agent | Toàn bộ một lượt trả lời cho một inbound message |
| AI Flow Step | Một lần thực thi step |
| Global Router | Một lần đánh giá inbound message |
| `evaluate-decision` | Một lần thực thi flow step |
| Comment moderation | Một comment được đánh giá |
| Translation | Một lượt dịch inbound hoặc outbound |
| Summary | Một lần tạo summary |
| AI File / RAG indexing | Một file hoặc một reindex job |
| Image | Một ảnh output |
| Speech-to-text | Một file audio hoặc call recording |
| Text-to-speech | Một audio output |

## Yêu cầu dữ liệu và vận hành

Mỗi usage event cần lưu tối thiểu `operationId`, `invocationId`, workspace, owner, provider, model, capability, input/output/cached/reasoning tokens, raw usage, số AI messages đã reserve và số đã settle, outcome, cùng `priceBookVersion`.

Price book phải có `effectiveFrom` và không sửa ngược rate đã dùng. Thay đổi giá provider chỉ tạo version mới; usage lịch sử luôn giữ đúng rate tại lúc gọi.

Tham khảo giá provider để cập nhật price book: [OpenAI](https://platform.openai.com/pricing), [Gemini](https://ai.google.dev/gemini-api/docs/pricing), [Claude](https://platform.claude.com/docs/en/about-claude/pricing), [DeepSeek](https://api-docs.deepseek.com/quick_start/pricing/), [OpenRouter](https://openrouter.ai/pricing).
