请你按照以下格式帮我整理题目，用 `json` 代码块输出：

```json
{
  "mode": "quiz",
  "title": "示例题库",
  "questions": [
    {
      "id": "1-1",
      "type": "judgment",
      "question": "地球是太阳系中**最大**的行星。",
      "answer": false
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
      "answer": [1]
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
      "answer": [0, 2]
    },
    {
      "id": "blank_1",
      "type": "blank",
      "question": "英语短语：取得进步",
      "answer": "make progress"
    },
    {
      "id": "blank_2",
      "type": "blank",
      "question": "英语短语：习惯于……",
      "answer": "(be/get) used to"
    },
    {
      "id": "blank_3",
      "type": "blank",
      "question": "3 × 3 = ___，4 × 4 = ___",
      "answer": ["9", "16"]
    }
  ]
}
```

### 字段与格式说明

- `"mode": "quiz"`：固定为刷题模式，请勿省略。
- `"title"`：可选，简短的题库标题（导入后直接作为题库名称；省略时回退为文件名）。
- `questions`：题目数组，每道题必须有唯一的字符串 `id`。
  - **推荐 `id` 格式**：
    1. 原材料分章节时，优先用 `章节-题号`（如第一章第 1 题 `1-1`、第二章第 4 题 `2-4`）；
    2. 不分章节、按题型或自定义前缀命名时，用下划线代替空格（如 `judgment_1`、`single_1`、`blank_1`）；
    3. 简单题库也可直接用递增数字（如 `1`、`2`、`3`）。
- 题型 `type` 与 `answer` 对应规则：
  - `judgment`（判断题）：无 `options`，`answer` 为布尔值 `true` / `false`。
  - `single`（单选题）：`options` 为 `{ "text": "..." }` 数组（至少 2 项），`answer` 为仅含 1 个 0 起始下标的数组（如 `[1]`）。
  - `multiple`（多选题）：同单选，`answer` 为 0 起始下标数组（如 `[0, 2]`）。
  - `blank`（填空题）：单空填字符串，多空填字符串数组（如 `["9", "16"]`）。支持以下宽松匹配语法（仅写在 `answer` 中，勿写进 `question` 提示里）：
    - `()` 表示括号内内容可选，如 `on (an) average` 可匹配 `on average` 与 `on an average`；
    - `/` 表示同位候选词，如 `fall ill/sick`、`draw/reach/come to a conclusion`；
    - 两者可组合，如 `(be/get) used to`。

### 富文本语法说明（有限 Markdown 子集）

`question` 与 `options[].text` 支持**有限的 Markdown 子集**（并非完整标准 Markdown），可按需用于突出重点或排版：

- **支持**：换行（`\n`）、`**加粗**`（中文与中文标点旁无需加空格）、`*斜体*`、`~~删除线~~`、`` `行内代码` ``；题干还支持围栏代码块（```` ``` ````）与无序/有序列表（`- ` / `1. `）。
- **不支持（请勿使用）**：标题（`#`）、表格、图片、链接、LaTeX 公式、原始 HTML 标签（上述内容会被当作纯文本原样显示）。
- 填空题的 `answer` 用于精确判分，请保持纯文本，不要添加 Markdown 样式符号。

以下是题目：

---
