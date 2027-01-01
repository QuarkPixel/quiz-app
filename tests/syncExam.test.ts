import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  STORAGE_KEY_GENERAL,
  STORAGE_PREFIX_QUESTIONS,
  STORAGE_PREFIX_STATE,
} from "@/config";
import { ExamSession } from "@/features/exam/ExamSession.svelte";
import { activeWork } from "@/features/sync/activeWork.svelte";
import { SyncConfigStore } from "@/features/sync/config.svelte";
import { SyncEngine } from "@/features/sync/engine.svelte";
import * as localBackup from "@/features/sync/localBackup";
import { decodePayload, encodePayload } from "@/features/sync/payload";
import { installStorageHook, loadSyncMeta } from "@/features/sync/storage";
import {
  shardFileName,
  shardIndexOf,
  type ShardSnapshot,
} from "@/features/sync/types";
import type { ExamQuestion, ExamStoredState, StoredState } from "@/types";
import {
  FAKE_GITEE_BASE,
  FakeGitee,
  resetSyncSingletons,
} from "./helpers/syncSupport";

const BANK_ID = "ee11223344556677";

const EXAM_QUESTIONS: ExamQuestion[] = [
  {
    id: "q1",
    type: "judgment",
    question: "1 + 1 = 2",
    answer: true,
    score: 10,
  },
  {
    id: "q2",
    type: "single",
    question: "选 B",
    options: [{ text: "A" }, { text: "B" }],
    answer: [1],
    score: 10,
  },
];

function seedExamBank(bankId = BANK_ID): void {
  localStorage.setItem(
    STORAGE_PREFIX_QUESTIONS + bankId,
    JSON.stringify(EXAM_QUESTIONS),
  );
  localStorage.setItem(
    STORAGE_KEY_GENERAL,
    JSON.stringify({
      activeBank: bankId,
      defaultSettings: {},
      globalSettings: {},
      library: [
        {
          id: bankId,
          name: "模拟考试卷",
          mode: "exam",
          count: EXAM_QUESTIONS.length,
          addedAt: 1,
        },
      ],
    }),
  );
}

async function readCloudExamState(
  fake: FakeGitee,
  gistId: string,
  bankId = BANK_ID,
): Promise<ExamStoredState | undefined> {
  const shardName = shardFileName(shardIndexOf(bankId));
  const encoded = fake.filesOf(gistId)[shardName];
  if (!encoded) return undefined;
  const decoded = await decodePayload(encoded);
  if (!decoded) return undefined;
  const shard = JSON.parse(decoded) as ShardSnapshot;
  const state = shard.banks[bankId]?.state as StoredState | undefined;
  return state?.exam;
}

