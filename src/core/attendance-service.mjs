import { buildDayInputs, currentPeriod, datesToFetch, monthPeriod, normalizePeriods } from './attendance-records.mjs';
import { computeDay, summarize, weeklyTotals } from './overtime-engine.mjs';
import { compileRules, normalizeRules } from './overtime-rules.mjs';
import { today } from './time.mjs';

export const STORAGE_KEYS = {
  rules: 'overtime:rules',
  overrides: 'overtime:overrides',
  cache: 'attendance:cache',
  profile: 'attendance:profile',
};

const CACHE_LIMIT = 12;

/** Storage wrapper around chrome.storage.local (injectable for tests). */
export function createStore(area = globalThis.chrome?.storage?.local) {
  return {
    async get(key, fallback) {
      const value = (await area.get(key))[key];
      return value === undefined ? fallback : value;
    },
    set: (key, value) => area.set({ [key]: value }),
  };
}

export async function loadRules(store) {
  return normalizeRules(await store.get(STORAGE_KEYS.rules, {}));
}

export async function saveRules(store, rules) {
  const normalized = normalizeRules(rules);
  await store.set(STORAGE_KEYS.rules, normalized);
  return normalized;
}

export async function loadOverrides(store) {
  const value = await store.get(STORAGE_KEYS.overrides, {});
  return value && typeof value === 'object' ? value : {};
}

/** Saves or clears (`null`) the manual override for one date. */
export async function saveOverride(store, date, override) {
  const overrides = await loadOverrides(store);
  if (override && Object.keys(override).length) overrides[date] = override;
  else delete overrides[date];
  await store.set(STORAGE_KEYS.overrides, overrides);
  return overrides;
}

/**
 * Reads one period from WE-Time.
 * @param {{ run: Function }} source  connection returned by createSource()
 * @param {{ periodNumber?: number, onProgress?: (message: string, ratio?: number) => void }} options
 */
export async function fetchPeriod(source, { periodNumber, interactive = false, onProgress = () => {}, now = new Date() } = {}) {
  onProgress('正在核对 WE-Time 登录状态…', 0.05);
  const probe = await source.run({ op: 'probe' }, {
    interactive, timeout: interactive ? 30000 : 12000, onStatus: message => onProgress(message, 0.08),
  });
  const warnings = [];

  onProgress('正在读取考勤周期…', 0.15);
  let periods = [];
  try {
    periods = normalizePeriods((await source.run({ op: 'periods' })).data);
  } catch (error) {
    warnings.push('考勤周期读取失败，已按自然月显示：' + error.message);
  }
  const date = today(now);
  const period = periods.find(item => item.number === periodNumber) ?? currentPeriod(periods, date) ?? monthPeriod(date);
  const fetchEnd = period.end < date ? period.end : date;

  onProgress('正在读取每日打卡汇总…', 0.3);
  let summary = [];
  if (period.start <= fetchEnd) {
    try {
      summary = (await source.run({ op: 'punch-summary', beginDate: period.start, endDate: fetchEnd })).data;
    } catch (error) {
      warnings.push('打卡汇总读取失败，改用逐日打卡记录：' + error.message);
    }
  }

  const dates = datesToFetch(period, date);
  const raw = {};
  const failedDates = [];
  for (let index = 0; index < dates.length; index += 10) {
    const chunk = dates.slice(index, index + 10);
    onProgress(`正在读取打卡明细（${Math.min(index + chunk.length, dates.length)}/${dates.length} 天）…`, 0.35 + 0.55 * (index + chunk.length) / dates.length);
    try {
      const result = (await source.run({ op: 'punch-days', dates: chunk }, { timeout: 30000 })).data;
      Object.assign(raw, result.days ?? {});
      failedDates.push(...Object.keys(result.errors ?? {}), ...(result.unread ?? []));
    } catch (error) {
      failedDates.push(...chunk);
      if (error.code === 'LOGIN_REQUIRED') throw error;
    }
  }
  if (failedDates.length) warnings.push(`${failedDates.length} 天的打卡明细未读到，已使用打卡汇总。`);

  let statistics = [];
  try {
    statistics = (await source.run({ op: 'statistics', beginDate: period.start, endDate: period.end, period: period.number || 1 })).data;
  } catch { /* official statistics are optional */ }

  onProgress('读取完成', 1);
  return {
    fetchedAt: now.toISOString(),
    profile: probe.data,
    periods: periods.length ? periods : [period],
    period,
    summary,
    raw,
    statistics,
    failedDates,
    warnings,
  };
}

/** Caches a fetched period so the workbench opens instantly next time. */
export async function cachePeriod(store, data) {
  const cache = await store.get(STORAGE_KEYS.cache, {});
  const entries = Object.entries(cache && typeof cache === 'object' ? cache : {})
    .filter(([key]) => key !== data.period.start);
  entries.unshift([data.period.start, data]);
  await store.set(STORAGE_KEYS.cache, Object.fromEntries(entries.slice(0, CACHE_LIMIT)));
  await store.set(STORAGE_KEYS.profile, { ...data.profile, periods: data.periods, lastPeriod: data.period.start });
}

export async function cachedPeriods(store) {
  const cache = await store.get(STORAGE_KEYS.cache, {});
  return cache && typeof cache === 'object' ? cache : {};
}

/**
 * Builds the complete view model for one period.
 */
export function analyze(data, { rules, overrides = {}, now = new Date() }) {
  const compiled = compileRules(rules);
  const inputs = buildDayInputs(data.period, { summary: data.summary, raw: data.raw, overrides });
  const days = inputs.map(input => ({ ...computeDay(input, compiled, { now }), exceptions: input.exceptions, shift: input.shift }));
  return { period: data.period, days, summary: summarize(days), weeks: weeklyTotals(days), rules: compiled };
}
