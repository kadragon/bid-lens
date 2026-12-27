import { getFilterRules, upsertBids } from "../db/repo";
import type { Env } from "../types";
import { fetchBids, PartialBidError } from "./client";
import { DEFAULT_RULES, isTargetBid } from "./filter";

const MAX_COLLECT_RANGE_DAYS = 7;

export interface CollectDayResult {
  date: string;
  fetched: number;
  filtered: number;
  upserted: number;
  error?: string;
}

export type CollectProgressEvent =
  | { type: "day-start"; date: string; dayIndex: number }
  | {
      type: "page";
      date: string;
      page: number;
      totalPages: number;
      fetched: number;
      totalCount: number;
    }
  | { type: "day-complete"; date: string; fetched: number; filtered: number; upserted: number }
  | { type: "day-error"; date: string; error: string };

export function normalizeCollectDate(input: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input)) return null;
  const date = new Date(`${input}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return null;
  const iso = date.toISOString().slice(0, 10);
  return iso === input ? input.replaceAll("-", "") : null;
}

/** UTC calendar day as YYYYMMDD, the date format collectBidDates takes. */
function compactDate(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}${m}${d}`;
}

/**
 * The previous N days, latest first. The cron runs daily at UTC 00:00 and asks for two, so that
 * the second run picks up changed and missed notices.
 */
export function getQueryDates(daysBack: number): string[] {
  const dates: string[] = [];
  const cursor = new Date();
  for (let i = 0; i < daysBack; i++) {
    cursor.setUTCDate(cursor.getUTCDate() - 1);
    dates.push(compactDate(cursor));
  }
  return dates;
}

/** Every day from start to end, both inclusive (YYYY-MM-DD). Null for a bad, reversed or too long range. */
export function collectDateRange(startInput: string, endInput: string): string[] | null {
  const lastInput = endInput || startInput;
  const start = normalizeCollectDate(startInput);
  const end = normalizeCollectDate(lastInput);
  if (start === null || end === null || start > end) return null;

  const dates: string[] = [];
  const cursor = new Date(`${startInput}T00:00:00.000Z`);
  const endDate = new Date(`${lastInput}T00:00:00.000Z`);

  while (cursor <= endDate) {
    if (dates.length >= MAX_COLLECT_RANGE_DAYS) return null;
    dates.push(compactDate(cursor));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  return dates;
}

/** Collect each date (YYYYMMDD) into env.DB. A failed day is reported in its result, not thrown. */
export async function collectBidDates(
  env: Env,
  dates: string[],
  logPrefix: string,
  onProgress?: (event: CollectProgressEvent) => void | Promise<void>,
): Promise<CollectDayResult[]> {
  const config = { proxyUrl: env.OPEN_DATA_API_PROXY_URL, apiKey: env.OPEN_DATA_X_API_KEY };
  const rules = await getFilterRules(env.DB).catch((err) => {
    console.error(`${logPrefix} 필터 규칙 로드 실패 — DEFAULT_RULES 사용:`, err);
    return structuredClone(DEFAULT_RULES);
  });

  const results: CollectDayResult[] = [];

  for (const [index, date] of dates.entries()) {
    const startDt = `${date}0000`;
    const endDt = `${date}2359`;
    console.log(`${logPrefix} 날짜창: ${startDt}~${endDt}`);
    await onProgress?.({ type: "day-start", date, dayIndex: index + 1 });

    const result: CollectDayResult = { date, fetched: 0, filtered: 0, upserted: 0 };
    try {
      const allItems = await fetchBids(config, startDt, endDt, (progress) =>
        onProgress?.({ type: "page", date, ...progress }),
      ).catch((err: unknown) => {
        if (!(err instanceof PartialBidError)) throw err;
        result.error = err.message;
        return err.items;
      });
      const filtered = allItems.filter((item) => isTargetBid(item, rules));
      console.log(`${logPrefix} ${date}: 전체 ${allItems.length}건 → 필터 후 ${filtered.length}건`);

      const upserted = filtered.length > 0 ? await upsertBids(env.DB, filtered) : 0;
      if (filtered.length > 0) console.log(`${logPrefix} ${date}: ${upserted}건 upsert`);
      result.fetched = allItems.length;
      result.filtered = filtered.length;
      result.upserted = upserted;
    } catch (err) {
      result.error = err instanceof Error ? err.message : String(err);
    }

    results.push(result);
    if (result.error !== undefined) {
      console.error(`${logPrefix} ${date} 수집 실패:`, result.error);
      await onProgress?.({ type: "day-error", date, error: result.error });
    } else {
      await onProgress?.({ type: "day-complete", ...result });
    }
  }

  return results;
}
