# 记忆模式 FSRS-5 调度算法与理论依据

本文档说明记忆模式所采用的 **FSRS-5（Free Spaced Repetition Scheduler v5）** 调度算法的认知心理学依据、数学模型、本应用的产品取舍与老数据兼容策略。

对应核心实现：

- 纯数学核心：[src/features/memory/fsrs.ts](../src/features/memory/fsrs.ts)
- 调度与兼容层：[src/features/memory/algorithm.ts](../src/features/memory/algorithm.ts)
- 设置与迁移：[src/features/memory/settings.ts](../src/features/memory/settings.ts)、[src/features/memory/normalize.ts](../src/features/memory/normalize.ts)
- 进度编解码与历史版本解码（v10，兼容 v4–v9）：[src/features/importExport.ts](../src/features/importExport.ts)、[src/features/migrations/progress/index.ts](../src/features/migrations/progress/index.ts)

---

## 一、为什么采用 FSRS-5 而非固定倍率阶梯？

固定倍率阶梯（如 $2^{n-1}$ 天莱特纳盒）虽然直观，但在理论与实证数据上存在四个结构性短板：

1. **前中期过度复习**：在 90% 目标留存率下，达到两个月以上间隔需要复习 7 次；早期 `1 → 2 → 4 → 8` 过于密集，回忆时记忆仍处于高位，边际巩固收益低。
2. **缺乏卡片难度分化**：无论一道题简单还是反复卡壳，全部走同一条固定间隔轨道（`lapses` 仅作统计，不参与调度）。
3. **遗忘后一刀切归零**：成熟卡（如 32 天）一旦答「忘记」，直接打回第 1 级（明天重来），丢弃了已积累的长期存储强度。
4. **忽略实际经过天数**：逾期多天后依然答对，下次仍机械按 `level + 1` 排期，可能出现“隔 18 天还记得，下次却只给 8 天”的倒挂。

---

## 二、认知心理学与实证理论依据

### 1. 遗忘曲线与幂律衰减

- **Ebbinghaus（1885）**：揭示了无复习情况下记忆在最初 20 分钟～24 小时内迅速下跌、随后趋缓的规律，并提出**节省法（Method of Savings）**——即便无法直接回忆，重新学习的代价也远低于初次学习，说明**遗忘并不等于记忆清零**。
- **Wixted & Ebbesen（1991）**：重新分析 Ebbinghaus 原始数据与多项现代记忆实验后指出，人类遗忘更贴合**幂律衰减（Power Law）** $R(t) = a \cdot t^{-b}$，而非恒定衰减率的指数模型 $R = e^{-t/S}$。其核心含义是：**记忆存活得越久，后续的遗忘速率越慢**。
- **Murre & Dros（2015）**：对 Ebbinghaus 实验进行现代复现，证实了经典曲线形态，同时发现 **24 小时附近存在明显的巩固拐点**，归因于首夜睡眠巩固（Sleep Consolidation）。

### 2. 学习曲线与边际收益递减

- **练习幂律（Power Law of Practice）**：$T = B \cdot N^{-a}$，前几次练习的收益极大，随后单次重复的边际增益迅速递减（Heathcote, Brown & Mewhort, 2000 亦指出个体层面的单任务学习趋近指数上限）。
- **对调度的启示**：短时间内过度堆叠复习次数收益很低；将测试分散到更长的时间跨度上，才能以更少的总次数获得更高的长期保持率。

### 3. 存储强度、合意困难与间隔效应

- **Bjork & Bjork（1992）新失用理论（New Theory of Disuse）**：将记忆拆分为两个正交维度：
  - **存储强度（Storage Strength）**：反映记忆在长时记忆中嵌入的深度，只增不减；
  - **提取强度（Retrieval Strength）**：反映当前时刻的可及性，随时间快速衰减。
- **合意困难（Desirable Difficulties）**：在成功回忆的前提下，**回忆瞬间提取强度越低（越费一点劲捞出来），本次回忆带来的存储强度增量越大**。过早复习（提取强度仍接近 100%）几乎不增长期记忆。
- **Cepeda 等人（2008）最优间隔脊线（Temporal Ridgeline）**：大跨度（周～年）实证表明，最优复习间隔（ISI）随目标保持时间（RI）增大而拉长（约占 RI 的 10%～20% 乃至 5%～10%），而非固定短周期。

---

## 三、FSRS-5 数学模型

FSRS（Jarrett Ye, 2022–2025，现为 Anki 原生推荐调度器）建立在 **DSR 三要素模型**与**幂律遗忘曲线**之上。其 19 个默认权重 $w_0 \dots w_{18}$ 来自大规模真实人类复习日志的机器学习拟合，而非人工拍脑袋的魔数。

