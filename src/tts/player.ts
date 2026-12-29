/**
 * 轻量化 Web Audio API 播放器，专用于 TTS PCM 波形回放。
 *
 * - 单实例复用 `AudioContext` + `GainNode`，支持播放中实时调节音量；
 * - 同一时刻仅播放一条语音，新请求自动打断旧播放。
 */
export class TtsAudioPlayer {
  private context: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private activeSource: AudioBufferSourceNode | null = null;
  private resolveActive: (() => void) | null = null;
  private currentVolume = 1;

  private ensureContext(): { ctx: AudioContext; gain: GainNode } {
    if (!this.context) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) {
        throw new Error("当前浏览器不支持 Web Audio API");
      }
      this.context = new AudioCtx();
      this.gainNode = this.context.createGain();
      this.gainNode.gain.value = this.currentVolume;
      this.gainNode.connect(this.context.destination);
    }
    return { ctx: this.context, gain: this.gainNode! };
  }

  setVolume(gain: number): void {
    // 允许 >1 的增益（用于补偿不同模型响度差异，由调用方按校准倍率传入）
    const clamped = Math.min(3, Math.max(0, gain));
    this.currentVolume = clamped;
    if (this.gainNode && this.context) {
      this.gainNode.gain.setValueAtTime(clamped, this.context.currentTime);
    }
  }

  stop(): void {
    if (this.activeSource) {
      const src = this.activeSource;
      this.activeSource = null;
      src.onended = null;
      try {
        src.stop();
      } catch {
        // 已停止的节点再次 stop 会抛错，忽略
      }
      try {
        src.disconnect();
      } catch {
        // ignore
      }
    }
    if (this.resolveActive) {
      const done = this.resolveActive;
      this.resolveActive = null;
      done();
    }
  }

  async play(
    samples: Float32Array,
    sampleRate: number,
    volume: number,
  ): Promise<void> {
    this.stop();
    this.setVolume(volume);
    const { ctx, gain } = this.ensureContext();
    if (ctx.state === "suspended") {
      await ctx.resume();
    }

    const buffer = ctx.createBuffer(1, samples.length, sampleRate);
    // copyToChannel 要求标准 ArrayBuffer 支持的 Float32Array
    const channelData = new Float32Array(samples.length);
    channelData.set(samples);
    buffer.copyToChannel(channelData, 0);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(gain);
    this.activeSource = source;

    await new Promise<void>((resolve) => {
      this.resolveActive = resolve;
      source.onended = () => {
        if (this.activeSource === source) {
          this.activeSource = null;
        }
        if (this.resolveActive === resolve) {
          this.resolveActive = null;
          resolve();
        }
      };
      source.start();
    });
  }

  dispose(): void {
    this.stop();
    if (this.context) {
      void this.context.close().catch(() => {});
      this.context = null;
      this.gainNode = null;
    }
  }
}
