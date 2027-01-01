/**
 * 类型定义
 */

/** 选项 */
export interface Option {
  text: string;
}

/**
 * 题型。
 *
 * - `judgment` / `single` / `multiple` / `blank`：刷题模式的四种题型
 * - `memory`：记忆模式的题型（只有题干和答案，用户自评「知道 / 忘记」）
 * - `subjective`：主观题 / 简答题（仅考试模式支持，交卷后人工批改）
 *
 * 所有题型走同一套注册表与 UI 机制（`src/quiz/types/`），
 * 只做刷题的地方用 `QuizQuestionType`（排除 `memory` 与 `subjective`）。
 */
export type QuestionType =
  "judgment" | "single" | "multiple" | "blank" | "memory" | "subjective";

/** 刷题模式的四种题型（不含记忆与主观题型）。 */
export type QuizQuestionType = Exclude<QuestionType, "memory" | "subjective">;

/** 考试模式支持的五种题型（含主观题，不含记忆卡片）。 */
export type ExamQuestionType = Exclude<QuestionType, "memory">;

/**
 * 题库模式。
 *
 * - `quiz`：刷题模式（名称不变，代码 `quiz` 不变）。题目带 type / options / answer，
 *   参与间隔重复算法。
 * - `memory`：记忆模式。题目是 `type: "memory"` 的记忆卡片，用户自评「知道 /
 *   模糊 / 忘记」，复习按 FSRS-5 幂律遗忘曲线与 DSR 模型调度。
 *   实现见 `src/features/memory/`，详细设计见 `docs/modes.md` 与 `docs/memory-fsrs.md`。
 * - `exam`：考试模式。支持客观题与 `subjective` 主观题，答案与分值均可选，
 *   提供计时作答、自动判分、人工批改与分数折算。实现见 `src/features/exam/`。
 */
export type BankMode = "quiz" | "memory" | "exam";

/** 新题入池顺序 */
export type QuestionOrder = "random" | "sequential";

/**
 * 题目。刷题模式与记忆模式共用这一个结构：
 * 记忆卡片是「没有 options、answer 恒为字符串」的特例。
 */
export interface Question {
  id: string;
  type: QuestionType;
  question: string;
  options?: Option[];
  answer: boolean | number[] | string | string[];
}

/**
 * 记忆模式的题目。
 *
 * 只比通用 `Question` 多一层类型收窄：`type` 固定 `"memory"`、`answer` 固定字符串。
 * 这样消费记忆题目的代码（总览、会话）不用到处断言，也能直接塞进 QuestionPreview。
 */
export interface MemoryQuestion extends Question {
  type: "memory";
  answer: string;
}

/** 考试模式作答值（与客观题答案及主观题文本共用）。 */
export type ExamAnswerValue = boolean | number[] | string | string[];

/**
 * 考试模式的题目。
 *
 * 与刷题/记忆模式的 `Question` 分离：`answer` 与 `score` 均为可选字段，
 * 这样刷题与记忆模式永远不用处理 `answer === undefined`。
 */
export interface ExamQuestion {
  id: string;
  type: ExamQuestionType;
  question: string;
  options?: Option[];
  answer?: ExamAnswerValue;
  /** 单题原始分值（正有限数）；省略时按题型使用默认分值。 */
  score?: number;
}

/** 各题库模式对应的题目类型映射。 */
export interface BankQuestionMap {
  quiz: Question;
  memory: MemoryQuestion;
  exam: ExamQuestion;
}

/** 取出某种模式下的题目类型。 */
export type BankQuestionOf<M extends BankMode> = BankQuestionMap[M];

/** 任意一种模式的题目。 */
export type BankQuestion = BankQuestionMap[BankMode];