### 1. DSR 三要素

- **难度 $D \in [1, 10]$（Difficulty）**：卡片本身的固有记忆难度，决定稳定性增长的快慢。
- **稳定性 $S$（Stability，单位：天）**：可提取性 $R$ 从 100% 降至 **90%** 所需的天数。
- **可提取性 $R \in (0, 1]$（Retrievability）**：经过 $t$ 天后能够成功回忆该卡片的预计概率。

### 2. 幂律遗忘曲线与间隔反解

经过 $t$ 天后的可提取性：

$$R(t, S) = \left(1 + \frac{19}{81} \cdot \frac{t}{S}\right)^{-0.5}$$

给定用户设定的**目标记忆留存率 $R_d \in [0.80, 0.95]$**，反解下次复习间隔（天）：

$$I(S, R_d) = \operatorname{clamp}\left(\operatorname{round}\left(S \cdot \frac{81}{19}\left(R_d^{-2} - 1\right)\right), \; 1, \; 36500\right)$$

- 当 $R_d = 0.90$ 时，$\frac{81}{19}(0.90^{-2} - 1) = 1.00$，因此下次间隔恰好等于 $\operatorname{round}(S)$；
- $R_d = 0.85$ 时系数约 $1.64$（间隔更疏、更省时间）；
- $R_d = 0.95$ 时系数约 $0.46$（间隔加密超过一倍，适合严格高留存需求）。

### 3. 状态更新公式

- **难度更新（含线性阻尼与向 $D_0(4)$ 的均值回归）**：
  $$\Delta D = -w_6 \cdot (G - 3), \quad D' = D + \Delta D \cdot \frac{10 - D}{9}, \quad D'' = w_7 \cdot D_0(4) + (1 - w_7) \cdot D'$$
  其中评分 $G \in \{1=\text{忘记}, 2=\text{模糊}, 3=\text{知道}\}$。
- **回忆成功（知道 $G=3$ / 模糊 $G=2$）后的新稳定性 $S'\_r$**：
  $$S'_r = S \cdot \left(e^{w_8} \cdot (11 - D) \cdot S^{-w_9} \cdot \left(e^{w_{10}(1 - R)} - 1\right) \cdot p_G + 1\right)$$
  其中 $p_3 = 1$，$p_2 = w_{15} = 0.2315$（模糊折减）。当卡片逾期复习且答对时，$R$ 更小，$(e^{w_{10}(1-R)} - 1)$ 更大，自然体现**间隔效应 / 逾期增益**。
- **遗忘（忘记 $G=1$）后的新稳定性 $S'\_f$**：
  $$S'_f = \operatorname{clamp}\left(\min\left(S, \; w_{11} \cdot D^{-w_{12}} \cdot \left((S + 1)^{w_{13}} - 1\right) \cdot e^{w_{14}(1 - R)}\right), \; 1, \; S\right)$$
  按原稳定性 $S$ 的幂次保留部分底子（符合节省法与存储强度理论），同时下限为 1 天。

---

## 四、本应用的产品取舍与护栏验证

### 1. 为什么首夜固定 1 天（$S_0 = 1$）而不是默认 $w_2 = 3.17$？

FSRS 全局默认权重 $w_2 = 3.17$ 拟合自包含大量“已有部分印象”卡片的混合语料。而在本应用中，新题刚从短时学习轮（数分钟内连对 $N$ 次）出池，仅通过了工作记忆检验，尚未经历第一个 24 小时睡眠巩固周期（Murre & Dros, 2015）。

因此本应用将出池后的初始稳定性定为 **$S_0 = 1$ 天（次日首夜验货）**，从第 2 天起完全由 FSRS-5 接管。在默认 `90%` 留存率、4 次掌握阈值下，标准卡一路点「知道」的节奏为：

```
学完出池 → 1 天 → 4 天 → 14 天 → 43 天 → 毕业（稳定期 ≥ 116 天）
```

既保留了“今天先记八九成、明天精细巩固”的低阻力学习体验，又能在默认留存率下仅用 4 次复习完成巩固（显著降低前期冗余复习负担）。

### 1.1 学习出池分档与全局确定性负载均衡

为避免多批卡片在相同间隔日集中撞车（如连续几天仅 1–2 题、某天陡增至十几题），并彻底消除「先到先得」的排班倒挂，调度层采用**理想基准落盘 + 全局实时纯投影**（核心函数 `scheduleReviewOffsets` 位于 `src/features/memory/algorithm.ts`）：

