import { expect, test, type Page } from "@playwright/test";

const GENERAL_KEY = "quiz_app_general";
const QUESTIONS_PREFIX = "quiz_app_questions_";
const STATE_PREFIX = "quiz_app_state_";
const SYNC_CONFIG_KEY = "quiz_app_sync_config";

interface SeedBank {
  id: string;
  name: string;
  mode: "quiz" | "memory";
  questions: unknown[];
  state?: unknown;
}

async function seedApp(
  page: Page,
  options: {
    banks: SeedBank[];
    activeBank?: string;
    syncConfig?: Record<string, unknown>;
  },
): Promise<void> {
  await page.addInitScript(
    ({
      banks,
      activeBank,
      syncConfig,
      GENERAL_KEY,
      QUESTIONS_PREFIX,
      STATE_PREFIX,
      SYNC_CONFIG_KEY,
    }) => {
      if (sessionStorage.getItem("__e2e_seeded__")) return;
      sessionStorage.setItem("__e2e_seeded__", "1");
      localStorage.clear();

      const library = banks.map((b, i) => ({
        id: b.id,
        name: b.name,
        mode: b.mode,
        count: b.questions.length,
        addedAt: 1700000000000 + i,
      }));
      localStorage.setItem(
        GENERAL_KEY,
        JSON.stringify({
          activeBank: activeBank ?? banks[0]?.id ?? null,
          library,
          defaultSettings: {},
          globalSettings: { soundEnabled: false },
        }),
      );
      for (const b of banks) {
        localStorage.setItem(
          QUESTIONS_PREFIX + b.id,
          JSON.stringify(b.questions),
        );
        if (b.state !== undefined) {
          localStorage.setItem(STATE_PREFIX + b.id, JSON.stringify(b.state));
        }
      }
      if (syncConfig) {
        localStorage.setItem(SYNC_CONFIG_KEY, JSON.stringify(syncConfig));
      }
    },
    {
      banks: options.banks,
      activeBank: options.activeBank,
      syncConfig: options.syncConfig,
      GENERAL_KEY,
      QUESTIONS_PREFIX,
      STATE_PREFIX,
      SYNC_CONFIG_KEY,
    },
  );
}