/** 活动池中的题目 */
export interface ActivePoolItem {
  id: string;
  /** 连续答对次数 */
  consecutiveCorrect: number;
  /** 是否曾经答错过 */
  hasEverMistaken: boolean;
  /** 是否已经真正展示给用户 */
  hasBeenShown: boolean;
  /** 上次被选中的轮次 */
  lastSelectedRound: number;
  /**
   * 同步合并用的修订戳（毫秒）。同一道题在两台设备上都被答过时，
   * `consecutiveCorrect` 取戳大的那一侧——`lastSelectedRound` 是本地计数器，
   * 跨设备不可比，不能拿它当并发更新的排序依据。
   * 老数据没有这个字段 ⇒ 按 `0` 处理。
   */
  rev?: number;
}

import type { FontFamily } from "./lib/fonts";

export type { FontFamily };

/** 朗读引擎类型：端侧离线模型 或 系统内置语音 */
export type TtsProvider = "local" | "system";

/** 朗读语言 / 音色类型（按题库手动切换） */
export type TtsLanguage = "zh" | "en";

/** 端侧中文朗读音色（mili-tts） */
export type TtsChineseVoice = "suqing" | "linxi" | "luchuan";

/** 端侧英文朗读模型规格（轻量 micro ~12.4 MB / 标准 tiny ~21.4 MB） */
export type TtsEnglishModel = "micro" | "tiny";

/** 全局朗读偏好（跨题库共享，存于 GlobalSettings） */
export interface GlobalTtsSettings {
  /** 语音引擎：端侧模型 或 系统内置语音 */
  provider: TtsProvider;
  /** 端侧中文音色：suqing（苏晴）/ linxi（林溪）/ luchuan（陆川） */
  chineseVoice: TtsChineseVoice;
  /** 端侧英文模型规格：micro（轻量 ~12.4 MB）或 tiny（标准 ~21.4 MB） */
  englishModel: TtsEnglishModel;
  /** 端侧英文内置音色索引（0–7，默认 2 = nf2 News 女声） */
  englishVoice: number;
  /** 系统语音：手动指定的中文 voiceURI（空串表示自动选择） */
  systemVoiceZh: string;
  /** 系统语音：手动指定的英文 voiceURI（空串表示自动选择） */
  systemVoiceEn: string;
  /** 语速倍率（0.6–1.6，默认 1.0） */
  speed: number;
  /** 朗读音量（0–1，默认 1.0） */
  volume: number;
}

/** 按题库的朗读设置（刷题模式与记忆模式共用） */
export interface BankTtsSettings {
  /** 当前题库是否开启朗读功能 */
  enabled: boolean;
  /** 当前题库朗读语言：中文 或 英文 */
  language: TtsLanguage;
  /** 回答答案后自动朗读（不论正误） */
  autoRead: boolean;
}

/** 向后兼容别名：按题库朗读设置。 */
export type TtsSettings = BankTtsSettings;

/**
 * 全局偏好：跨题库共享，与具体题库无关。
 * 存于 general 配置（`quiz_app_general`）的 `globalSettings`。
 */
export interface GlobalSettings {
  /** 是否启用音效 */
  soundEnabled: boolean;
  /** 音效音量档位（0–1；实际输出增益为档位 × 2，100% = 旧版 200%） */
  soundVolume: number;
  /** 全局正文字体风格（非衬线体：Inter / QuizSans + Noto Sans SC；衬线体：EB Garamond / QuizSerif + Noto Serif SC） */
  fontFamily: FontFamily;
  /** 全局朗读偏好（引擎、模型规格、语速、音量） */
  tts: GlobalTtsSettings;
}

/**
 * 按题库的学习设置。
 * 存于每个题库的 `StoredState.settings`；新题库的初始值来自
 * general 配置里的 `defaultSettings`。
 */
