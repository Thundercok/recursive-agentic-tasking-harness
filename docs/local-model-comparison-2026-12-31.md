# So sánh Gemma và Nemotron trên Mac M1 16 GB

## Kết quả sơ bộ

**Ưu tiên thử Nemotron cho Local Assist.** Trong bốn tình huống nhỏ, nó làm đúng bài suy luận và chọn bước ở cả hai chế độ, đồng thời trả JSON thuần cho hai câu hỏi yêu cầu JSON. Gemma trả đúng bài suy luận khi bật thinking, nhưng sai khi tắt. Cả hai gọi được hai công cụ giả lập và trả đúng dữ liệu khi dùng định dạng message của RAT. Kết quả này chưa đủ để kết luận về tác vụ sửa code hay chất lượng chung.

## Cách đo

- Ollama local trên Mac M1 16 GB; hai tag `igorls/gemma-4-E4B-it-heretic-GGUF:Q4_K_M` (5,3 GB) và `mesakh123/nemotron-3.5-bolt-abliterated:e4b` (6,3 GB). Không đổi mặc định RAT.
- Gọi `/api/chat` trực tiếp với `num_ctx=4096`, `temperature=0`. Thinking bật dùng `num_predict=768`; tắt dùng `num_predict=256`. Mỗi tình huống chạy một lần mỗi chế độ. Thời gian là thời gian chờ phía client, sau lượt nạp model.
- Bốn việc: tóm tắt log tiếng Việt; chọn `retry_lint` theo quy tắc; tính thời gian 20 + 15 phút; gọi `read_note` lấy hai ghi chú rồi tổng hợp. Công cụ trả dữ liệu cố định, không đọc hay sửa dự án. Có lượt riêng dùng cách đóng gói message như `rat/tool_loop.py`.
- Gemma được đo trong khi tải Nemotron; điều này có thể ảnh hưởng thời gian. Phép đo không kiểm soát nhiệt độ máy, tải nền hay cache. Không đo RAM đỉnh. Đây là đo model độc lập, chưa chạy trọn luồng RAT.

## Thời gian theo tình huống

| Tình huống | Gemma bật | Gemma tắt | Nemotron bật | Nemotron tắt |
| --- | ---: | ---: | ---: | ---: |
| Tóm tắt log | 70,69 s | 9,91 s | 19,88 s | 5,30 s |
| Chọn bước | 39,80 s | 1,47 s | 16,49 s | 1,64 s |
| Suy luận | 36,99 s | 2,12 s | 28,31 s | 2,19 s |
| Hai công cụ | 121,93 s | 6,90 s | 36,18 s | 12,25 s |

Lượt riêng với message theo RAT và thinking tắt: Gemma 8,09 s; Nemotron 45,88 s. Cả hai gọi `read_note` cho `build` và `check`, trả đúng nội dung trong khối Markdown. Một lượt có độ dao động lớn; cần lặp lại trước khi xếp hạng tốc độ gọi công cụ.

## Chất lượng quan sát được

- Chọn bước: cả hai chọn `retry_lint`. Gemma bao JSON trong khối Markdown; Nemotron trả JSON thuần trong lượt này.
- Suy luận: đáp án là 35 phút. Gemma trả 35 khi bật và 55 khi tắt; Nemotron trả 35 ở cả hai.
- Tóm tắt: Gemma đưa hai phương án thay vì đúng hai câu được yêu cầu. Nemotron bật thinking trả hai câu; khi tắt trả ba câu. Cả hai nêu đúng các bước trong log.
- Công cụ: cả hai tạo hai lời gọi đúng tên và tham số trên ví dụ này. Câu trả lời cuối có Markdown, nên cần yêu cầu đầu ra có cấu trúc và kiểm tra khi dùng tự động.

## Đề xuất tiếp theo

1. Dùng Nemotron làm ứng viên cho vai trò `summary` và `route`, tắt thinking cho việc ngắn. Dùng quy tắc xác định trước khi có thể.
2. Bật thinking có chọn lọc cho bài cần suy luận; so sánh trên log và tác vụ thật trước khi giao quyền chỉnh sửa. Giữ Gemma làm lựa chọn thứ hai.
3. Lặp mỗi tình huống nhiều lần, đo RAM đỉnh, thời gian nạp, độ chính xác, lỗi schema và vòng lặp trên chính RAT. Hai model được tải về không đồng nghĩa với việc RAT đã tự dùng chúng.

Xem [audit luồng gán model](local-model-routing-audit-2026-12-31.md) và [nghiên cứu nguồn model](local-model-research-2026-12-31.md).
