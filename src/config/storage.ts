/**
 * 存储键布局
 *
 *   {STORAGE_KEY_GENERAL}            唯一的 general 配置
 *                                    { activeBank, defaultSettings, library, globalSettings }
 *   {STORAGE_PREFIX_QUESTIONS}{id}   每个题库的题目数组 JSON
 *   {STORAGE_PREFIX_STATE}{id}       每个题库的 StoredState 序列化（进度 + 按库设置 + UI 偏好）
 *   {STORAGE_KEY_UI_STATE}           纯本地页面状态（**不上传**）
 *   {STORAGE_KEY_STORAGE_VERSION}    本机已完成的数据存储迁移版本号（**不上传**）
 *   {STORAGE_KEY_SYNC_CONFIG}        云同步的令牌 + 目标 Gist（**不上传**）
 *   {STORAGE_KEY_SYNC_META}          同步元数据（基准线，**不上传**）
 *   {SYNC_STORAGE_PREFIX}*           同步过程中落盘的辅助键，一律不进云端
 *
 * 只有 general 配置和每个题库的内容 / 进度参与云同步，不再有其它离散的可同步配置键。
 */
export const STORAGE_KEY_GENERAL = "quiz_app_general";
export const STORAGE_PREFIX_QUESTIONS = "quiz_app_questions_";
export const STORAGE_PREFIX_STATE = "quiz_app_state_";

/** 云同步配置（令牌 + 目标 Gist）。凭据就在这里，绝不进云端。 */
export const STORAGE_KEY_SYNC_CONFIG = "quiz_app_sync_config";

/** 云同步元数据：各题库的同步基准线、上次同步时间。 */
export const STORAGE_KEY_SYNC_META = "quiz_app_sync_meta";

/** 最近一次远程同步覆盖本地前自动保留的本地存档快照（存于 sessionStorage，不上传）。 */
export const STORAGE_KEY_SYNC_PRE_BACKUP = "quiz_app_sync_pre_backup";

/**
 * 页面与视图的纯本地 UI 状态（按题库子模式、弹层开关、总览筛选/搜索、侧边栏状态等）。
 *
 * 仅用于本地跨切库 / 跨刷新恢复，**绝不参与云同步**（同步层仅采集 `general`、`questions_*`、`state_*`）。
 */
export const STORAGE_KEY_UI_STATE = "quiz_app_ui_state";

/**
 * 本机已完成的本地存储迁移版本号（见 `src/features/migrations/storage/`）。
 *
 * 仅反映当前设备 `localStorage` 的结构版本，**绝不参与云同步**。
 */
export const STORAGE_KEY_STORAGE_VERSION = "quiz_app_storage_version";

/** 同步辅助键的公共前缀：白名单按它判定「哪些键不进云端」。 */
export const SYNC_STORAGE_PREFIX = "quiz_app_sync_";