export interface BankSettings {
  /** 活动题目池大小 */
  activePoolSize: number;
  /** 首次掌握所需连续正确次数 */
  correctStreakToMaster: number;
  /** 答错后掌握所需连续正确次数 */
  correctStreakAfterMistake: number;
  /** 新题入池模式：random=随机入池，sequential=按题库顺序入池 */
  selectionMode: QuestionOrder;
  /** 新题进入活动池后，在下一步前插入一次题目预览（适合初次了解题库） */
  notifyNewQuestionInPool: boolean;
  /** 单选 / 判断题选择答案后是否自动提交 */
  autoSubmitOnSelection: boolean;
  /** 答题正确时自动下一题 */
  autoNextOnCorrect: boolean;
  /** 填空题答错后清空作答，要求重新输入正确后才能进入下一题 */
  retryBlankOnWrong: boolean;
  /** 朗读功能设置（双模式共用） */
  tts: TtsSettings;
}

/** UI 偏好（按 bank 持久化，但和「学习算法」分开） */
export interface UiPreferences {
  /** 进度条是否聚焦学习中部分 */
  progressFocused: boolean;
  /** 活动池面板是否展开 */
  showPool: boolean;
}

// ── 记忆模式（memory） ─────────────────────────────────────────────────────────
//
// 记忆模式的进度和刷题模式共用同一个 `StoredState` 对象（同一个
// `quiz_app_state_<hash>` 键），放在可选的 `memory` 段里；题库是 quiz 时这段为空。
// 存储刻意保持精简：每道题只留 5 个字段，其余状态都由这 5 个字段推导。

/**
 * 一道题在记忆模式里的持久化状态。
 *
 * - 没有这个条目 = 未学习
 * - `state: "learning"` = 学习中（`streak` 是已经连续答对几次）
 * - `state: "reviewing"` = 复习中（`level` 是复习阶梯，`nextDue` 是下次到期日）
 * - `state: "mastered"` = 已掌握，之后不会再出现
 */
export interface MemoryProgress {
  state: "learning" | "reviewing" | "mastered";
  /**
   * 复习次数计数（从 1 开始；`learning` / `mastered` 时为 0）。
   * 老数据缺少 `stability` 时，也作为 `2^(level-1)` 的无损迁移依据。
   */
  level: number;
  /** 学习中的连续答对次数；进入复习后归 0 */
  streak: number;
  /** 下次复习到期日（本地当天 0 点的毫秒时间戳）；非复习中为 0 */
  nextDue: number;
  /** 累计答错次数（`忘记` / `记错了`），仅用于统计与学习出池分档 */
  lapses: number;
  /**
   * 学习阶段是否点过「模糊」（在 `learning` 态及出池后的首轮 `reviewing` `level <= 1` 期间保留）。
   * 供全局确定性排班（`scheduleReviewOffsets`）区分首轮顺延优先级（忘记固定 `[1,1]` / 模糊 `[1,2]` / 知道 `[1,3]`）；
   * 首次复习完成后自动清除，省略即表示未模糊过，老数据完全兼容。
   */
  fuzzy?: boolean;
  /**
   * FSRS 记忆稳定性 S（天）：可提取性从 100% 降至 90% 所需的天数。
   * 仅 `reviewing` 状态有效；老数据缺失时由 `level` 按 `2^(level-1)` 无损推导。
   */
  stability?: number;
  /**
   * FSRS 卡片难度 D（1–10）。
   * 仅 `reviewing` 状态有效；老数据缺失时由默认初始难度与 `lapses` 无损推导。
   */
  difficulty?: number;
  /**
   * 最近一次进入或完成复习的学习日锚点（本地当天 0 点毫秒戳）。
   * 用于计算实际经过天数（支持逾期增益）；老数据缺失时由 `nextDue - stability` 反推。
   */
  lastReview?: number;
  /**
   * 这条进度最后一次被改动的时刻（毫秒）。**合并并发更新时唯一的排序依据**
   * （见 `src/lib/rev.ts`：没有它就只能拿 `level` 当替身，而 `level` 既不是时钟
   * 也不单调，会反复制造「复习完又被拽回到期」这一族 bug）。
   *
   * - 由 `MemorySession.writeProgress` 统一盖章（唯一收口）；
   * - 从云端拉回来 / 合并出来的那份**原样保留**，绝不重盖，否则永不收敛；
   * - 老数据没有这个字段 ⇒ 当作 `0`（早于任何带戳的改动）。
   */
  rev?: number;
}

