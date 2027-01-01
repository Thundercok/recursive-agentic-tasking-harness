# Model local cho RAT trên Mac M1 16 GB

## Kết luận

RAT nên giữ giao diện model độc lập với nhà cung cấp. Qwen có thể là mốc so sánh nếu đã có trên máy, nhưng không phải điều kiện để chạy. Với máy này, ưu tiên thử **Gemma 4 E4B Heretic Q4** và **Nemotron 3.5 Bolt E4B Abliterated**. Thử **Gemma 4 12B Heretic Q4** nếu chất lượng việc khó chưa đủ và còn RAM. Đây là thứ tự thử dựa trên thông tin công bố, chưa phải kết quả đo trên máy.

Mục tiêu local là hỗ trợ Codex: tóm tắt log, lập gói bàn giao, phân loại kết quả và chọn bước đã định. Tác vụ cần sửa nhiều file hoặc suy luận khó vẫn nên được đánh giá bằng kết quả thực tế trước khi giao tự động. Night Flow không gọi model vẫn có thể chạy riêng với 0 token mô hình; Local Assist có token local và không dùng quota cloud nếu không gọi cloud.

## Phạm vi và bằng chứng

- Máy đã nhận diện: Apple M1, 16 GB RAM. Có CLI Ollama; truy vấn danh sách model qua dịch vụ không thực hiện được trong môi trường hiện tại. Chưa xác minh model nào thực sự đã tải, tốc độ, RAM đỉnh hoặc chất lượng trên máy.
- Dung lượng dưới đây là dung lượng gói do trang Ollama công bố, không phải RAM khi chạy. Ngữ cảnh, bộ nhớ đệm, runtime và ứng dụng khác đều dùng RAM.
- Nguồn gốc model lấy từ thẻ của nhà phát triển; bản sửa cộng đồng lấy từ trang của người đóng gói. Nhãn tools/thinking và kết quả do tác giả báo cáo cần kiểm chứng trên đúng phiên bản Ollama và RAT.
- “Uncensored” trong các bản này thường là giảm từ chối bằng tinh chỉnh hoặc abliteration. Không có bằng chứng bảo đảm không bao giờ từ chối; điểm đo trên một tập câu hỏi không chứng minh khả năng suy luận còn nguyên.

## So sánh

