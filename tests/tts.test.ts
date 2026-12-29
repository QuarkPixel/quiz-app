// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import {
  createDefaultBankSettings,
  sanitizeBankSettings,
} from "@/bankSettings";
import {
  createDefaultGlobalSettings,
  sanitizeGlobalSettings,
} from "@/globalSettings";
import {
  buildHfUrls,
  downloadCachedBytes,
  fetchFirstAvailable,
  hasCachedTtsEngine,
} from "@/tts/cache";
import {
  DEFAULT_ENGLISH_VOICE_INDEX,
  DEFAULT_TTS_CALIBRATION,
  mapEffectiveGain,
  mapEffectiveSpeed,
} from "@/tts/calibration";
import {
  EnglishPhonemizer,
  ensureSentenceEnd,
  splitEnglishSentences,
} from "@/tts/phonemizer/enPhonemizer";
import {
  createDefaultBankTtsSettings,
  createDefaultGlobalTtsSettings,
  extractAnswerSpeechText,
  resolveTtsEngineKey,
  sanitizeBankTtsSettings,
  sanitizeGlobalTtsSettings,
  stripMarkdownForSpeech,
} from "@/tts/settings";
import {
  expandEnglishSpeechAbbreviations,
  expandSpeechText,
} from "@/tts/textExpand";
import type { Question } from "@/types";

describe("global and per-bank tts settings", () => {
  it("sanitizes global TTS settings and clamps bounds", () => {
    const defaults = createDefaultGlobalTtsSettings();
    expect(defaults).toEqual({
      provider: "local",
      chineseVoice: "suqing",
      englishModel: "micro",
      englishVoice: 2,
      systemVoiceZh: "",
      systemVoiceEn: "",
      speed: 1,
      volume: 1,
    });

    const sanitized = sanitizeGlobalTtsSettings({
      provider: "system",
      chineseVoice: "linxi",
      englishModel: "tiny",
      englishVoice: 0,
      systemVoiceZh: "Tingting",
      systemVoiceEn: "Samantha",
      speed: 3.5,
      volume: -0.2,
    });
    expect(sanitized).toEqual({
      provider: "system",
      chineseVoice: "linxi",
      englishModel: "tiny",
      englishVoice: 0,
      systemVoiceZh: "Tingting",
      systemVoiceEn: "Samantha",
      speed: 1.6,
      volume: 0,
    });

    const fallback = sanitizeGlobalTtsSettings({
      provider: "unknown",
      englishModel: "xl",
      speed: Number.NaN,
    });
    expect(fallback).toEqual(defaults);
  });

  it("sanitizes per-bank TTS settings cleanly", () => {
    const defaults = createDefaultBankTtsSettings();
    expect(defaults).toEqual({
      enabled: false,
      language: "zh",
      autoRead: true,
    });

    expect(
      sanitizeBankTtsSettings({
        enabled: true,
        language: "en",
        autoRead: false,
      }),
    ).toEqual({
      enabled: true,
      language: "en",
      autoRead: false,
    });

    expect(sanitizeBankTtsSettings({ language: "jp" })).toEqual(defaults);
  });

  it("integrates with GlobalSettings and BankSettings sanitization for legacy snapshots", () => {
    const legacyGlobal = sanitizeGlobalSettings({ soundEnabled: true });
    expect(legacyGlobal.tts).toEqual(createDefaultGlobalSettings().tts);

    const legacyBank = sanitizeBankSettings({ activePoolSize: 20 });
    expect(legacyBank.tts).toEqual(createDefaultBankSettings().tts);

    const updatedBank = sanitizeBankSettings({
      tts: { enabled: true, language: "en", autoRead: false },
    });
    expect(updatedBank.tts).toEqual({
      enabled: true,
      language: "en",
      autoRead: false,
    });
  });

  it("resolves engine keys and applies nf2 default voice & speed/gain calibration", () => {
    expect(
      resolveTtsEngineKey("zh", {
        chineseVoice: "suqing",
        englishModel: "micro",
      }),
    ).toBe("zh:suqing");
    expect(
      resolveTtsEngineKey("zh", {
        chineseVoice: "linxi",
        englishModel: "micro",
      }),
    ).toBe("zh:linxi");
    expect(
      resolveTtsEngineKey("en", {
        chineseVoice: "suqing",
        englishModel: "micro",
      }),
    ).toBe("en:micro");
    expect(
      resolveTtsEngineKey("en", {
        chineseVoice: "suqing",
        englishModel: "tiny",
      }),
    ).toBe("en:tiny");

    expect(DEFAULT_ENGLISH_VOICE_INDEX).toBe(2);
    expect(mapEffectiveSpeed(1.0, DEFAULT_TTS_CALIBRATION["zh:suqing"])).toBe(
      1.0,
    );
    expect(mapEffectiveSpeed(1.0, DEFAULT_TTS_CALIBRATION["en:micro"])).toBe(
      0.9,
    );
    expect(mapEffectiveSpeed(1.0, DEFAULT_TTS_CALIBRATION["en:tiny"])).toBe(
      0.9,
    );
    expect(mapEffectiveGain(1.0, DEFAULT_TTS_CALIBRATION["zh:suqing"])).toBe(
      1.0,
    );
    expect(mapEffectiveGain(1.0, DEFAULT_TTS_CALIBRATION["en:micro"])).toBe(
      2.51,
    );
    expect(mapEffectiveGain(1.0, DEFAULT_TTS_CALIBRATION["en:tiny"])).toBe(
      2.32,
    );
  });
});