/** 按题目 id 索引的记忆进度表。 */
export type MemoryProgressMap = Record<string, MemoryProgress>;

/**
 * 记忆模式特有的按题库设置（FSRS 复习计划）。
 *
 * 「连对几次算学会 / 学习顺序」直接复用刷题模式的 `BankSettings`
 * （`correctStreakToMaster` / `selectionMode`）。学习池大小与本轮目标共用
 * `roundTarget`，不再单独使用 `activePoolSize`。
 *
 * - `graduateReviews`：掌握阈值次数（2–7，默认 4）；结合 `targetRetention` 由 FSRS-5
 *   推导出实际毕业所需的记忆稳定期阈值（普通卡一路答对恰好在该次数毕业）
 * - `targetRetention`：目标记忆留存率（0.80–0.95，默认 0.90），决定 FSRS 间隔疏密
 * - `roundTarget`：一轮学习要掌握几题才算这一轮结束（默认 5）
 *
 * 老数据里的 `graduateLevel` / `graduateDays` 会在 `sanitizeMemorySettings` 中无损迁移。
 */
export interface MemoryBankSettings {
  graduateReviews: number;
  targetRetention: number;
  roundTarget: number;
  /**
   * 每轮限定题数：开轮时挑一批卡（数量 = `roundTarget`）就把这一轮的题定死，
   * 学会一道**不再补**新题进来，这一批学完本轮就结束。
   *
   * 关掉（默认）是「每掌握一题就补一题」的老规矩：活动池始终是满的，
   * 于是刷到后面必然会碰见这一轮才第一次见到的新卡。打开之后「这次就刷这几道」
   * 才是确定的——固定下来的那批 id 就是 `MemoryLearningSession.round.cardIds`。
   */
  lockRoundPool: boolean;
}

/**
 * 一个学习日：`YYYYMMDD` 整数（见 `@/features/memory/day`）。
 *
 * 只由本地日历决定，和时区偏移无关；比较大小就是比较日期。
 * 与 `nextDue` 分工：这个回答「哪一天」，`nextDue` 回答「什么时候到期」。
 */
export type DayKey = number;

/**
 * 记忆模式「学习轮」的全部状态 —— **一轮就是这一个对象**。
 *
 * 以前一轮是六份字段拼的（目标 / 已掌握数 / 池子 / 池子暂存位 / 这一批是谁 /
 * 每道卡的轮内连对），彼此不知道对方，于是「结束本轮」要记得把五样一起清零、
 * 「学完一轮」要记得把目标收回……漏一样就是一个说不清的 bug（用户报的
 * 「设 5 题、学到第 3 题就结束」正是目标与池子对不上账）。
 *
 * 现在只留这一份，并保证三条不变式（构造 / 读盘时都成立，见
 * `@/features/memory/round`）：
 *
 *   1. `masteredIds ⊆ cardIds`
 *   2. `1 ≤ goal ≤ cardIds.length` —— 目标不会超过这一批真能学出来的数量
 *   3. 池子 = `cardIds - masteredIds`（`MemorySession.syncPoolToRound` 按它重建）
 *
 * 它现在住在 `MemoryLearningSession.round` 里，跟着整份学习会话一起同步：
 * 换设备时接着同一轮继续，不再「各挑各的批」。
 */
