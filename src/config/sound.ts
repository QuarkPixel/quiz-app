/**
 * 音效偏好默认值（全局设置的一部分）。
 *
 * 默认关着：这是一个以阅读 / 答题为主的产品，声音是可选增强，不该在用户
 * 第一次打开时自作主张地响。音量是 0–1 的线性档位，默认 0.7——所有音效
 * 都经同一个主音量，单个事件不再各自调音量。
 */
export const SOUND_ENABLED_BY_DEFAULT = false;
export const SOUND_VOLUME_DEFAULT = 0.7;

/**
 * 音量档位 → 实际输出增益的倍率（2 = 整体放大一倍）。
 *
 * 滑块 100% 对应旧版 200%，旧版 100% 即现在的 50%；滑块显示与存储的
 * 0–1 数值不变。uisfx 的 `setVolume` 会把主增益钳在 0–1，所以倍率施加在
 * 单次播放的声源增益上（cue 默认音量 0.11–0.24，乘 2 后仍远低于上限）。
 */
export const SOUND_VOLUME_GAIN = 2;

/** 音量滑块的取值范围与步长（设置面板与净化共用）。 */
export const SOUND_VOLUME_MIN = 0;
export const SOUND_VOLUME_MAX = 1;
export const SOUND_VOLUME_STEP = 0.05;
