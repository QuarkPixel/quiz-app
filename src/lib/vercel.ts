import { inject as injectAnalytics } from "@vercel/analytics";
import { injectSpeedInsights } from "@vercel/speed-insights";

/**
 * 站点可观测性接入（当前后端：Vercel Web Analytics & Speed Insights）。
 *
 * 全应用仅本文件引用具体托管平台的 SDK：
 * 迁移到其他平台时，只需替换或清空本文件即可，业务代码无需改动。
 */
function initTelemetry(): void {
  if (typeof window === "undefined") return;

  injectAnalytics({
    mode: import.meta.env.DEV ? "development" : "production",
  });
  injectSpeedInsights();
}

initTelemetry();
