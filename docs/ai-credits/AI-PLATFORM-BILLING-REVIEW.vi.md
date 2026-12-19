# Rà soát AI Platform và tính phí 4 provider

Ngày đối chiếu 19/12/2026 · Phạm vi 14 model gợi ý trong [suggested-models.ts](../../packages/business/src/ai-platform/suggested-models.ts), luồng admin/reseller, workspace, worker và credit. Đơn giá công khai Standard, USD/triệu token trừ khi ghi rõ. Giá bán thực tế do admin lưu và markup của tenant quyết định.

## Change Summary

**Thêm giá theo phút có phạm vi vừa.** Có thể giữ hai ô Input/Output cho token và dùng một ô USD/phút cho GPT Transcribe. Tận dụng SDK đã trả thời lượng, JSONB đã lưu cấu hình, cách tính markup và sổ quota hiện hữu. Phần cần đồng bộ là kiểu giá, cách đọc usage, báo giá, API và hiển thị. Ưu tiên xử lý hai đường tính thiếu của Gemini trước khi mở bán.

Đã chạy parser OpenAI với Markdown chính thức và chạy getPrices cho 3 provider còn lại với catalog gợi ý trong bộ nhớ và bản JSON models.dev tải cùng ngày. DB dev chatbotx tại thời điểm đọc, phạm vi root, có 7 mục OpenAI, provider chưa active, cả models và disabledModels đều rỗng. Ba provider kia được kiểm tra theo danh sách gợi ý. Đây là kiểm tra code và dữ liệu công khai, chưa đối soát hóa đơn hoặc gọi suy luận trả phí. Các model tự thêm cần kiểm tra theo mã thực gửi.

### Đối chiếu từng model

| Model | Gợi ý hiện tại I / O | Mức chuẩn và đánh giá |
|---|---:|---|
| gpt-5.4-mini | 0.75 / 4.50 | Khớp giá thường. Input cache 0.075. |
| gpt-5.4 | 2.50 / 15 | Khớp ngữ cảnh ngắn. Bảng có mốc 272K và mức dài 5 / 22.50. UI gắn cờ, runtime dùng một cặp giá. |
| gpt-5.4-nano | 0.20 / 1.25 | Khớp giá thường. Input cache 0.02. |
| gpt-image-2.6-sunburst | 8 / 30 | Đúng chính sách input chung. Provider tính text 5, ảnh 8, output ảnh 30. |
| gpt-image-2.6-flare | 8 / 30 | Cùng chính sách Sunburst. Chênh thêm 0.003 USD mỗi 1.000 token text thường trước markup. |
| gpt-transcribe | Chỉ tham khảo | 0.0045 USD/phút. Parser đọc được perMinute, pricing trả null, Apply bị khóa. |
| text-embedding-ada-002 | 0.10 / — | Đúng giá input. SDK OpenAI chuyển prompt_tokens sang usage.tokens. |
| gemini-3.5-flash | 1.50 / 9 | Google tự chuyển sang 3.6 Flash. Giá niêm yết 3.6 là 0.75 / 3.75 đến hết 31/12/2026, 1.50 / 7.50 từ 01/01/2027. Kiểm tra SKU thực tính cho alias trước khi đổi giá đã lưu. |
| gemini-3.5-flash-lite | 0.30 / 2.50 | Khớp Standard, bao gồm thinking trong output, cache read 0.03. |
| gemini-3.1-flash-image | 0.50 / 3 | **Sai cho output ảnh**. Google tính 0.50 cho input text/ảnh, 3 cho text/thinking và 60 cho ảnh. |
| gemini-embedding-001 | 0.15 / — | Đơn giá đúng. SDK đang dùng bỏ trống usage cả single và batch, dẫn tới 0 credit. |
| claude-sonnet-4-6 | 3 / 15 | Khớp thường. Cache đọc 0.30, ghi 5 phút 3.75, ghi 1 giờ 6. |
| claude-haiku-4-5-20251001 | 1 / 5 | Khớp thường. Cache đọc 0.10, ghi 5 phút 1.25, ghi 1 giờ 2. |
| deepseek-flash | 0.15 / 0.60 | Chỉ khớp cache miss ngoài cao điểm. Cao điểm 0.30 / 1.20. Cache hit lần lượt 0.003 và 0.006. |

