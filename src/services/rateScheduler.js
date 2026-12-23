import { refreshRecentRates, hasGapsInWindow, DEFAULT_WINDOW_DAYS } from './rateRefreshService.js';
const DEFAULT_INTERVAL_MS = Number(process.env.RATE_REFRESH_INTERVAL_MS || 60 * 60 * 1000);
export async function tick({ windowDays = DEFAULT_WINDOW_DAYS, now = new Date() } = {}) {
  try {
    if (
      !hasGapsInWindow({
        windowDays,
        now,
      })
    )
      return {
        skipped: true,
        reason: 'ventana completa',
      };
    const res = await refreshRecentRates({
      windowDays,
      now,
    });
    return {
      skipped: false,
      ...res,
    };
  } catch (e) {
    console.error(`[rates] tick falló: ${e.message}`);
    return {
      skipped: false,
      written: false,
      reason: e.message,
    };
  }
}
export function startRateScheduler({
  windowDays = DEFAULT_WINDOW_DAYS,
  intervalMs = DEFAULT_INTERVAL_MS,
  runAtBoot = true,
} = {}) {
  if (runAtBoot)
    void tick({
      windowDays,
    });
  const timer = setInterval(() => {
    void tick({
      windowDays,
    });
  }, intervalMs);
  timer.unref?.();
  let stopped = false;
  return function stop() {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
  };
}
