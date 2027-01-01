# Audit cách RAT dùng model local và gán model

## Kết luận

RAT có nhiều đường gọi model, nhưng chưa có cơ chế chọn model local theo năng lực từng việc. Một biến `RAT_LOCAL_MODEL` được dùng cho cả chat, prewarm, tóm tắt, trích trạng thái và bàn giao. Đổi biến này sẽ đổi cả việc nền lẫn việc chính. Chưa có số đo trên máy để kết luận model nào tốt hơn.

Audit đọc code và danh sách Ollama thực tế. Máy có `gemma4:e4b` bản gốc, các bản Qwen và model embedding; hai bản giảm từ chối được chọn đang được tải riêng. Không chạy test code trong đợt audit.

## Luồng hiện tại

1. `rat/config.py:213` đọc `RAT_LOCAL_MODEL`, mặc định `qwen3:4b-instruct`. `rat/turn_adapter.py:18` dùng model được ghim cho lượt đó hoặc model cấu hình. `/model` và `/agent` là lựa chọn riêng của phiên.
2. `rat/routing.py:13` ưu tiên lane được ghim, sau đó `--local`, sau đó triage câu hỏi độc lập. Phần còn lại theo thứ tự lane, trạng thái, quota và có thể dùng router học từ lịch sử. Local thường chỉ cạnh tranh cho việc nhẹ. Một cuộc chat có lượt cloud gần đây sẽ không được tự triage local ở đường `engine.py:500`.
3. `rat/adapters/ollama.py:107` dùng vòng `/api/chat` có công cụ mặc định. `rat/tool_loop.py:477` gửi model, messages, tools và đọc `tool_calls`, `content`, số token. Khi tắt `RAT_OLLAMA_TOOLS`, adapter dùng CLI text.
4. Sau lượt, `rat/turn_record.py:105` có thể tạo tóm tắt cho các lượt cũ; dòng 134 có thể chạy trích trạng thái bằng Ollama trong thread nền. Handoff và lệnh đề xuất cũng dùng model cấu hình. Prewarm ở `rat/shell.py:675` nạp model trong 15 phút.

## Phát hiện theo mức ưu tiên

### Cao: khả năng chạy local không được xác nhận

`rat/probe.py:108` đánh dấu Ollama có quota local dựa trên binary và cấu hình. Không xác minh tại đây daemon đang chạy, model đã cài hoặc model hỗ trợ tools. Kết quả có thể là route vào một model thiếu hoặc không trả `tool_calls`. Danh sách gợi ý còn có Qwen cố định trong `rat/lanes.py`; khi không đọc được danh sách cài đặt, `rat/models.py` và `rat/picker.py` cũng quay về Qwen.

Đề xuất: tách trạng thái CLI, daemon, model đã cài và khả năng theo model. Chỉ chọn tự động khi đủ điều kiện; hiện rõ lý do nếu thiếu. Danh sách hiển thị lấy từ model đã cài và cấu hình của người dùng. Model embedding không được coi là model chat.

### Cao: việc nền có thể tiêu tốn RAM và thời gian khó thấy

`rat/turn_record.py:134` mặc định có thể trích trạng thái sau lượt thành công, kể cả khi agent chính là cloud. `rat/turn_record.py:105` có thể gọi tóm tắt qua thread khi lượt cũ ra khỏi cửa sổ. Các đường này dùng cùng model với chat; prewarm giữ model 15 phút. Thời gian chờ và token của các lần `ollama run` nền chưa được cộng vào kết quả lượt chính như vòng API.

Đề xuất: cho phép tắt hoặc trì hoãn việc nền, gộp các yêu cầu tóm tắt, giới hạn một tác vụ local đồng thời, ghi riêng thời gian/token và dùng model theo vai trò nếu phép đo cho thấy cần. Không gọi model nền trong flow cam kết 0 lần gọi.

### Cao: nhãn tin cậy hiện không xác minh câu trả lời

`rat/intent.py:85` trả `verified` cho câu trả lời đủ dài không khớp một số cụm từ thiếu chắc chắn, nếu không có câu trả lời đối chiếu. `rat/escalation.py:54` chỉ chuyển cloud khi kết quả là `low` và cho phép chuyển. Một câu trả lời sai nhưng tự tin có thể ở lại local; ngược lại một câu đúng có lời dè dặt có thể bị chuyển.

Đề xuất: gọi kết quả này là heuristic, không dùng làm bằng chứng đúng. Với tác vụ có đầu ra cấu trúc, kiểm tra schema, giá trị và kết quả lệnh thực tế. Chuyển cloud phải theo chính sách người dùng; chế độ chỉ local phải giữ kết quả hoặc báo dừng.