| Model | Gói và khả năng công bố | Vai trò và điểm cần kiểm tra |
| --- | --- | --- |
| Gemma 4 E4B Heretic | `igorls/gemma-4-E4B-it-heretic-GGUF:Q4_K_M`, 5,3 GB; trang gói ghi tools, thinking. Nền Gemma 4 có function calling và thinking. | Ưu tiên thử cho việc ngắn. Chưa có đo tốc độ hay tỷ lệ gọi công cụ của bản này trên M1. [Gói](https://ollama.com/igorls/gemma-4-E4B-it-heretic-GGUF/tags) · [Nền](https://huggingface.co/google/gemma-4-E4B-it) |
| Nemotron 3.5 Bolt E4B Abliterated | `mesakh123/nemotron-3.5-bolt-abliterated:e4b`, 6,3 GB; nền NVIDIA là Gemma 4 E4B được huấn luyện tiếp cho hội thoại và dùng công cụ. Tác giả gói báo tools và thinking hoạt động, vẫn có từ chối. | So sánh trực tiếp với E4B cho vòng nhiều bước. Đây không phải một họ kiến trúc độc lập với Gemma. Gói có projector, nên dung lượng gồm thành phần ngoài văn bản. [Gói](https://ollama.com/mesakh123/nemotron-3.5-bolt-abliterated:e4b) · [Nền](https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Bolt-E4B-BF16) |
| Gemma 4 12B Heretic | `igorls/gemma-4-12B-it-heretic-GGUF:Q4_K_M`, 7,4 GB; trang gói ghi tools, thinking. Tác giả báo 0/100 lần từ chối trên tập của họ, đồng thời khuyên tắt thinking cho câu trả lời trực tiếp. | Thử việc tổng hợp khó hơn nếu còn RAM. Điểm 0/100 không bảo đảm mọi tình huống; chế độ thinking có thể tiêu hết ngân sách đầu ra. [Gói và phương pháp](https://ollama.com/igorls/gemma-4-12B-it-heretic-GGUF) |
| GLM 4.6V Flash Abliterated | `alibilge/Huihui-GLM-4.6V-Flash-abliterated:q4_k_m`, 6,2 GB theo trang tag; nền Z.ai 9B. Bản cộng đồng chỉ sửa phần text. Nền có multimodal function calling. | Lựa chọn khác họ Gemma. Template của gói hiển thị `.Prompt`; chưa xác nhận native `tool_calls` qua Ollama, nên thử ở chế độ tóm tắt trước. [Gói](https://ollama.com/alibilge/Huihui-GLM-4.6V-Flash-abliterated:q4_k_m) · [Nền](https://huggingface.co/zai-org/GLM-4.6V-Flash) |
| Dolphin 3 Llama 8B Abliterated | `huihui_ai/dolphin3-abliterated:8b`, 4,9 GB Q4_K_M; nền Llama 3.1. Tác giả gọi bản abliteration là thử nghiệm. | Mốc gọn thuộc họ khác; có template nhận tools nhưng cần kiểm tra đầu ra `tool_calls` thực tế. Không có bằng chứng đây là model reasoning chuyên biệt. [Gói](https://ollama.com/huihui_ai/dolphin3-abliterated:8b) |
| Dolphin Mistral Nemo 12B | `CognitiveComputations/dolphin-mistral-nemo:12b`, 7,1 GB; tác giả nền nêu có khả năng function calling ban đầu. Là bản fine-tune Dolphin, không phải cùng phương pháp Heretic. | Đối chiếu khi muốn đa dạng họ model. Kiểm tra parser và vòng gọi công cụ của đúng gói trước khi dùng. [Gói](https://ollama.com/CognitiveComputations/dolphin-mistral-nemo:12b) · [Thẻ model](https://huggingface.co/dphn/dolphin-2.9.3-mistral-nemo-12b) |

### Các lựa chọn chưa ưu tiên

- **GLM 4.7 Flash:** bản Q4 chính thức 19 GB, 30B tổng và khoảng 3B hoạt động mỗi token. Số tham số hoạt động không phải dung lượng phải lưu; không phù hợp mục tiêu nhẹ trên máy 16 GB. Có gói nén cộng đồng nhỏ hơn nhưng cần đo riêng chất lượng và RAM. [Ollama](https://ollama.com/library/glm-4.7-flash)
- **GPT-OSS 20B Abliterated:** gói cộng đồng khoảng 13–14 GB, ít dư địa cho ứng dụng khác. Một bản công bố giảm từ chối từ 98/100 xuống 77/100 trên tập riêng của tác giả; không phù hợp ưu tiên hiện tại. [Kết quả tác giả](https://ollama.com/richardyoung/gpt-oss-20b-abliterated) · [Gói khác](https://ollama.com/huihui_ai/gpt-oss-abliterated:20b)
- **DeepSeek R1:** phải kiểm tra model gốc của từng bản. `deepseek-r1:8b` hiện trỏ tới bản Qwen 3, nên không dùng làm lựa chọn độc lập với Qwen. Có bản chính thức Distill Llama 8B, phù hợp tham khảo về reasoning, nhưng cần gói đúng nền và bằng chứng về tools/giảm từ chối. [Thẻ Ollama](https://ollama.com/library/deepseek-r1:8b) · [Thẻ Llama](https://huggingface.co/deepseek-ai/DeepSeek-R1-Distill-Llama-8B)

## Nối vào RAT

`rat/config.py` và một số giá trị mặc định đang dùng Qwen; điều này giải thích vì sao Qwen xuất hiện nhiều trong đề xuất. Không thể từ đó kết luận chỉ Qwen đã được tải. `RAT_LOCAL_MODEL` chọn model cho adapter; cần rà các giá trị mặc định và danh sách gợi ý nếu muốn bỏ phụ thuộc mặc định trên toàn giao diện.

`rat/tool_loop.py` gửi `/api/chat` với `tools`, đọc `message.tool_calls` và `message.content`, cộng `prompt_eval_count` với `eval_count`. Hiện caller không truyền `think`, không đọc `message.thinking` và không truyền giới hạn sinh/ngữ cảnh. Với model có reasoning, cần xác định cách truyền `think`, `num_ctx`, `num_predict` phù hợp; kiểm tra trường hợp chỉ có thinking mà chưa có content hoặc tool call. Hỗ trợ từng tùy chọn phụ thuộc model/runtime. [Ollama tool calling](https://docs.ollama.com/capabilities/tool-calling) · [Thinking](https://docs.ollama.com/capabilities/thinking) · [Context](https://docs.ollama.com/context-length)

Đề xuất: dùng model ID tùy chọn, không tự chuyển sang cloud; chọn 4K ngữ cảnh ban đầu và tăng theo nhu cầu/RAM đo được. Giới hạn bước, thời gian, đầu ra; lưu token local riêng. Dùng model để đề xuất và tóm tắt, kết quả lệnh xác định trước mới quyết định trạng thái flow. Night Flow 0 lần gọi model vẫn độc lập.

## Cách chọn sau khi có phép đo

1. So sánh hai gói đầu trên cùng 20–30 tình huống thực tế: tóm tắt log, chọn bước hợp lệ, đọc hai file rồi tổng hợp, xử lý kết quả công cụ qua nhiều lượt. Thêm câu hỏi tiếng Việt và yêu cầu thông thường dễ bị từ chối nhầm.
2. Đo tỷ lệ đúng nội dung, đúng schema và hoàn tất nhiều lượt; đếm lần từ chối nhầm, lần lặp, thời gian đến kết quả, token, RAM đỉnh và số lần cần người hỗ trợ. Giữ cùng prompt, giới hạn và phiên bản runtime.
3. Nếu E4B chưa đạt, thử 12B trên cùng bộ. Kiểm tra cả chế độ thinking bật/tắt nếu runtime hỗ trợ; tính cả thời gian và token suy luận. Không suy tốc độ từ kích thước file.
4. Chỉ chọn mặc định sau khi đo. Giữ lựa chọn thủ công và dùng model đã cài nếu người dùng muốn so sánh. Chưa tải model, chưa chạy benchmark trong đợt nghiên cứu này.