test.describe("核心真浏览器 E2E 冒烟", () => {
  test("1. 刷题填空添加含元字符的等价答案（F = ma）后留在反馈页且转义生效", async ({
    page,
  }) => {
    const bankId = "quizbank00000001";
    await seedApp(page, {
      banks: [
        {
          id: bankId,
          name: "物理填空",
          mode: "quiz",
          questions: [
            {
              id: "b1",
              type: "blank",
              question: "牛顿第二定律公式是 ___",
              answer: "force equals mass times acceleration",
            },
            {
              id: "b2",
              type: "blank",
              question: "重力加速度符号是 ___",
              answer: "g",
            },
          ],
          state: {
            masteredIds: [],
            masteredMistakes: {},
            activePool: [
              {
                id: "b1",
                consecutiveCorrect: 0,
                hasEverMistaken: false,
                hasBeenShown: true,
                lastSelectedRound: 1,
                rev: 1,
              },
            ],
            currentRound: 1,
            filterType: "all",
            settings: {
              activePoolSize: 25,
              correctStreakToMaster: 3,
              correctStreakAfterMistake: 4,
              selectionMode: "sequential",
              notifyNewQuestionInPool: false,
              autoSubmitOnSelection: true,
              autoNextOnCorrect: false,
              retryBlankOnWrong: false,
            },
            ui: { progressFocused: false, showPool: false },
            quizSession: {
              currentId: "b1",
              phase: "asking",
              selectedAnswers: [],
              blankAnswerInputs: [""],
              optionOrder: [],
              rev: 1,
            },
          },
        },
      ],
    });

    await page.goto("/");
    const input = page.locator("input.blank-input").first();
    await expect(input).toBeVisible();

    // 避开题目刚展示时的防误触冷却窗口，输入含元字符 `=` 的等价答案并提交（首次判错）
    await page.waitForTimeout(450);
    await input.fill("F = ma");
    await page.getByRole("button", { name: "提交答案" }).click();

    // 点击「将我的作答加为等价答案」并在确认弹窗点击「确认」
    const addBtn = page.getByRole("button", { name: "将我的作答加为等价答案" });
    await expect(addBtn).toBeVisible();
    await addBtn.click();
    const confirmBtn = page.getByRole("button", { name: "确认" });
    await expect(confirmBtn).toBeVisible();
    await confirmBtn.click();

    // 必须留在判分页（不被 updateBank 重置为空表单），且「下一题」按钮可见
    await expect(page.getByRole("button", { name: /下一题/ })).toBeVisible();
    await expect(page.locator("input.blank-input").first()).toHaveValue(
      "F = ma",
    );

    // 校验盘上题库已转义写入 `F \= ma`
    const savedQuestions = await page.evaluate(
      (key) => JSON.parse(localStorage.getItem(key) ?? "[]"),
      QUESTIONS_PREFIX + bankId,
    );
    expect(savedQuestions[0].answer).toContain("F \\= ma");
  });

  test("2. 记忆模式：旧 0/1 学习轮自动对齐为 0/3，聚焦「忘记」按 Enter 不被劫持判「知道」", async ({
    page,
  }) => {
    const bankId = "membank000000001";
    await seedApp(page, {
      banks: [
        {
          id: bankId,
          name: "计基概念",
          mode: "memory",
          questions: [
            {
              id: "m1",
              type: "memory",
              question: "什么是缓存局部性？",
              answer: "时间局部性与空间局部性",
            },
            {
              id: "m2",
              type: "memory",
              question: "什么是虚拟内存？",
              answer: "按需分页的地址抽象",
            },
            {
              id: "m3",
              type: "memory",
              question: "什么是流水线冒险？",
              answer: "结构、数据与控制冒险",
            },
            {
              id: "m4",
              type: "memory",
              question: "什么是中断？",
              answer: "外部异步事件触发的上下文切换",
            },
          ],
          state: {
            masteredIds: [],
            masteredMistakes: {},
            activePool: [],
            currentRound: 1,
            filterType: "all",
            settings: {
              activePoolSize: 25,
              correctStreakToMaster: 1,
              correctStreakAfterMistake: 2,
              selectionMode: "sequential",
              notifyNewQuestionInPool: false,
              autoSubmitOnSelection: true,
              autoNextOnCorrect: false,
              retryBlankOnWrong: false,
            },
            ui: { progressFocused: false, showPool: false },
            memory: {
              progress: {
                m1: {
                  state: "learning",
                  level: 0,
                  streak: 0,
                  nextDue: 0,
                  lapses: 0,
                  fuzzy: true,
                  rev: 1,
                },
              },
              settings: {
                graduateReviews: 4,
                targetRetention: 0.9,
                roundTarget: 3,
                lockRoundPool: false,
              },
              sessions: {
                learning: {
                  id: "old-round",
                  day: 20261224,
                  round: {
                    goal: 1,
                    cardIds: ["m1"],
                    masteredIds: [],
                    answers: 1,
                  },
                  queue: ["m1"],
                  currentId: "m1",
                  answered: false,
                  rev: 1,
                },
              },
            },
          },
        },
      ],
    });

    await page.goto("/");

    // 首页自动把旧 0/1 对齐为 0/3，无需手动「结束本轮」
    await expect(page.getByText("接着上一轮 · 已掌握 0 / 3")).toBeVisible();

    // 进入学习轮
    await page.getByRole("button", { name: /学习新的题目/ }).click();
    await expect(page.getByText("什么是缓存局部性？")).toBeVisible();

    // 聚焦「忘记」按钮并按 Enter：必须按「忘记」计（lapses + 1），不能被劫持成「知道」
    const forgetBtn = page.getByRole("button", { name: "忘记" });
    await forgetBtn.focus();
    await page.keyboard.press("Enter");

    await expect(page.getByText("时间局部性与空间局部性")).toBeVisible();
    const stateAfterForget = await page.evaluate(
      (key) => JSON.parse(localStorage.getItem(key) ?? "{}"),
      STATE_PREFIX + bankId,
    );
    expect(stateAfterForget.memory.progress.m1.state).toBe("learning");
    expect(stateAfterForget.memory.progress.m1.lapses).toBe(1);
  });

  test("3. 非聚焦设置弹窗打开时按 Space / 1 不会穿透操作背后题目", async ({
    page,
  }) => {
    const bankId = "quizmodal0000001";
    await seedApp(page, {
      banks: [
        {
          id: bankId,
          name: "单选测试",
          mode: "quiz",
          questions: [
            {
              id: "s1",
              type: "single",
              question: "1 + 1 等于几？",
              options: [
                { text: "1" },
                { text: "2" },
                { text: "3" },
                { text: "4" },
              ],
              answer: [1],
            },
          ],
        },
      ],
    });

    await page.goto("/");
    await expect(page.getByText("1 + 1 等于几？")).toBeVisible();

    // 用快捷键打开当前题库设置（LazyDialog 非 compact 阻止自动聚焦，焦点留在 body）
    await page.keyboard.press("ControlOrMeta+i");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();

    // 直接按 1 和 Space：绝不能穿透提交背后单选题
    await page.keyboard.press("1");
    await page.keyboard.press("Space");

    await expect(dialog).toBeVisible();
    const stateRaw = await page.evaluate(
      (key) => localStorage.getItem(key),
      STATE_PREFIX + bankId,
    );
    expect(stateRaw).toBeNull();
  });

  test("4. SwapFade 200ms 内快速连切 A → B → A → B 不出现双层并排腰斩视口", async ({
    page,
  }) => {
    await seedApp(page, {
      banks: [
        {
          id: "swapbank0000000a",
          name: "题库 Alpha",
          mode: "memory",
          questions: [
            { id: "a1", type: "memory", question: "Alpha Q1", answer: "A1" },
          ],
        },
        {
          id: "swapbank0000000b",
          name: "题库 Beta",
          mode: "memory",
          questions: [
            { id: "b1", type: "memory", question: "Beta Q1", answer: "B1" },
          ],
        },
      ],
      activeBank: "swapbank0000000a",
    });

    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "题库 Alpha" }),
    ).toBeVisible();

    const btnA = page.getByRole("button", { name: /题库 Alpha/ }).first();
    const btnB = page.getByRole("button", { name: /题库 Beta/ }).first();

    // 200ms 内快速连切 A → B → A → B
    await btnB.click();
    await page.waitForTimeout(50);
    await btnA.click();
    await page.waitForTimeout(50);
    await btnB.click();

    // 切完瞬间检查离场层：所有带 data-swap-leaving 的节点必须是 position: absolute
    const leavingCheck = await page.evaluate(() => {
      const leaving = Array.from(
        document.querySelectorAll<HTMLElement>("[data-swap-leaving]"),
      );
      return leaving.map((el) => ({
        position: el.style.position,
        pointerEvents: el.style.pointerEvents,
      }));
    });
    for (const item of leavingCheck) {
      expect(item.position).toBe("absolute");
      expect(item.pointerEvents).toBe("none");
    }

    // 过渡结束后只剩唯一主屏，且显示题库 Beta
    await page.waitForTimeout(350);
    await expect(
      page.getByRole("heading", { name: "题库 Beta" }),
    ).toBeVisible();
    const remainingLeaving = await page.locator("[data-swap-leaving]").count();
    expect(remainingLeaving).toBe(0);
  });

  test("5. 总览热力图微滚缩放态下点击右侧格不偏左，且批选在搜索过滤后自动剪枝", async ({
    page,
  }) => {
    const bankId = "overviewbank0001";
    const questions = Array.from({ length: 60 }, (_, i) => ({
      id: `q${i + 1}`,
      type: "memory" as const,
      question: `知识点 ${i + 1}`,
      answer: `答案 ${i + 1}`,
    }));
    await seedApp(page, {
      banks: [{ id: bankId, name: "大题库", mode: "memory", questions }],
    });

    await page.goto("/");
    await page.keyboard.press("ControlOrMeta+o");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();

    // 1) 微滚总览列表使顶部热力图进入缩放态（scale < 1），再点击热力图最右列首格
    await dialog.evaluate((el) => {
      const scrollable = Array.from(el.querySelectorAll<HTMLElement>("*")).find(
        (node) => node.scrollHeight > node.clientHeight + 40,
      );
      if (scrollable) {
        scrollable.scrollTop = 55;
        scrollable.dispatchEvent(new Event("scroll"));
      }
    });
    await page.waitForTimeout(150);

    const grid = dialog.getByRole("img", { name: /卡片热力图/ });
    const box = await grid.boundingBox();
    expect(box).not.toBeNull();
    if (box) {
      // 点击最右一列靠近顶部的位置（60 题 / 5 行 = 12 列，最右列是 q56..q60）
      await grid.click({ position: { x: Math.max(4, box.width - 6), y: 6 } });
      await expect(dialog.getByText("知识点 56")).toBeVisible();
    }

    // 2) 进入管理态勾选当前视口首张卡，搜索过滤隐藏它，再清空搜索 → 已被剪枝不再复活勾选
    await dialog.getByRole("tab", { name: "管理卡片" }).click();
    await expect(dialog.getByRole("button", { name: "全选" })).toBeVisible();
    // 等待热力图平滑滚动与「管理卡片」工具栏展开动画落停，避免虚拟列表几何偏移
    await dialog.evaluate(async (el) => {
      const scroller = Array.from(el.querySelectorAll<HTMLElement>("*")).find(
        (node) => node.scrollHeight > node.clientHeight + 40,
      );
      if (!scroller) return;
      let stableFrames = 0;
      let lastTop = scroller.scrollTop;
      let lastHeight = scroller.clientHeight;
      while (stableFrames < 4) {
        await new Promise((r) => requestAnimationFrame(r));
        const currTop = scroller.scrollTop;
        const currHeight = scroller.clientHeight;
        if (
          Math.abs(currTop - lastTop) < 0.5 &&
          Math.abs(currHeight - lastHeight) < 0.5
        ) {
          stableFrames += 1;
        } else {
          stableFrames = 0;
          lastTop = currTop;
          lastHeight = currHeight;
        }
      }
    });
    const firstCheckbox = dialog.getByRole("checkbox").first();
    await expect(firstCheckbox).toBeVisible();
    const targetLabel = await firstCheckbox.getAttribute("aria-label");
    expect(targetLabel).toBeTruthy();
    const targetCheckbox = dialog.getByRole("checkbox", { name: targetLabel! });
    await targetCheckbox.click();
    await expect(targetCheckbox).toBeChecked();

    const searchInput = dialog.getByPlaceholder(/搜索/);
    await searchInput.fill("__nomatch__");
    await page.waitForTimeout(100);
    await searchInput.fill("");
    await page.waitForTimeout(100);

    // 清空搜索后，已选计数回到 0（显示默认提示文案，无残留勾选）
    await expect(
      dialog.getByText("勾选项目可批量删除、调整进度或另存为新题库"),
    ).toBeVisible();
  });

  test("6. 双标签页真实 StorageEvent：Tab 1 创建 Gist 后 Tab 2 自动同步 gistId 不重复建库", async ({
    context,
  }) => {
    let postCount = 0;
    let storedGistFiles: Record<string, { content: string }> = {};

    await context.route("https://gitee.com/api/v5/gists**", async (route) => {
      const req = route.request();
      const method = req.method();
      const url = req.url();

      if (method === "POST" && url.includes("/v5/gists")) {
        postCount += 1;
        const body = req.postDataJSON() as {
          files: Record<string, { content: string }>;
        };
        storedGistFiles = { ...body.files };
        await route.fulfill({
          status: 201,
          contentType: "application/json",
          body: JSON.stringify({
            id: "gist_shared_001",
            html_url: "https://gitee.com/test/codes/gist_shared_001",
            description: "quiz-app sync",
            updated_at: new Date().toISOString(),
            files: storedGistFiles,
          }),
        });
        return;
      }

      if (method === "GET" && url.includes("/v5/gists/gist_shared_001")) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            id: "gist_shared_001",
            html_url: "https://gitee.com/test/codes/gist_shared_001",
            description: "quiz-app sync",
            updated_at: new Date().toISOString(),
            files: storedGistFiles,
          }),
        });
        return;
      }

      if (method === "PATCH" && url.includes("/v5/gists/gist_shared_001")) {
        const body = req.postDataJSON() as {
          files: Record<string, { content: string } | null>;
        };
        for (const [k, v] of Object.entries(body.files)) {
          if (v === null) delete storedGistFiles[k];
          else storedGistFiles[k] = v;
        }
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            id: "gist_shared_001",
            html_url: "https://gitee.com/test/codes/gist_shared_001",
            description: "quiz-app sync",
            updated_at: new Date().toISOString(),
            files: storedGistFiles,
          }),
        });
        return;
      }

      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: "[]",
      });
    });

    const tab1 = await context.newPage();
    await seedApp(tab1, {
      banks: [
        {
          id: "syncbank00000001",
          name: "同步测试库",
          mode: "memory",
          questions: [
            { id: "q1", type: "memory", question: "Q1", answer: "A1" },
          ],
        },
      ],
      syncConfig: {
        enabled: true,
        autoSync: false,
        token: "fake-token-123",
        gistId: "",
        gistUrl: "",
      },
    });
    await tab1.goto("/");
    await expect(
      tab1.getByRole("heading", { name: "同步测试库" }),
    ).toBeVisible();

    // 打开 Tab 2（共享同一个 localStorage，初始 gistId 均为空）
    const tab2 = await context.newPage();
    await tab2.goto("/");
    await expect(
      tab2.getByRole("heading", { name: "同步测试库" }),
    ).toBeVisible();

    // Tab 1 按 ⌘Y 触发首次同步，创建 Gist 并写回 localStorage
    await tab1.keyboard.press("ControlOrMeta+y");
    await expect
      .poll(() =>
        tab1.evaluate(
          (key) => JSON.parse(localStorage.getItem(key) ?? "{}").gistId,
          SYNC_CONFIG_KEY,
        ),
      )
      .toBe("gist_shared_001");
    expect(postCount).toBe(1);

    // 给 StorageEvent 一点传播时间，然后在 Tab 2 按 ⌘Y 同步：必须复用 gist_shared_001，绝不第二次 POST
    await tab2.waitForTimeout(200);
    await tab2.keyboard.press("ControlOrMeta+y");
    await tab2.waitForTimeout(400);
    expect(postCount).toBe(1);
  });
});