describe("extractAnswerSpeechText & abbreviation expansion", () => {
  it("expands dictionary placeholders and common English abbreviations", () => {
    expect(expandEnglishSpeechAbbreviations("tell sb. sth. in sp.")).toBe(
      "tell somebody something in someplace",
    );
    expect(expandEnglishSpeechAbbreviations("take sb.'s advice")).toBe(
      "take somebody's advice",
    );
    expect(
      expandEnglishSpeechAbbreviations("e.g. apples, etc. vs. oranges"),
    ).toBe("for example apples, et cetera versus oranges");
    expect(expandSpeechText("wave hello/goodbye to sb.", "en")).toBe(
      "wave hello, or goodbye to somebody",
    );
    expect(expandSpeechText("tell sb./sth.", "en")).toBe(
      "tell somebody, or something",
    );
    expect(expandSpeechText("take sth./sb. for", "en")).toBe(
      "take something, or somebody for",
    );
    expect(expandSpeechText("A = B / C", "en")).toBe("A equals B, or C");
    expect(expandSpeechText("大/小", "zh")).toBe("大或小");
    expect(expandSpeechText("速度 = 路程/时间", "zh")).toBe(
      "速度等于路程或时间",
    );
  });

  it("strips markdown formatting cleanly", () => {
    expect(
      stripMarkdownForSpeech(
        "**Hello** `world`\n- item 1\n- [link](https://a.b)",
      ),
    ).toBe("Hello world item 1 link");
  });

  it("extracts answer text across all five question types and expands English abbreviations", () => {
    const memoryQ: Question = {
      id: "m1",
      type: "memory",
      question: "告知某人某事",
      answer: "**inform sb. of sth.**",
    };
    expect(extractAnswerSpeechText(memoryQ, "en")).toBe(
      "inform somebody of something",
    );

    const blankQ: Question = {
      id: "b1",
      type: "blank",
      question: "Fill",
      answer: ["hello", "world"],
    };
    expect(extractAnswerSpeechText(blankQ, "en")).toBe("hello, world");
    expect(extractAnswerSpeechText(blankQ, "zh")).toBe("hello，world");

    const choiceQ: Question = {
      id: "c1",
      type: "multiple",
      question: "Pick",
      options: [{ text: "Alpha" }, { text: "Beta" }, { text: "Gamma" }],
      answer: [0, 2],
    };
    expect(extractAnswerSpeechText(choiceQ, "en")).toBe("Alpha; Gamma");

    const judgeQ: Question = {
      id: "j1",
      type: "judgment",
      question: "Is 1+1=2?",
      answer: true,
    };
    // 判断题不参与朗读
    expect(extractAnswerSpeechText(judgeQ, "zh")).toBe("");
    expect(extractAnswerSpeechText(judgeQ, "en")).toBe("");
  });
});

describe("EnglishPhonemizer", () => {
  const SYMBOLS = [
    "<pad>",
    "<bos>",
    "<eos>",
    "<sp>",
    "<unk>",
    ",",
    ".",
    "?",
    "!",
    "h",
    "ə",
    "l",
    "oʊ",
    "w",
    "ɜː",
    "ɹ",
    "d",
    "z",
    "t",
    "uː",
    "eɪ",
    "p",
    "iː",
    "aɪ",
    "k",
    "æ",
    "n",
  ];
  const LEXICON = [
    "hello\th ə l ˈoʊ",
    "world\tw ˈɜː ɹ l d",
    "two\tt ˈuː",
    "cat\tk ˈæ t",
  ].join("\n");

  it("maps lexicon words, stress markers, numbers, and acronyms to valid token ids", () => {
    const phonemizer = new EnglishPhonemizer(SYMBOLS, LEXICON);
    const chunk = phonemizer.phonemizeSentence("Hello, 2 cats! API.");
    expect(chunk).not.toBeNull();
    expect(chunk!.ids[0]).toBe(1);
    expect(chunk!.ids.at(-1)).toBe(2);
    expect(chunk!.ids.length).toBe(chunk!.stress.length);
    expect(chunk!.stress).toContain(1);
    expect(chunk!.ids.every((id) => id >= 0 && id < SYMBOLS.length)).toBe(true);
  });

  it("splits long text and ensures sentence punctuation", () => {
    expect(ensureSentenceEnd("Hello world")).toBe("Hello world.");
    expect(ensureSentenceEnd("Hello world!")).toBe("Hello world!");
    expect(splitEnglishSentences("Dr. Smith arrived. He smiled!")).toEqual([
      "Dr. Smith arrived.",
      "He smiled!",
    ]);
  });
});

