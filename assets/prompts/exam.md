请你按照以下格式帮我整理试卷题目，用 `json` 代码块输出：

```json
{
  "mode": "exam",
  "title": "示例试卷",
  "questions": [
    {
      "id": "1-1",
      "type": "judgment",
      "question": "地球是太阳系中**最大**的行星。",
      "answer": false,
      "score": 1
    },
    {
      "id": "1-2",
      "type": "single",
      "question": "以下哪个是 JavaScript 的包管理器？",
      "options": [
        { "text": "`pip`" },
        { "text": "`npm`" },
        { "text": "`cargo`" },
        { "text": "`gem`" }
      ],
      "answer": [1],
      "score": 2
    },
    {
      "id": "2-1",
      "type": "multiple",
      "question": "以下哪些属于前端框架或库？",
      "options": [
        { "text": "React" },
        { "text": "Django" },
        { "text": "Vue" },
        { "text": "Flask" }
      ],
      "score": 3
    },
    {
      "id": "blank_1",
      "type": "blank",
      "question": "3 × 3 = ___，4 × 4 = ___",
      "answer": ["9", "16"],
      "score": 4
    },
    {
      "id": "subjective_1",
      "type": "subjective",
      "question": "简述 HTTP 与 HTTPS 的主要区别。",
      "answer": "1. **安全性**：HTTPS 在 HTTP 与 TCP 之间引入了 TLS/SSL 加密层，数据加密传输，可防止窃听与篡改。\n2. **证书与端口**：HTTPS 默认使用 `443` 端口并需要数字证书验证身份；HTTP 默认使用 `80` 端口且无需证书。",
      "score": 10
    }
  ]
}
```

### 字段与格式说明

- `"mode": "exam"`：固定为考试模式，请勿省略。
- `"title"`：可选，简短的试卷标题（导入后直接作为试卷名称；省略时回退为文件名）。
- `questions`：题目数组，每道题必须有唯一的字符串 `id`。
  - **推荐 `id` 格式**：
    1. 原材料分章节或大题时，优先用 `章节-题号`（如第一大题第 1 题 `1-1`、第二大题第 4 题 `2-4`）；
    2. 按题型或自定义前缀命名时，用下划线代替空格（如 `judgment_1`、`single_1`、`blank_1`、`subjective_1`）；
    3. 简单试卷也可直接用递增数字（如 `1`、`2`、`3`）。
- `"score"`：可选，单题分值，必须为**正数**（如 `2`、`1.5`、`10`）。省略时按题型使用默认分值（`judgment` 1 分、`single` 2 分、`multiple` 3 分、`blank` 4 分、`subjective` 10 分）。
- `"answer"`：**所有题型均为可选字段**。若原材料未提供标准答案，直接省略即可（交卷后该题进入待人工批改状态），请勿凭空编造或填入空值占位。
- 题型 `type` 与 `answer` 对应规则：
  - `judgment`（判断题）：无 `options`，提供时 `answer` 为布尔值 `true` / `false`。
  - `single`（单选题）：`options` 为 `{ "text": "..." }` 数组（至少 2 项），提供时 `answer` 为仅含 1 个 0 起始下标的数组（如 `[1]`）。
  - `multiple`（多选题）：同单选，提供时 `answer` 为 0 起始下标数组（如 `[0, 2]`）。
  - `blank`（填空题）：单空填字符串，多空填字符串数组（如 `["9", "16"]`）。支持以下宽松匹配语法（仅写在 `answer` 中，勿写进 `question` 提示里）：
    - `()` 表示括号内内容可选，如 `on (an) average` 可匹配 `on average` 与 `on an average`；
    - `/` 表示同位候选词，如 `fall ill/sick`、`draw/reach/come to a conclusion`；
    - 两者可组合，如 `(be/get) used to`。
  - `subjective`（主观题 / 简答题）：无 `options`，提供时 `answer` 为**参考答案**字符串（交卷后均需人工批改，仅作对照参考）。

### 富文本语法说明（有限 Markdown 子集）

`question`、`options[].text` 与主观题的参考答案 `answer` 支持**有限的 Markdown 子集**（并非完整标准 Markdown），可按需用于突出重点或排版：

- **支持**：换行（单 `\n` 换行、空行 `\n\n` 分段）、`**加粗**`（中文与中文标点旁无需加空格）、`*斜体*`、`~~删除线~~`、`` `行内代码` ``；题干与主观题参考答案还支持围栏代码块（` ``` `）与无序/有序列表（`- ` / `1. `）。
- **不支持（请勿使用）**：标题（`#`）、表格、图片、链接、LaTeX 公式、原始 HTML 标签（上述内容会被当作纯文本原样显示）。
- 填空题的 `answer` 用于精确判分，请保持纯文本，不要添加 Markdown 样式符号。

以下是题目：

---