- **存档只记录每张卡自己的理想基准 `nextDue`**：学习出池统一写入第 `1` 天（`S0 = 1`），复习评完分写入 FSRS-5 算出的理想间隔日。单题作答绝不改写其他卡片的 `nextDue`，因此**零云同步代价、零合并冲突**。
- **读取时全局确定性削峰填谷（时间平移不变窗口 + 两阶段平滑）**：
  - 每张卡的允许窗口完全由其固有属性（`level`、`lapses`、`fuzzy`、基准间隔 `nextDue - lastReview`）决定，不随「今天是哪一天」变化，从而保证跨天后预报与实际队列一致：
    - 整个允许窗口都已过去的卡片（`rawMax < 0`）视为真正逾期，固定留在 `origOffset < 0`；窗口跨越今天的卡片左端截断到第 `0` 天，仍在 `[0, rawMax]` 内平滑；
    - 首轮「忘记」卡（`level === 1 && lapses > 0`）：固定在锚点日，不顺延；
    - 首轮「模糊」卡（保留 `MemoryProgress.fuzzy` 至首次复习升级离开 `level === 1` 前；首轮复习点「模糊」也会继续保留该标记）：相对锚点窗口 `[0, +1]`，偏离权重 `2`（优先留在锚点日）；
    - 首轮「一路知道」卡：相对锚点窗口 `[0, +2]`，偏离权重 `0.5`（锚点日拥挤时优先让位）；
    - 常规复习卡：按基准间隔的 `reviewLoadWindow`（`≤ 2` 天不动，`3–6` 天 `±1`，`7–14` 天 `±2`，`≥ 15` 天 `±10%` 封顶 `±5` 天）展开，且绝不早于 `lastReview + 1`，偏离权重 `2`。
  - **两阶段平滑保证当日任务集稳定**：
    - 阶段一仅对今日前已有的卡片（`lastReview < today`）与今日已占槽位（已完成 + 今日已降级待补连对）在 `d >= 0` 上平滑，确定并锁定今日待复习集合；
    - 阶段二冻结所有落在 `d <= 0` 的卡片，将今日新学与今日已复习/降级的卡片（`lastReview >= today`）并入未来 `d >= 1` 全局平滑。因此今日内作答、降级或新学卡片均不会把未来卡片拽回今天；任意拥有相同 `progress` 与今日会话的设备算出的排班表 **100% 一致**。
- **近 7 日预计待复习顺延推算**：`projectFutureReviewBuckets`（位于 `src/features/memory/schedule.ts`）以当日排班为起点，按「每天将当日待复习卡片标为『知道』」沿 `advanceReview` 与 `scheduleReviewOffsets` 逐日模拟至第 `days - 1` 天，因此今天或明天复习后在窗口内再次到期的卡片也会计入对应日期（达到毕业稳定性的卡片自动退出）。
- **复习按钮间隔预览**直接展示当前卡片自身的 FSRS 基准间隔。
- **跨刷新 / 跨设备一致性**：复习轮的降级快照 `MemoryReviewSession.penalties` 随 `memory.sessions` 一并持久化并参与云同步（按整份题库快照同步，单边覆盖、双边冲突交用户裁决），避免刷新或换设备后丢失 `模糊 → 忘记` 的升级结算。

### 2. 为什么保留「已掌握 / 毕业」终点与三档自评？

- **保留毕业终点**：避免 Anki 式的“永不毕业 → 无限复习债”心理负担。设置中提供正交的两颗滑块——**目标记忆留存率（80%–95%）**控制间隔疏密，**掌握阈值次数（2–7 次）**通过 `graduateDaysForSettings` 推导出对应的毕业稳定期门槛：标准卡一路答对恰好在设定次数毕业，难卡则自然多复习几次直到达到同一稳定期。
- **保留三档自评（知道 / 模糊 / 忘记）**：直接映射 FSRS 的 Good(3) / Hard(2) / Again(1)，降低决策心智负担；同时保留本轮答「模糊 / 忘记」后须在当日连对 $N$ 次的巩固规则。
- **同轮降级取最严重一次，不叠加惩罚**：同一轮复习中，一道卡可能因模糊/忘记回到队尾后再次出现（短时重学）。长期进度（$D$、$S$、`nextDue`、`lapses`）仅按本轮最严重的一次自评（`模糊 < 忘记`）基于入轮前状态结算一次——例如同轮内「模糊 → 忘记 → 忘记」最终只按 1 次「忘记」结算，后续再点忘记只清零本轮连对、要求重新背熟，不会叠加惩罚。