export interface MemoryRoundState {
  /** 本轮目标（开轮时按「设置」与「这一批有几道」取小，中途只降不升） */
  goal: number;
  /** 本轮这一批卡（顺序即挑选顺序；「每掌握一题就补一题」时会往后长） */
  cardIds: string[];
  /** 本轮已掌握的卡（一定是 `cardIds` 的子集） */
  masteredIds: string[];
  /**
   * 本轮答过几次（学习流每提交一次自评 +1，复习不算）。
   *
   * 只回答一个问题：**这一轮到底动过没有**。退出时据此决定要不要把这一轮
   * 丢掉——不能拿「这批卡里有没有进度」当判据：那几张卡可能是上一轮留下的
   * 「学到一半」（跨轮继承连对），跟这一轮学没学过没关系。
   *
   * 老数据没有这个字段 → 按 0 读，即「还没答过」（连对留在 `progress` 里，
   * 只是这一轮的挑题作废，不会丢进度）。
   */
  answers: number;
}

/**
 * 学习会话：一轮学习 + 这一轮的队列 + 屏上那张卡。
 *
 * 一轮可以跨天（学到一半关掉，第二天接着学），所以 `day` 只记录开轮日，
 * **不是**过期依据；只有「学完一轮」或「结束本轮」才删掉这份记录。
 */
export interface MemoryLearningSession {
  /**
   * 这一轮的身份。两台设备同步时用它判断「是不是同一轮」：
   * 同一个 id 才按字段合并，不同 id 只能整轮取新的那一份。
   */
  id: string;
  /** 开轮时的学习日（只用于展示 / 诊断） */
  day: DayKey;
  /** 目标 / 这一批 / 已掌握 */
  round: MemoryRoundState;
  /** 还没出完的卡（队头 = 下一张） */
  queue: string[];
  /** 屏上那张卡（`null` = 还没出题） */
  currentId: string | null;
  /** 屏上那张卡是否已经答过（答案页）；恢复时据此决定要不要先结算 */
  answered: boolean;
  /** 合并用的修订戳 */
  rev: number;
}

/** 单张卡在本轮复习中已结算的降级记录（基准状态 + 本轮最严重档位）。 */
export interface MemoryReviewPenalty {
  kind: "fuzzy" | "forget";
  base: MemoryProgress;
}

/**
 * 当天的复习会话：队列 + 过关 / 碰过 + 连对目标 + 轮内连对。
 *
 * 它回答三件 `memory.progress` 回答不了的事：
 *   - 今天这一轮还剩哪些卡（`queue`）
 *   - 今天已经真正过关几道（`doneIds`，进度条分子）
 *   - 答错后每张卡还要连对几次、已经连对几次（`targets` / `streaks`）
 *
 * `day` 是过期依据：跨过凌晨 5 点后计数归零，今天要复习哪些卡由
 * `reviewQueueToday` 重新算（`nextDue` ≤ 今天的 + 今天还没补完连对的）。
 * **`queue` 只是「上次排的顺序 / 停在哪张」，不是计划本身**——不能拿它的长度
 * 当进度条分母，否则跨天续做时会留着已经推到未来的卡
 * （「首页说 3 道、点进去 39 道」）。
 */
export interface MemoryReviewSession {
  day: DayKey;
  /** 还没过的卡（队头 = 下一张） */
  queue: string[];
  /** 屏上那张卡 */
  currentId: string | null;
  /** 屏上那张卡是否已经答过 */
  answered: boolean;
  /** 连对达标、真正过关的卡（进度条分子） */
  doneIds: string[];
  /** 今天答过的卡（含忘记 / 模糊；只用于「今天看过几张」这类统计） */
  touchedIds: string[];
  /** 未过关卡的连对目标（答错 / 模糊后提到 N） */
  targets: Record<string, number>;
  /** 本轮降级过的卡（完成时不推进掌握阶梯） */
  failed: string[];
  /** 本轮每张卡已经连对几次（复习轮内计数，不再写进 `progress.streak`） */
  streaks: Record<string, number>;
  /**
   * 本轮每张卡已结算的降级快照与最严重档位（`fuzzy` < `forget`）。
   * 持久化后，跨刷新 / 换设备仍能正确执行 `模糊 → 忘记` 升级结算。
   */
  penalties?: Record<string, MemoryReviewPenalty>;
  /** 合并用的修订戳 */
  rev: number;
}