describe("Exam Mode ↔ Cloud Sync 回归护栏", () => {
  let clock = 1_700_000_000_000;
  let fake: FakeGitee;
  let store: SyncConfigStore;
  let engine: SyncEngine;
  let leaveActiveWork: (() => void) | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    clock = 1_700_000_000_000;
    vi.setSystemTime(clock);
    resetSyncSingletons();
    sessionStorage.clear();
    fake = new FakeGitee({ now: () => Date.now() });
    vi.stubGlobal("fetch", fake.fetch);
    store = new SyncConfigStore();
    engine = new SyncEngine(store, FAKE_GITEE_BASE);
    installStorageHook();
  });

  afterEach(() => {
    leaveActiveWork?.();
    leaveActiveWork = null;
    engine.dispose();
    resetSyncSingletons();
    sessionStorage.clear();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test("交卷后同步完成与重读：保持归档状态，绝不跳回答题模式；10 秒计时器落盘不把引擎标脏或上传 activeAttempt", async () => {
    seedExamBank();
    store.update({ enabled: true, token: "tok", autoSync: true });
    engine.init();

    // 首次同步建立基准（先持久化一次默认配置以对齐初始 StoredState）
    leaveActiveWork = activeWork.enter(BANK_ID);
    const session = new ExamSession(BANK_ID, EXAM_QUESTIONS);
    session.updateDefaultConfig({ durationMinutes: 60 });
    await engine.sync();
    expect(engine.inSync).toBe(true);

    // 开始考试并作答
    session.startExam({ durationMinutes: 60 });
    activeWork.setBusy(BANK_ID, true);
    session.setAnswer("q1", true);

    // 推进 25 秒（触发两次 10 秒计时器落盘），同步引擎应保持干净、不上传 activeAttempt
    const requestsBeforeTicks = fake.requests.length;
    await vi.advanceTimersByTimeAsync(25_000);
    expect(session.activeAttempt?.elapsedMs).toBeGreaterThanOrEqual(20_000);
    expect(engine.inSync).toBe(true);
    expect(fake.requests.length).toBe(requestsBeforeTicks);

    // 交卷并同步
    const recordId = session.submit();
    expect(recordId).toBeTruthy();
    expect(session.activeAttempt).toBeUndefined();
    expect(session.records).toHaveLength(1);
    expect(activeWork.isBusy(BANK_ID)).toBe(false);

    await engine.sync();
    expect(engine.inSync).toBe(true);
    expect(session.activeAttempt).toBeUndefined();
    expect(session.records).toHaveLength(1);
    expect(session.records[0].id).toBe(recordId);

    const cloudExam = await readCloudExamState(fake, store.value.gistId);
    expect(cloudExam?.activeAttempt).toBeUndefined();
    expect(cloudExam?.records).toHaveLength(1);
    expect(cloudExam?.records[0].id).toBe(recordId);

    // 再跑一轮 merge，仍保持已交卷归档态
    await engine.sync();
    expect(session.activeAttempt).toBeUndefined();
    expect(session.records).toHaveLength(1);
    session.destroy();
  });

  test("云端遗留含 activeAttempt 的旧版快照时，拉取或交卷同步绝不复活 activeAttempt 跳回答题模式", async () => {
    seedExamBank();
    store.update({ enabled: true, token: "tok", autoSync: true });
    engine.init();

    leaveActiveWork = activeWork.enter(BANK_ID);
    const session = new ExamSession(BANK_ID, EXAM_QUESTIONS);
    session.updateDefaultConfig({ durationMinutes: 60 });
    await engine.sync();
    const gistId = store.value.gistId;

    // 模拟另一端/旧版云端写入了含 activeAttempt 的历史快照（同时新增了一条远端已考记录触发 download）
    const shardName = shardFileName(shardIndexOf(BANK_ID));
    const currentCloud = JSON.parse(
      (await decodePayload(fake.filesOf(gistId)[shardName]))!,
    ) as ShardSnapshot;
    const baseState = currentCloud.banks[BANK_ID].state as StoredState;
    const staleAttempt = {
      id: "legacy_att",
      startedAt: 1000,
      config: { durationMinutes: 60, targetMaxScore: null },
      answers: { q1: true },
      markedIds: [],
      highlights: {},
      grades: {},
      currentId: "q1",
      timeUpPrompted: false,
      elapsedMs: 15_000,
    };
    const remoteRecord = {
      ...staleAttempt,
      id: "remote_rec_1",
      submittedAt: 2000,
      finishedAt: 2000,
    };
    const poisonedShard: ShardSnapshot = {
      banks: {
        [BANK_ID]: {
          ...currentCloud.banks[BANK_ID],
          state: {
            ...baseState,
            exam: {
              ...(baseState.exam ?? {
                records: [],
                defaultConfig: { durationMinutes: 60, targetMaxScore: null },
              }),
              activeAttempt: staleAttempt,
              records: [remoteRecord],
            },
          },
        },
      },
    };
    vi.advanceTimersByTime(5_000);
    fake.put(gistId, shardName, await encodePayload(poisonedShard));

    // 拉取同步：应把远端记录落盘并触发 ExamSession.reloadFromStorage()，但绝不复活 activeAttempt
    const outcome = await engine.sync();
    expect(outcome.pulled).toBe(1);
    expect(session.activeAttempt).toBeUndefined();
    expect(session.records.map((r) => r.id)).toEqual(["remote_rec_1"]);

    // 验证计时器未误启动
    await vi.advanceTimersByTimeAsync(15_000);
    expect(session.elapsedMs).toBe(0);
    expect(session.activeAttempt).toBeUndefined();
    session.destroy();
  });

  test("同步在 savePreSyncBackup 异步窗口期间用户交卷：检测本地漂移并中止旧计划覆写，绝不丢失刚交的答卷", async () => {
    seedExamBank();
    store.update({ enabled: true, token: "tok", autoSync: true });
    engine.init();

    leaveActiveWork = activeWork.enter(BANK_ID);
    const session = new ExamSession(BANK_ID, EXAM_QUESTIONS);
    session.updateDefaultConfig({ durationMinutes: 60 });
    await engine.sync();
    const gistId = store.value.gistId;

    // 开始考试（此时仅本地有 activeAttempt，可同步部分相对基准未变）
    session.startExam({ durationMinutes: 60 });
    session.setAnswer("q1", true);

    // 另一设备修改了云端 records（使本轮 merge 计划为 download）
    const shardName = shardFileName(shardIndexOf(BANK_ID));
    const currentCloud = JSON.parse(
      (await decodePayload(fake.filesOf(gistId)[shardName]))!,
    ) as ShardSnapshot;
    const baseState = currentCloud.banks[BANK_ID].state as StoredState;
    const remoteUpdatedShard: ShardSnapshot = {
      banks: {
        [BANK_ID]: {
          ...currentCloud.banks[BANK_ID],
          state: {
            ...baseState,
            exam: {
              ...(baseState.exam ?? {
                records: [],
                defaultConfig: { durationMinutes: 60, targetMaxScore: null },
              }),
              records: [
                {
                  id: "other_device_rec",
                  startedAt: 500,
                  submittedAt: 900,
                  finishedAt: 900,
                  config: { durationMinutes: 60, targetMaxScore: null },
                  answers: { q1: false },
                  markedIds: [],
                  highlights: {},
                  grades: {},
                  currentId: "q1",
                  timeUpPrompted: false,
                  elapsedMs: 400,
                },
              ],
            },
          },
        },
      },
    };
    vi.advanceTimersByTime(5_000);
    fake.put(gistId, shardName, await encodePayload(remoteUpdatedShard));

    // 模拟 savePreSyncBackup 异步执行间隙内用户刚好点击交卷
    let submittedRecordId: string | null = null;
    const backupSpy = vi
      .spyOn(localBackup, "savePreSyncBackup")
      .mockImplementationOnce(async () => {
        submittedRecordId = session.submit();
        return true;
      });

    // 本次 sync 开始时 activeWork 未置 busy（模拟边界竞态），进入 execute -> savePreSyncBackup
    activeWork.setBusy(BANK_ID, false);
    const outcome = await engine.sync();

    expect(backupSpy).toHaveBeenCalledTimes(1);
    expect(submittedRecordId).toBeTruthy();
    // 绝不能用远端旧计划静默覆写刚交的答卷：应重规划后识别为双边改动冲突，保留本地已交卷记录
    expect(outcome.pulled).toBe(0);
    expect(outcome.conflicts).toContain(BANK_ID);
    expect(session.activeAttempt).toBeUndefined();
    expect(session.records.some((r) => r.id === submittedRecordId)).toBe(true);
    session.destroy();
  });

  test("后台同步在答题期间进入 awaiting 时用户交卷：flush 排队补跑不被吞掉", async () => {
    seedExamBank();
    store.update({ enabled: true, token: "tok", autoSync: true });
    engine.init();

    leaveActiveWork = activeWork.enter(BANK_ID);
    const session = new ExamSession(BANK_ID, EXAM_QUESTIONS);
    session.updateDefaultConfig({ durationMinutes: 60 });
    await engine.sync();
    const gistId = store.value.gistId;

    // 远端产生一条新记录
    const shardName = shardFileName(shardIndexOf(BANK_ID));
    const currentCloud = JSON.parse(
      (await decodePayload(fake.filesOf(gistId)[shardName]))!,
    ) as ShardSnapshot;
    const baseState = currentCloud.banks[BANK_ID].state as StoredState;
    const remoteUpdatedShard: ShardSnapshot = {
      banks: {
        [BANK_ID]: {
          ...currentCloud.banks[BANK_ID],
          state: {
            ...baseState,
            exam: {
              ...(baseState.exam ?? {
                records: [],
                defaultConfig: { durationMinutes: 60, targetMaxScore: null },
              }),
              records: [
                {
                  id: "remote_rec_awaiting",
                  startedAt: 100,
                  submittedAt: 200,
                  finishedAt: 200,
                  config: { durationMinutes: 60, targetMaxScore: null },
                  answers: { q1: true },
                  markedIds: [],
                  highlights: {},
                  grades: {},
                  currentId: "q1",
                  timeUpPrompted: false,
                  elapsedMs: 100,
                },
              ],
            },
          },
        },
      },
    };
    vi.advanceTimersByTime(5_000);
    fake.put(gistId, shardName, await encodePayload(remoteUpdatedShard));

    // 用户开始考试（busy = true）
    session.startExam({ durationMinutes: 60 });
    activeWork.setBusy(BANK_ID, true);

    // 拦截第一次 GET，使其在途时用户点击交卷
    let releaseGet!: () => void;
    const getGate = new Promise<void>((resolve) => {
      releaseGet = resolve;
    });
    const baseFetch = fake.fetch;
    let intercepted = false;
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const method = (init?.method ?? "GET").toUpperCase();
        if (!intercepted && method === "GET") {
          intercepted = true;
          const res = await baseFetch(input, init);
          await getGate;
          return res;
        }
        return baseFetch(input, init);
      },
    );

    const firstSync = engine.sync();
    // 等待 GET 发出并停在闸门前
    await Promise.resolve();
    await Promise.resolve();

    // 在途期间用户交卷（注意：此处先让第一轮感知 busy=true 进入 awaiting，再交卷）
    const origIsBusy = activeWork.isBusy.bind(activeWork);
    let busyChecks = 0;
    vi.spyOn(activeWork, "isBusy").mockImplementation((id) => {
      busyChecks += 1;
      if (busyChecks === 1) return true;
      return origIsBusy(id);
    });

    // 触发一次 flush（将挂载到 pendingManualFollowUp）
    const recordId = session.submit();
    expect(recordId).toBeTruthy();
    const followUp = engine.flush();

    releaseGet();
    await firstSync;
    const followOutcome = await followUp;

    // 补跑必须执行并识别双边改动（conflict），绝不静默丢弃交卷后的 flush
    expect(followOutcome.conflicts).toContain(BANK_ID);
    expect(session.activeAttempt).toBeUndefined();
    expect(session.records.some((r) => r.id === recordId)).toBe(true);
    session.destroy();
  });

  test("交卷上传后若 Gitee 返回更旧的 updated_at 陈旧快照：merge 拒绝回滚本地已交卷记录", async () => {
    seedExamBank();
    store.update({ enabled: true, token: "tok", autoSync: true });
    engine.init();

    leaveActiveWork = activeWork.enter(BANK_ID);
    const session = new ExamSession(BANK_ID, EXAM_QUESTIONS);
    session.updateDefaultConfig({ durationMinutes: 60 });
    await engine.sync();
    const gistId = store.value.gistId;

    // 记录提交前云端的旧响应（含更早的 updated_at）
    const staleTimestamp = new Date(Date.now()).toISOString();
    const staleFiles = { ...fake.filesOf(gistId) };

    // 推进时钟后交卷并同步上传
    vi.advanceTimersByTime(10_000);
    session.startExam({ durationMinutes: 60 });
    session.setAnswer("q1", true);
    const recordId = session.submit();
    await engine.sync();
    expect(session.records.map((r) => r.id)).toEqual([recordId]);
    expect(loadSyncMeta().rows[`bank:${BANK_ID}`]?.remoteUpdatedAt).toBe(
      Date.now(),
    );

    // 模拟下一次 GET 返回了更早 updated_at 的陈旧 Gist 响应
    vi.stubGlobal(
      "fetch",
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        const method = (init?.method ?? "GET").toUpperCase();
        if (method === "GET") {
          return new Response(
            JSON.stringify({
              id: gistId,
              html_url: `https://gitee.com/tester/codes/${gistId}`,
              description: "quiz-app sync",
              updated_at: staleTimestamp,
              files: Object.fromEntries(
                Object.entries(staleFiles).map(([name, content]) => [
                  name,
                  { content },
                ]),
              ),
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return fake.fetch(_input, init);
      },
    );

    const outcome = await engine.sync();
    expect(outcome.pulled).toBe(0);
    expect(session.activeAttempt).toBeUndefined();
    expect(session.records.map((r) => r.id)).toEqual([recordId]);
    session.destroy();
  });

  test("flushOnExit 通过非阻塞跨标签页锁协调：另一标签页持锁时直接跳过，不发无锁并发请求", async () => {
    seedExamBank();
    store.update({ enabled: true, token: "tok", autoSync: true });
    engine.init();

    const session = new ExamSession(BANK_ID, EXAM_QUESTIONS);
    session.updateDefaultConfig({ durationMinutes: 60 });
    await engine.sync();

    // 制造一笔待上传改动
    session.updateDefaultConfig({ durationMinutes: 90 });
    const reqBefore = fake.requests.length;

    // 模拟另一标签页已持有跨标签页锁（ifAvailable 返回 null）
    const lockRequest = vi.fn(
      async (
        _name: string,
        options: { ifAvailable?: boolean },
        cb: (lock: Lock | null) => Promise<unknown>,
      ) => {
        expect(options.ifAvailable).toBe(true);
        return cb(null);
      },
    );
    const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: { request: lockRequest },
    });

    try {
      await engine.flushOnExit();
      expect(lockRequest).toHaveBeenCalledTimes(1);
      expect(fake.requests.length).toBe(reqBefore);
    } finally {
      if (originalLocks) {
        Object.defineProperty(navigator, "locks", originalLocks);
      } else {
        delete (navigator as { locks?: unknown }).locks;
      }
      session.destroy();
    }
  });

  test("delta === 'dirty' 时，考试每 10 秒落盘 activeAttempt.elapsedMs 不会重置 20 秒防抖定时器", async () => {
    seedExamBank();
    store.update({ enabled: true, token: "tok", autoSync: true });
    engine.init();

    leaveActiveWork = activeWork.enter(BANK_ID);
    const session = new ExamSession(BANK_ID, EXAM_QUESTIONS);
    session.updateDefaultConfig({ durationMinutes: 60 });
    await engine.sync();
    expect(engine.inSync).toBe(true);

    // 制造一笔真实的可同步改动，使引擎进入 dirty 并排上 20 秒防抖定时器
    session.updateDefaultConfig({ durationMinutes: 90 });
    expect(engine.pendingChanges).toBe(true);

    // 立刻进入考试（写 activeAttempt），随后每 10 秒计时器落盘一次 elapsedMs
    session.startExam({ durationMinutes: 90 });
    activeWork.setBusy(BANK_ID, true);
    session.setAnswer("q1", true);

    const requestsBefore = fake.requests.length;

    // 推进 10 秒：触发第 1 次 10 秒计时器落盘，尚不到 20 秒防抖阈值
    await vi.advanceTimersByTimeAsync(10_000);
    expect(session.activeAttempt?.elapsedMs).toBeGreaterThanOrEqual(10_000);
    expect(fake.requests.length).toBe(requestsBefore);

    // 再推进 10.5 秒（距可同步改动已满 20.5 秒，但距第 1 次计时器落盘仅 10.5 秒）：
    // 若计时器落盘误重置了防抖，这里不会发 PATCH；修复后应如期触发上传
    await vi.advanceTimersByTimeAsync(10_500);
    await vi.waitFor(() => {
      const patchRequests = fake.requests
        .slice(requestsBefore)
        .filter((req) => req.startsWith("PATCH /gists/"));
      expect(patchRequests.length).toBe(1);
      expect(engine.inSync).toBe(true);
    });

    const cloudExam = await readCloudExamState(fake, store.value.gistId);
    expect(cloudExam?.defaultConfig.durationMinutes).toBe(90);
    expect(cloudExam?.activeAttempt).toBeUndefined();
    session.destroy();
  });

  test("parseLocalBackup / restoreLocalBackup 恢复含 exam.activeAttempt 的备份时剥离设备本地临时现场", () => {
    seedExamBank();
    // 本地预先存在视图偏好与一个旧的进行中答卷
    localStorage.setItem(
      STORAGE_PREFIX_STATE + BANK_ID,
      JSON.stringify({
        ui: { progressFocused: true, showPool: false },
        exam: {
          records: [],
          defaultConfig: { durationMinutes: 60, targetMaxScore: null },
          activeAttempt: {
            id: "local_stale_att",
            startedAt: 500,
            config: { durationMinutes: 60, targetMaxScore: null },
            answers: {},
            markedIds: [],
            highlights: {},
            grades: {},
            currentId: "q1",
            timeUpPrompted: false,
            elapsedMs: 5_000,
          },
        },
      }),
    );

    const backupRecord = {
      id: "backup_rec_1",
      startedAt: 1000,
      submittedAt: 2000,
      finishedAt: 2000,
      config: { durationMinutes: 45, targetMaxScore: null },
      answers: { q1: true },
      markedIds: [],
      highlights: {},
      grades: {},
      currentId: "q1",
      timeUpPrompted: false,
      elapsedMs: 1_000,
    };
    const rawBackup = JSON.stringify({
      kind: localBackup.LOCAL_BACKUP_KIND,
      version: localBackup.LOCAL_BACKUP_VERSION,
      exportedAt: 1_700_000_000_000,
      general: {
        activeBank: BANK_ID,
        defaultSettings: {},
        globalSettings: {},
        library: [
          {
            id: BANK_ID,
            name: "模拟考试卷",
            mode: "exam",
            count: EXAM_QUESTIONS.length,
            addedAt: 1,
          },
        ],
      },
      banks: {
        [BANK_ID]: {
          mode: "exam",
          name: "模拟考试卷",
          questions: EXAM_QUESTIONS,
          state: {
            ui: { progressFocused: false, showPool: true },
            quizSession: { phase: "answering", currentId: "q1" },
            exam: {
              records: [backupRecord],
              defaultConfig: { durationMinutes: 45, targetMaxScore: null },
              activeAttempt: {
                id: "backup_stale_att",
                startedAt: 3000,
                config: { durationMinutes: 45, targetMaxScore: null },
                answers: { q1: false },
                markedIds: [],
                highlights: {},
                grades: {},
                currentId: "q2",
                timeUpPrompted: false,
                elapsedMs: 25_000,
              },
            },
          },
        },
      },
    });

    const parsed = localBackup.parseLocalBackup(rawBackup);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const parsedState = parsed.data.banks[BANK_ID].state as StoredState;
    expect(parsedState.exam?.activeAttempt).toBeUndefined();
    expect(parsedState.quizSession).toBeUndefined();
    expect(parsedState.ui).toBeUndefined();
    expect(parsedState.exam?.records.map((r) => r.id)).toEqual([
      "backup_rec_1",
    ]);

    localBackup.restoreLocalBackup(parsed.data);

    const restored = JSON.parse(
      localStorage.getItem(STORAGE_PREFIX_STATE + BANK_ID)!,
    ) as StoredState;
    // 备份与本地原有的临时作答现场均已被剥离/丢弃，但本地视图偏好 ui 得以保留
    expect(restored.exam?.activeAttempt).toBeUndefined();
    expect(restored.quizSession).toBeUndefined();
    expect(restored.exam?.records.map((r) => r.id)).toEqual(["backup_rec_1"]);
    expect(restored.ui).toEqual({ progressFocused: true, showPool: false });
  });
});