describe("TTS external fetch fallback & cache", () => {
  it("builds official + hf-mirror URLs", () => {
    expect(
      buildHfUrls("oddadmix/micro-voca-english", "onnx/model.onnx"),
    ).toEqual([
      "https://huggingface.co/oddadmix/micro-voca-english/resolve/main/onnx/model.onnx",
      "https://hf-mirror.com/oddadmix/micro-voca-english/resolve/main/onnx/model.onnx",
    ]);
  });

  it("falls back immediately when primary URL fails", async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const s = String(url);
      if (s.includes("primary")) {
        return new Response("error", { status: 502 });
      }
      return new Response("ok-mirror", { status: 200 });
    });

    const res = await fetchFirstAvailable(
      ["https://primary.test/model", "https://mirror.test/model"],
      { fetchImpl: fetchMock as unknown as typeof fetch, headStartMs: 5000 },
    );
    expect(await res.text()).toBe("ok-mirror");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("caches downloaded bytes in Cache API and detects cached engine", async () => {
    const store = new Map<string, Response>();
    const fakeCache = {
      match: vi.fn(async (key: string) => store.get(key)?.clone()),
      put: vi.fn(async (key: string, response: Response) => {
        store.set(key, response.clone());
      }),
      keys: vi.fn(async () =>
        Array.from(store.keys()).map((url) => ({ url }) as Request),
      ),
    };
    const originalCaches = globalThis.caches;
    Object.defineProperty(globalThis, "caches", {
      value: { open: vi.fn(async () => fakeCache) },
      configurable: true,
    });

    try {
      const payload = new Uint8Array([1, 2, 3, 4]);
      const fetchMock = vi.fn(
        async () =>
          new Response(payload, {
            status: 200,
            headers: { "content-length": String(payload.byteLength) },
          }),
      );

      expect(await hasCachedTtsEngine("en:micro")).toBe(false);

      await downloadCachedBytes(
        "voca-en/micro/model.json",
        ["https://cdn.test/model.json"],
        { fetchImpl: fetchMock as unknown as typeof fetch },
      );
      await downloadCachedBytes(
        "voca-en/micro/model.onnx",
        ["https://cdn.test/model.onnx"],
        { fetchImpl: fetchMock as unknown as typeof fetch },
      );
      // 缺少 lexicon.tsv 时不得误判为已完整缓存
      expect(await hasCachedTtsEngine("en:micro")).toBe(false);

      await downloadCachedBytes(
        "voca-en/shared/lexicon.tsv",
        ["https://cdn.test/lexicon.tsv"],
        { fetchImpl: fetchMock as unknown as typeof fetch },
      );

      expect(await hasCachedTtsEngine("en:micro")).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(3);

      const second = await downloadCachedBytes(
        "voca-en/micro/model.onnx",
        ["https://cdn.test/model.onnx"],
        { fetchImpl: fetchMock as unknown as typeof fetch },
      );
      expect(Array.from(second)).toEqual([1, 2, 3, 4]);
      expect(fetchMock).toHaveBeenCalledTimes(3);

      // 验证中文 mili-tts 须齐备 files.json + yomi + wasm + glue + 对应音色 gguf
      expect(await hasCachedTtsEngine("zh:suqing")).toBe(false);
      await downloadCachedBytes(
        "mili-zh/files.json",
        ["https://cdn.test/files.json"],
        { fetchImpl: fetchMock as unknown as typeof fetch },
      );
      await downloadCachedBytes(
        "mili-zh/bin/suqing-1.gguf",
        ["https://cdn.test/suqing.gguf"],
        { fetchImpl: fetchMock as unknown as typeof fetch },
      );
      expect(await hasCachedTtsEngine("zh:suqing")).toBe(false);
      await downloadCachedBytes(
        "mili-zh/bin/yomi-1.gguf",
        ["https://cdn.test/yomi.gguf"],
        { fetchImpl: fetchMock as unknown as typeof fetch },
      );
      await downloadCachedBytes(
        "mili-zh/bin/simd-1.wasm",
        ["https://cdn.test/simd.wasm"],
        { fetchImpl: fetchMock as unknown as typeof fetch },
      );
      await downloadCachedBytes(
        "mili-zh/bin/simd-1.js",
        ["https://cdn.test/simd.js"],
        { fetchImpl: fetchMock as unknown as typeof fetch },
      );
      expect(await hasCachedTtsEngine("zh:suqing")).toBe(true);
      expect(await hasCachedTtsEngine("zh:linxi")).toBe(false);
    } finally {
      Object.defineProperty(globalThis, "caches", {
        value: originalCaches,
        configurable: true,
      });
    }
  });
});