/** 记忆模式的两份会话记录；没有进行中的会话时整个字段不存在。 */
export interface MemorySessionsState {
  learning?: MemoryLearningSession;
  review?: MemoryReviewSession;
}

/** `StoredState.memory` 的结构。 */
export interface MemoryStoredState {
  progress: MemoryProgressMap;
  settings: MemoryBankSettings;
  /** 进行中的学习 / 复习会话；默认不存在，按需创建。 */
  sessions?: MemorySessionsState;
  /**
   * 最近一次「学完一轮」发生在哪个学习日。
   *
   * 首页据此把学习入口降一档颜色：今天已经学过一轮 → 按钮不再是加重色，
   * 但**仍然可以点**（点了就是加学一轮）。跨过凌晨 5 点自然失效，
   * 不需要额外清理（只做「是不是今天」的比较）。
   */
  learnedDay?: DayKey;
}

/**
 * 刷题模式的「屏上会话」——只回答一件事：**刷新 / 换设备之后屏上该是什么**。
 *
 * 它不是进度：连对、掌握、池子都在 `StoredState` 的顶层字段里。这里存的只是
 * 「停在哪一道、这一道答到哪一步」，所以要跟着同步（换设备接着答），但**不进
 * 进度备份**（`exportProgress` 只装长期进度）。
 *
 * 为什么判分页也要恢复：用户答完一道题、切个设备打开，看到的应该是同一道题的
 * 答案页，而不是被重新抽一道。代价是「视作正确」需要判分前快照，快照不落盘
 * （它是一整份 `RuntimeState`），所以恢复之后那个入口不再可用。
 */
interface QuizSessionBase {
  /** 屏上那道题的 id（一定在题库里；净化时校验） */
  currentId: string;
  /** 作答草稿：答案页要显示「你选了什么」，所以必须一起存 */
  selectedAnswers: number[];
  blankAnswerInputs: string[];
  /** 选项乱序（每个位置对应的原题下标）；答案页按同一顺序展示才有意义 */
  optionOrder: number[];
  /** 上一道**真正出过**的题：加权选题要避开它（不落盘的话刷新就可能重复出） */
  lastAskedId?: string;
  rev: number;
}

export type QuizSessionState =
  | (QuizSessionBase & {
      /** 屏上是题干页（等作答） */
      phase: "asking";
    })
  | (QuizSessionBase & {
      /** 屏上是填空题答错后的订正重填页（提交只判对错，不重复结算算法） */
      phase: "retrying";
    })
  | (QuizSessionBase & {
      /** 屏上是答案页（已判分） */
      phase: "judged";
      /** 判分对错（仅 `phase === "judged"` 存在） */
      correct: boolean;
    });

// ── 考试模式（exam） ───────────────────────────────────────────────────────────

/** 考试模式划重点目标区域：题干或第 N 个选项。 */
export type ExamHighlightTarget = "stem" | `option:${number}`;

/** 考试模式中的文本划重点标记。 */
export interface ExamHighlight {
  id: string;
  /** 目标区域：`"stem"` 或 `"option:<index>"` */
  target: ExamHighlightTarget;
  /** 字符偏移（UTF-16 索引） */
  start: number;
  end: number;
  /** 划选的原文片段 */
  text: string;
}

/** 单题批改结果。 */
export interface ExamGrade {
  status: "correct" | "wrong" | "partial" | "pending";
  score: number;
  maxScore: number;
  source: "auto" | "manual";
}

/** 考试配置（时间与总分折算）。 */
export interface ExamConfig {
  /** 考试时长（分钟）；`null` 表示不限时 */
  durationMinutes: number | null;
  /** 目标满分（折算后总分）；`null` 表示按原始分 1:1 计分 */
  targetMaxScore: number | null;
}