Nguồn đối chiếu [OpenAI pricing](https://developers.openai.com/api/docs/pricing), [GPT Transcribe](https://developers.openai.com/api/docs/models/gpt-transcribe), [Google pricing](https://ai.google.dev/gemini-api/docs/pricing), [Gemini 3.5 Flash](https://aistudio.google.com/docs/models/gemini-3.5-flash), [Anthropic](https://platform.claude.com/docs/en/about-claude/pricing), [DeepSeek](https://api-docs.deepseek.com/quick_start/pricing), [models.dev](https://models.dev/api.json?type=all). Các mức này có thể thay đổi. Không áp dụng bảng Batch, Flex, Fast hay chiết khấu riêng cho bảng trên.

### Luồng tính hiện tại

1. Admin chọn model, lấy giá, Apply vào bản nháp rồi Save models. Giá được lưu theo chủ key và provider. Chỉ models đã bật được dùng khi chạy. [credential-service.ts](../../packages/business/src/ai-platform/credential-service.ts#L323)
2. Workspace dùng provider active của tenant. Root tính phí, reseller sở hữu cả key và workspace được miễn credit nhưng vẫn ghi cost. Embedding ưu tiên key riêng của workspace. [runtime.ts](../../packages/business/src/ai-platform/runtime.ts#L120) · [workspace-service.ts](../../packages/business/src/ai-platform/workspace-service.ts#L204)
3. Quota được kiểm tra một lần mỗi run. Mỗi lần provider thành công được tính riêng. Stream thu tại finish thành công. Giá token = (input × giá I + output × giá O) / 1.000.000 USD. Embedding chỉ tính input. Giá perCall cố định cho mỗi lần gọi SDK. [middleware.ts](../../packages/ai/src/server/platform/middleware.ts#L75)
4. Credit = ceil(USD × (1 + markupBps/10.000) × 1.000.000) / 1.000. Nội bộ dùng bigint, làm tròn lên một lần đến 0.001 credit mỗi call. Ví dụ 1.000 input + 200 output GPT-5.4 Mini có cost 0.00165 USD, markup 30% thu 2.145 credit. Giá theo triệu token hoặc theo lần trên UI là đơn giá, có thể lệch mức làm tròn lúc tính từng call. [pricing.ts](../../packages/business/src/ai-platform/pricing.ts#L62)

## Critical Issues (must fix)

**P0 · Gemini Image.** Tôi đã cho phép áp dụng cost.output của models.dev khi type là image. Trường này bằng 3 ở model đang gợi ý. SDK Google trả tổng output gồm cả thinking. Với ví dụ chỉ xét 747 token ảnh 0.5K, hàm hiện tại cho 0.002241 USD thay vì 0.044820 USD. Markup 30% thu 2.914 thay vì 58.266 credit. Hệ số 20 chỉ áp dụng cho phần ảnh. Tạm khóa gợi ý thiếu đơn giá ảnh, rà giá đã lưu, yêu cầu admin xác nhận lại. Đọc số token từng loại trước khi tính 60 cho ảnh và 3 cho phần còn lại. Khi chỉ có tổng, đánh dấu ước tính hoặc dùng giá theo lần đã xác nhận cho kích thước cố định. Áp 60 cho cả thinking có thể thu thừa. [price-suggestion-service.ts](../../packages/business/src/ai-platform/price-suggestion-service.ts#L130) · [image.ts](../../packages/ai/src/server/platform/image.ts#L34)

**P0 · Gemini Embedding.** Adapter cài trong @ai-sdk/google/src/google-embedding-model.ts dòng 156 và 199 trả usage undefined. Middleware lấy result.usage?.tokens. Thử costPicoUsd với giá 150.000 micro-USD/triệu và usage rỗng cho cost 0, usageMissing=true. Ví dụ 10.000 input đáng lẽ thu 1.950 credit với markup 30%. Kiểm tra metadata gốc bằng fixture single/batch, sau đó dùng bộ đếm tương thích được kiểm chứng cho model nếu thiếu. Nếu chưa đo được thì chặn bật mới cho lượt trả phí, cảnh báo cấu hình hiện hữu và cho phép đường miễn phí theo chính sách. Không tự đổi sang giá mỗi call vì batch có kích thước biến động. [embedding.ts](../../packages/ai/src/server/platform/embedding.ts#L58) · [pricing.ts](../../packages/business/src/ai-platform/pricing.ts#L73)

## Logic & Behavior Issues

- **P1 · GPT Transcribe.** Hiện chỉ hỗ trợ token, embedding, perCall. Nhập 0.0045 vào ô theo lượt sẽ thu 5.850 credit ở markup 30% cho cả 30 giây lẫn 5 phút. Chỉ chuyển sang đơn vị phút nếu admin áp dụng giá mới. [openai-price-source.ts](../../packages/business/src/ai-platform/openai-price-source.ts#L185)
- **P1 · Giá có điều kiện.** DeepSeek có hai khung cao điểm 01–04 và 06–10 UTC thứ Hai đến thứ Sáu, trừ ngày lễ Trung Quốc. Với 1.000 input cache miss và 200 output, giá gợi ý thu 0.351 credit sau markup 30%, cao điểm cần 0.702. GPT-5.4 có bậc ngữ cảnh. Claude có cache write đắt hơn input thường và cache read rẻ hơn. Chỉ đọc total sẽ làm mất phân loại. Nên ghi nhận cache read/write, độ dài prompt, thời điểm và SKU. Trừ phần cache khỏi tổng trước khi áp đơn giá riêng. [middleware.ts](../../packages/ai/src/server/platform/middleware.ts#L26)
- **P1 · Mã model.** Lookup dùng providerModel, runtime còn chuẩn hóa alias. Ví dụ gemini-2.5-flash-lite chuyển thành gemini-3.5-flash rồi provider định tuyến tiếp. Dùng chung hàm chuẩn hóa thuần cho báo giá và runtime. Ghi mã trả về khi có, ngày hiệu lực và yêu cầu xác nhận giá khi đổi key. [factory.ts](../../packages/ai/src/server/factory.ts#L139)
- **P1 · Điều kiện lưu.** Save kiểm tra embedding nhưng chấp nhận các giá token/perCall còn lại. OpenAI TTS bị chặn khi chạy nếu giá token, trong khi speech-to-text tính theo thời lượng có thể nhận giá token sai qua payload. Dùng cùng quy tắc model + khả năng đo usage cho Save, Suggest và runtime. Các model speech-to-text hỗ trợ token dùng chung giá audio input cho text + audio và giá text output riêng. [credential-service.ts](../../packages/business/src/ai-platform/credential-service.ts#L423) · [speech.ts](../../packages/ai/src/server/platform/speech.ts#L101)

## Convention Violations

- Giá được lấy qua fetch trực tiếp. Khi chuẩn hóa theo quy ước HTTP của repo, giữ URL cố định, chặn redirect, timeout 15 giây, giới hạn 16 MiB và kiểm tra schema đầu vào. [price-suggestion-service.ts](../../packages/business/src/ai-platform/price-suggestion-service.ts#L99)

## Library & Reuse Violations

- Đã có priceToMicroUsd, schema giá, hàm hiển thị credit và parser perMinute. Tái sử dụng chúng. Chia sẻ một bảng quy tắc đơn vị theo provider, mã model và capability giữa báo giá, kiểm tra lưu và thực thi. Tách hàm thuần tránh kéo SDK server vào router Edge. [price-source-utils.ts](../../packages/business/src/ai-platform/price-source-utils.ts)

## Data Flow & Architecture Issues

- **P1 · Đối soát.** Cộng quota là UPDATE nguyên tử nhưng kết quả có thể undefined khi mất dòng quota, hiện service bỏ qua. Ghi daily là bước riêng có thể thất bại. Lỗi charge được log và vẫn trả kết quả AI. Kiểm tra số dòng cập nhật, tạo mã duy nhất cho mỗi lần gọi provider và lưu trạng thái tính phí. Khi cần retry, dedupe theo mã call trong cùng transaction với tăng quota. Không dùng duy nhất ID run vì một run có nhiều call. Daily có thể tổng hợp lại từ bản ghi này. [repository.ts](../../packages/database/src/repositories/user-quota/repository.ts#L50) · [credit-service.ts](../../packages/business/src/ai-platform/credit-service.ts#L108)
- **P1 · Kiểm soát ngân sách.** Nhiều run cùng thấy số dư dương có thể chi vượt hạn mức. Với ảnh hoặc audio dài, đặt giới hạn thời lượng/số ảnh và cân nhắc giữ trước credit nếu yêu cầu hạn mức cứng. Đo tần suất âm trước khi thêm reservation.
- **P2 · Báo cáo.** Daily cộng cost làm tròn lên từng call theo micro-USD và dùng giá admin. Cache, markup, input gộp và chi phí tool có thể khiến số này lệch hóa đơn. Gắn nhãn chi phí ước tính, ghi đơn vị usage, nguồn giá, phiên bản giá và usageMissing. Không coi trường thiếu là số 0 hợp lệ. [usage-service.ts](../../packages/business/src/ai-platform/usage-service.ts#L86)

## Performance Issues

- Lookup ba provider tải toàn bộ models.dev khoảng 7,18 MB/lần ở bản đã kiểm tra. Khi lượng truy cập tăng, có thể cache ngắn bản giá công khai và dùng chung lượt tải đang chạy. Ghép catalog, override và scope sau cache. Giữ thời điểm tải gốc. [price-suggestion-service.ts](../../packages/business/src/ai-platform/price-suggestion-service.ts#L97)

## Security Issues

- Trong luồng đã đọc, scope chủ key do server xác định, API workspace hiển thị giá bán, URL lấy giá cố định. Chưa thấy lỗi lộ key hoặc chọn nhầm tenant trong phạm vi kiểm tra này. Khi bổ sung đối soát chỉ lưu mã call, mã model, thời điểm và số đo tính phí, tránh lưu audio, prompt hoặc key.

## Suggestions (Fixes)

### Thêm perMinute cho GPT Transcribe

Phạm vi vừa, khoảng 12–16 file logic/UI tùy cách tách, cộng locale, test và schema sinh tự động nếu có. Luồng worker hiện chuyển model qua middleware trước khi trả transcript.text nên có thể thu usage tại đó. [speech-to-text.ts](../../apps/worker/src/heavy/handlers/speech-to-text.ts#L129)

| Bước | Thay đổi đề xuất |
|---|---|
| 1. Kiểu giá | Thêm nhánh perMinute với microUsdPerMinute nguyên, có trần, vào [platform-ai.ts](../../packages/database/src/partials/platform-ai.ts#L87). Giá 0.0045 USD/phút lưu 4500. models và disabledModels đã là [JSONB](../../packages/database/src/schema/platform-ai-credential.ts#L42). Chỉ cần migration mới nếu muốn thêm cột thời lượng hoặc sổ đối soát riêng. |
| 2. Đo usage | Trong [speech.ts](../../packages/ai/src/server/platform/speech.ts#L70) đọc usage.type=duration và usage.seconds, dự phòng durationInSeconds của SDK, chuẩn hóa durationMs. SDK OpenAI hiện ánh xạ tại openai-transcription-model.ts dòng 330–338. Kiểm tra số hữu hạn, đơn vị, giá trị âm và trường thiếu. Không cộng hai nguồn thời lượng. Nếu thiếu cả hai, ghi trạng thái cần đối soát, tránh thu tùy ý hoặc coi là miễn phí. |
| 3. Tính phí | Mở rộng kiểu usage trong [pricing.ts](../../packages/business/src/ai-platform/pricing.ts) và [middleware.ts](../../packages/ai/src/server/platform/middleware.ts). Với ms nguyên, milliCredit = ceil(durationMs × microUsdPerMinute × (10000 + markupBps) / (60000 × 10000)). Giữ tử và mẫu bigint đến bước cuối, tránh chia cắt phần dư trước markup. Báo cáo cost micro-USD làm tròn riêng. |
| 4. Suggest và Save | Trong [openai-price-source.ts](../../packages/business/src/ai-platform/openai-price-source.ts) ưu tiên giá token khi adapter thực sự báo token. Với gpt-transcribe cho phép perMinute. Giữ perCall cũ tới khi admin chọn đổi. Không tự động suy ra giá phút từ cột estimated của model tính token. Kiểm tra cả giá bật và giá tắt trong credential-service.ts. |
| 5. Admin | Sửa [price-preview.ts](../../apps/builder/src/features/ai-platform/lib/price-preview.ts), [price-suggestions-dialog.tsx](../../apps/builder/src/features/ai-platform/components/providers/price-suggestions-dialog.tsx), [model-pricing-table.tsx](../../apps/builder/src/features/ai-platform/components/providers/model-pricing-table.tsx). Hiển thị USD/phút, ví dụ 60 giây, cho phép Check all. Hiển thị đơn vị từng dòng khi có nhiều kiểu trong một nhóm. |
| 6. Workspace | Thêm displayCreditPrice, kiểu credit/phút vào [schema/public.ts](../../apps/builder/src/features/ai-platform/schema/public.ts), [model-select](../../apps/builder/src/features/ai-platform/components/ai-platform-model-select.tsx), [integration-card](../../apps/builder/src/features/ai-platform/components/ai-platform-integration-card.tsx), bản dịch và xác minh client API/CLI/MCP. |
| 7. Thứ tự phát hành | Cập nhật các bên đọc trước gồm builder, worker và client. Sau đó mới cho ghi perMinute. [parseCredentialModels](../../packages/business/src/ai-platform/credential-service.ts#L76) hiện parse cả mảng, một kiểu lạ làm bản cũ trả danh sách rỗng. Khi rollback phải xử lý cấu hình mới trước. |

Ví dụ theo tỷ lệ thời lượng provider báo, chưa giả định quy tắc làm tròn của nhà cung cấp. Cần đối chiếu request ngắn và biên phút với usage thực.

| Thời lượng | USD trước markup | Credit 0% | Credit 30% |
|---|---:|---:|---:|
| 1 giây | 0.000075 | 0.075 | 0.098 |
| 30 giây | 0.00225 | 2.250 | 2.925 |
| 60 giây | 0.00450 | 4.500 | 5.850 |
| 5 phút | 0.02250 | 22.500 | 29.250 |

### Phương án tối ưu theo thứ tự

1. Khóa báo giá Gemini Image sai đơn vị, rà lại giá đã lưu và bổ sung kiểm tra số đo Gemini Embedding. Cảnh báo rõ cho model thiếu usage, model đổi đích và giá chỉ áp dụng một khung giờ.
2. Bổ sung perMinute cho GPT Transcribe. Giữ giao diện đơn giản, các ngoại lệ provider xử lý trong service. Giữ chính sách chung giá input cho Image và Speech mà admin đã chọn. Tách giá bán theo chính sách khỏi cost thực tế dùng đối soát.
3. Chuẩn hóa mã model, giá có hiệu lực theo thời gian, cache và bậc ngữ cảnh. Ưu tiên nguồn chính thức khi có nhiều đơn giá. Khi chưa xác minh được đúng đơn vị, chỉ hiển thị tham khảo. Thay model gợi ý đã deprecated sau khi kiểm thử đích, giữ ID ổn định của flow đã tạo.
4. Trước rollout có doanh thu, kiểm tra replay và đối soát. Test 0/1/30/59.9/60/61/300 giây, thiếu duration, đổi perCall sang perMinute, provider lỗi, miễn phí, nhiều call, worker cũ, quota mất giữa chừng, embedding single/batch, ảnh có thinking, cache hit/miss và biên giờ cao điểm. Đối chiếu mẫu usage với hóa đơn của từng provider.

## Verdict

**NEEDS FIXES** cho mục tiêu bám sát giá nhà cung cấp. Tận dụng engine hiện có, mở rộng đơn vị đo và kiểm tra độ tin cậy của dữ liệu trước khi tự áp giá.

Kiểm chứng ngày 19/12/2026 bằng Vitest chọn nhóm ai-platform của business (168) và builder (68), platform- của AI (63), tổng 299 test qua. Đã chạy trực tiếp costPicoUsd và toMilliCredits trên các tình huống ảnh, embedding thiếu usage và perCall. Các test hiện hành chưa bảo đảm giá nguồn đúng đơn vị. pnpm lint dừng tại 15 lỗi cấu hình skill có sẵn. Đợt rà soát này chỉ thêm báo cáo.