### Cao: ngân sách và thinking chưa phù hợp mọi model

`rat/tool_loop.py:485` không truyền `think`, `num_ctx` hay `num_predict`; caller chỉ đọc `content` và `tool_calls`. Bản reasoning có thể tiêu nhiều token trước khi trả kết quả. Vòng có giới hạn bước, thời gian và kiểm tra ngân sách sau phản hồi có tool call; giới hạn đó không cắt được một lần sinh đang diễn ra trên server. Khi dừng chờ, `rat/tool_loop.py:445` có thể để HTTP chạy tiếp trong thread đến khi kết thúc.

Đề xuất: hồ sơ theo model gồm mức ngữ cảnh, giới hạn đầu ra, thinking và tools đã xác nhận. Đặt giới hạn ngay tại mỗi yêu cầu, theo dõi token/thời gian từng lần gọi; phân biệt dừng chờ với việc server thực sự đã dừng. Bắt đầu ngữ cảnh 4K cho việc ngắn và đo chất lượng trước khi tăng.

### Vừa: ladder và thứ tự lane có thể khác kỳ vọng

`rat/config.py:18` không đặt Codex trong thứ tự tự động mặc định dù có adapter Codex. `rat/model_ladder.py:292` mặc định đọc `RAT_LADDER` là `big` nếu chưa có thiết lập phiên; ở đường không lean, `rat/engine.py:305` có thể ghim một rung cloud trước bước route. Ladder hiện chỉ định nghĩa Gemini/Claude/agy, không có ladder local hay Codex. `rat/architect.py:33` cũng chỉ có cặp cho Claude/agy. Chức năng nâng cấp có thể tạo thêm lượt cloud cho việc phức tạp khi đủ điều kiện.

Đề xuất: làm rõ ưu tiên pin của người dùng, chế độ chỉ local, ngân sách và ladder. Nếu muốn Codex là lane chính, thêm vào thứ tự theo lựa chọn rõ ràng. Không tạo ladder theo tên model cố định; tách lane thực thi khỏi cấu hình model.

### Vừa: mô tả khả năng model còn thiếu

`rat/resource_policy.py` phân loại bằng từ khóa và độ dài. `rat/learned_router.py` học theo lane; chưa có hồ sơ chất lượng/tốc độ riêng cho từng tag local. Hai model cùng dùng Ollama có thể khác hẳn khả năng gọi công cụ và chất lượng tiếng Việt. `rat/models.py` liệt kê model nhưng không đo các khả năng đó.

Đề xuất: lưu kết quả theo tag và digest, runtime và cấu hình. Phân biệt model tóm tắt với model dùng công cụ. Nếu chưa đo, dùng chế độ đề xuất có kiểm tra đầu ra; không tự giao việc nhiều bước chỉ dựa vào nhãn tools.

## Thiết kế đề nghị

- **Night Flow:** runner chỉ chạy recipe xác định trước, 0 lần gọi model trong lúc chạy.
- **Local Assist:** chọn model theo vai trò `summary`, `route`, `tools`; mặc định một model đã xác nhận đủ dùng để tránh nạp nhiều model. Người dùng có thể chọn riêng khi có số đo.
- **Codex/cloud:** giữ lane và model được ghim riêng. Nếu local thiếu bằng chứng, lưu gói bàn giao; chỉ gọi cloud khi chính sách của người dùng cho phép.
- **Điều phối:** kiểm tra model hiện có → chọn vai trò → áp giới hạn mỗi lần gọi → xác minh đầu ra → ghi kết quả. Hiển thị model thực tế, thời gian, token local, lý do chuyển và số lượt cloud.
- **Thứ tự triển khai:** (1) ghi nhận trạng thái model và chi phí việc nền; (2) thêm chính sách local/cloud rõ ràng; (3) cấu hình theo vai trò và giới hạn API; (4) chọn mặc định từ so sánh trên máy. Giữ cấu hình chọn tay hiện có.

## Hai ứng viên

Gemma 4 E4B Heretic và Nemotron 3.5 Bolt E4B Abliterated cùng họ Gemma. Đã đo cùng tập log, chọn bước, suy luận ngắn và gọi công cụ nhiều lượt. Xem [kết quả trên máy](local-model-comparison-2026-12-31.md) và [báo cáo nghiên cứu](local-model-research-2026-12-31.md). Kết quả sơ bộ nghiêng về Nemotron cho việc tóm tắt và chọn bước; cần đo thêm trên tác vụ RAT thực tế.