### 3. 为什么连续点「忘记」不会导致复习次数爆炸（反 Ease Hell 验证）？

由于 $D$ 封顶在 `10` 且带线性阻尼 $(10 - D)/9$，即便最难的卡片在 $(11 - D) = 1$ 下每次答对仍以约 `1.45–1.5×` 稳步拉长间隔。以默认设置（90% 留存率、4 次阈值，毕业线 `116 天`）对极端连续遗忘做数值验证：

| 连续点「忘记」次数 | 卡片难度 $D$ | 之后一路点「知道」毕业所需次数 | 后续复习间隔（天）                                      |
| :----------------- | :----------: | :----------------------------: | :------------------------------------------------------ |
| 0 次（正常题）     |     5.28     |              4 次              | `1 → 4 → 14 → 43`                                       |
| 1 次               |     6.80     |              5 次              | `1 → 3 → 9 → 24 → 59`                                   |
| 3 次               |     8.50     |              7 次              | `1 → 2 → 5 → 10 → 20 → 38 → 71`                         |
| 5 次               |     9.27     |              9 次              | `1 → 2 → 4 → 7 → 12 → 20 → 34 → 56 → 90`                |
| 10 次              |     9.81     |             12 次              | `1 → 2 → 3 → 4 → 7 → 10 → 16 → 24 → 36 → 53 → 78 → 113` |
| 50 次（封顶）      |     9.89     |             12 次              | `1 → 2 → 3 → 4 → 6 → 9 → 14 → 21 → 31 → 45 → 65 → 94`   |

最极端情况下也严格封顶在 12 次，且只影响单张难卡本身，不会拖累其他卡片。

---

## 五、老题库无损迁移策略

- **已有卡片进度（`MemoryProgress`）**：老数据缺少 `stability` / `difficulty` / `lastReview` 时，**原样保留既有 `nextDue`**（不会导致待复习数量突增），读取时由 `effectiveStability`（按旧版 `2^(level-1)`）、`effectiveDifficulty`（按初始难度 + `lapses × 0.4`）与 `effectiveLastReview`（`nextDue - stability`）无损推导；下次复习该卡时自动落盘原生 FSRS 字段（保留两位小数确保同步哈希收敛）。
- **已有题库设置（`MemoryBankSettings`）**：`sanitizeMemorySettings` 自动将旧版 `graduateLevel`（3–10，默认 7）映射到 `graduateReviews`（`clamp(level - 3, 2, 7)`，默认 4），`targetRetention` 默认取 `0.90`。
- **进度备份与云同步**：`src/features/importExport.ts` 新导出的进度统一经 `src/lib/compressedEnvelope.ts` 封装为 `{ v, d }` 压缩信封（内部 `kind: "quiz-app-progress"`，直接包含 `stability` / `difficulty` / `lastReview` 等现行字段）；`src/features/migrations/progress/` 作为只读历史兼容层保留 `v4–v10` 紧凑数组解码器；云同步策略表（`sync/model/policy.ts`）在编译期穷尽护栏中登记 `stability` / `difficulty` / `lastReview`，同步按整份题库快照单边覆盖、双边进入 `conflict`（绝不逐字段合并进度，详见 [`docs/sync.md`](./sync.md)）。

---

## 六、参考文献

1. Ebbinghaus, H. (1885). _Über das Gedächtnis_ (_Memory: A Contribution to Experimental Psychology_).
2. Wixted, J. T., & Ebbesen, E. B. (1991). On the form of forgetting. _Psychological Science_, 2(6), 409–415.
3. Bjork, R. A., & Bjork, E. L. (1992). A new theory of disuse and an old theory of stimulus fluctuation. In _From Learning Processes to Cognitive Processes_ (Vol. 2, pp. 35–67).
4. Heathcote, A., Brown, S., & Mewhort, D. J. K. (2000). The power law repealed: The case for an exponential law of practice. _Psychonomic Bulletin & Review_, 7(2), 185–207.
5. Cepeda, N. J., Vul, E., Rohrer, D., Wixted, J. T., & Pashler, H. (2008). Spacing effects in learning: A temporal ridgeline of optimal retention. _Psychological Science_, 19(11), 1095–1102.
6. Murre, J. M. J., & Dros, J. (2015). Replication and analysis of Ebbinghaus' forgetting curve. _PLOS ONE_, 10(7), e0120644.
7. Ye, J. et al. (2022–2025). _A Stochastic Shortest Path Algorithm for Optimizing Spaced Repetition Scheduling_ (KDD 2022) & _FSRS-5 Technical Specification_ (open-spaced-repetition).
