import type { Usage } from './contracts';

export interface EstimateRules { planProtected: boolean; apiLegacyCache: boolean }
export interface EstimateSettings {
  available: boolean; accountRef?: string; mode?: 'plan' | 'api'; region?: 'cn' | 'global'; rules: EstimateRules;
}
export interface EstimateGroup {
  id: string; mode: 'plan' | 'api'; region: 'cn' | 'global'; currency: 'CNY' | 'USD';
  amount: number; responses: number; unknown: number; currentAccount?: boolean;
}
export interface SessionEstimate {
  settings: EstimateSettings; active?: EstimateGroup; groups: EstimateGroup[];
  historicalUnknown: boolean; storageError?: boolean;
}
export interface EstimateContext {
  account: string; mode: 'plan' | 'api'; region: 'cn' | 'global'; rules: EstimateRules;
}
export const defaultEstimateRules: EstimateRules = { planProtected: false, apiLegacyCache: false };
export const PRICE_VERSION = 'step-estimates-2026-12-23';
const DEEPSEEK_FLASH = 'deepseek-v4.1-flash';

// Input is already cache-exclusive in the runtime's normalized Usage contract.
// Rates are per million tokens; reasoning is included in output, never added twice.
const cn: Record<string, readonly [number, number, number]> = {
  'step-5': [7, .70, 20],
  'step-5-preview': [7, .70, 20],
  'step-3.7-flash': [1.35, .27, 8.1],
  'step-3.5-flash': [.7, .14, 2.1],
  'step-3.5-flash-2603': [.7, .14, 2.1],
  [DEEPSEEK_FLASH]: [1, .02, 4],
};
const global: Record<string, readonly [number, number, number]> = {
  'step-5': [1, .1, 2.7],
  'step-5-preview': [1, .1, 2.7],
  'step-3.7-flash': [.2, .04, 1.15],
  'step-3.5-flash': [.1, .02, .3],
  'step-3.5-flash-2603': [.1, .02, .3],
};
function isBeijingPeak(beijing: Date): boolean {
  const weekday = beijing.getUTCDay(), hour = beijing.getUTCHours();
  return weekday >= 1 && weekday <= 5 && (hour >= 9 && hour < 12 || hour >= 14 && hour < 18);
}
export function isPeakTime(at: number): boolean {
  return isBeijingPeak(new Date(at + 8 * 3600000));
}
// Statutory dates, not the entire adjusted vacation or weekend make-up workdays.
const statutoryHolidays: Partial<Record<number, ReadonlySet<number>>> = {
  2026: new Set([101, 216, 217, 218, 219, 405, 501, 502, 619, 925, 1001, 1002, 1003]),
  2027: new Set([101, 205, 206, 207, 208, 405, 501, 502, 609, 915, 1001, 1002, 1003]),
};
function deepSeekMultiplier(at: number): number | undefined {
  const beijing = new Date(at + 8 * 3600000);
  if (!Number.isFinite(beijing.getTime())) return;
  if (!isBeijingPeak(beijing)) return 1;
  const holidays = statutoryHolidays[beijing.getUTCFullYear()];
  if (!holidays) return;
  return holidays.has((beijing.getUTCMonth() + 1) * 100 + beijing.getUTCDate()) ? 1 : 2;
}
export function estimateResponse(context: EstimateContext, model: string, usage: Usage, at: number): number | undefined {
  if (!Number.isFinite(at) || !['input', 'output', 'cacheRead', 'cacheWrite'].every(key =>
    Number.isSafeInteger(usage[key as keyof Usage]) && (usage[key as keyof Usage] as number) >= 0)) return;
  if (usage.input + usage.output + usage.cacheRead + usage.cacheWrite === 0) return;
  // The international Plan conversion is not published in the verified price table.
  if (context.mode === 'plan' && context.region !== 'cn') return;
  const rates = (context.region === 'cn' ? cn : global)[model];
  if (!rates) return; // Routers, unknown models and non-text billing must not look free.
  let [input, cache, output] = rates;
  const planStep5 = context.mode === 'plan' && (model === 'step-5' || model === 'step-5-preview');
  // Domestic Plan estimates use the same base rates for Step 5 and its Preview.
  if (planStep5 || (context.region === 'cn' && model === 'step-5-preview' && context.rules.apiLegacyCache)) cache = .35;
  const multiplier = model === DEEPSEEK_FLASH ? deepSeekMultiplier(at)
    : planStep5 && !context.rules.planProtected && isPeakTime(at) ? 2 : 1;
  if (multiplier === undefined) return;
  const value = ((usage.input + usage.cacheWrite) * input + usage.cacheRead * cache + usage.output * output) / 1e6 * multiplier;
  return Number.isFinite(value) ? value : undefined;
}
export function formatEstimate(group: EstimateGroup, language: string): string {
  const amount = group.amount.toLocaleString(language === 'en' ? 'en-US' : 'zh-CN', {
    minimumFractionDigits: 4, maximumFractionDigits: 4,
  });
  return group.responses === 0 || group.unknown === group.responses ? '--'
    : group.mode === 'plan' ? `${amount}M` : `${group.currency === 'CNY' ? '¥' : '$'}${amount}`;
}