/** 进行中的考试作答现场（仅存于本机 `ExamStoredState.activeAttempt`）。 */
export interface ExamAttempt {
  id: string;
  startedAt: number;
  config: ExamConfig;
  answers: Record<string, ExamAnswerValue>;
  markedIds: string[];
  highlights: Record<string, ExamHighlight[]>;
  currentId: string | null;
  timeUpPrompted: boolean;
  elapsedMs: number;
}

/** 已交卷归档的考试记录（倒序存于 `ExamStoredState.records`）。 */
export interface ExamRecord {
  id: string;
  startedAt: number;
  submittedAt: number;
  finishedAt: number;
  config: ExamConfig;
  answers: Record<string, ExamAnswerValue>;
  markedIds: string[];
  highlights: Record<string, ExamHighlight[]>;
  grades: Record<string, ExamGrade>;
  elapsedMs: number;
}

/** `StoredState.exam` 的结构。 */
export interface ExamStoredState {
  activeAttempt?: ExamAttempt;
  records: ExamRecord[];
  defaultConfig: ExamConfig;
  /** 单选 / 判断题选择答案后自动跳到下一题（默认 `false`）。 */
  autoNextOnSelection?: boolean;
}

/** 持久化存储的状态 */
export interface StoredState {
  /** 已掌握的题目 ID */
  masteredIds: string[];
  /**
   * 已掌握题目的错误记录。key 为题目 ID，value=true 表示掌握前曾答错。
   *
   * 旧版进度没有这个字段；缺失时按 false 处理。
   */
  masteredMistakes?: Record<string, boolean>;
  /** 活动题目池 */
  activePool: ActivePoolItem[];
  /** 当前轮次 */
  currentRound: number;
  /** 题型筛选 */
  filterType: QuestionType | "all";
  /** 用户设置（学习算法相关，按题库） */
  settings: BankSettings;
  /** UI 偏好（不影响学习算法） */
  ui: UiPreferences;
  /**
   * 刷题模式的屏上会话（停在哪一道、答到哪一步）。首页 / 记忆模式题库不存在。
   *
   * 与 `memory.sessions` 同一套思路，只是刷题模式没有「轮」的概念，所以只有
   * 一条「屏上这道」的记录。
   */
  quizSession?: QuizSessionState;
  /**
   * 「重置进度」的修订戳。
   *
   * `masteredIds` 只涨不落（highWaterSet），所以一次重置在合并时会被另一台
   * 设备的旧值**复活**——这是以前就存在的取舍。现在重置会盖一个戳，合并时
   * 「戳更大的一侧」整段赢：比它旧的 `masteredIds` / `masteredMistakes` 不再
   * 参与并集，`activePool` 里比它旧的条目也丢掉。
   *
   * 代价（有意接受）：重置后在**另一台**设备上新掌握的题会被这一次覆盖丢掉
   * （`masteredIds` 没有逐条时间戳，分不出「重置前」和「重置后新增」）。
   * 重置是一条「清空一切」的强操作，这个取舍比「旧进度无限复活」好。
   */
  resetRev?: number;
  /**
   * 记忆模式的进度、设置与进行中的会话。刷题模式题库没有这个字段。
   *
   * 放在同一个 StoredState 里是为了少一个存储键：`StoredState` 本身是
   * mode-agnostic 的容器，两种模式互不读对方的段。
   */
  memory?: MemoryStoredState;
  /**
   * 考试模式的当前作答、历史记录与默认配置。非考试题库没有这个字段。
   */
  exam?: ExamStoredState;
}

/** 运行时状态（包含计算出的待学习题目） */
export interface RuntimeState extends StoredState {
  masteredMistakes: Record<string, boolean>;
  /** 待学习的题目（运行时计算，不存储） */
  pendingIds: string[];
}

/** 统计信息 */
export interface Stats {
  /** 已掌握题目数 */
  mastered: number;
  /** 学习中题目数（活动池中） */
  learning: number;
  /** 待学习题目数 */
  pending: number;
  /** 总题目数 */
  total: number;
}
