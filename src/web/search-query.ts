import type { HonoRequest } from "hono";
import { kstDateIso } from "../util/date";

/**
 * The bid search a request asks for. This module reads and writes its URL parameters; the search
 * form in render.ts submits the same names.
 */
export interface SearchQuery {
  q: string;
  dmnd: string;
  from: string;
  to: string;
  page: number;
  includeClosed: boolean;
  /** Reference date for closed notices, YYYY-MM-DD in KST. Not a URL parameter. */
  today: string;
}

/** Clamps to at least 1. A missing or non-integer value, or one too large for SQLite, takes the fallback. */
export function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const value = Number(raw ?? fallback);
  return Number.isSafeInteger(value) ? Math.max(1, value) : fallback;
}

export function parseSearchQuery(req: HonoRequest): SearchQuery {
  const includeClosed = req.query("includeClosed");
  return {
    q: req.query("q") ?? "",
    dmnd: req.query("dmnd") ?? "",
    from: req.query("from") ?? "",
    to: req.query("to") ?? "",
    page: parsePositiveInt(req.query("page"), 1),
    includeClosed: includeClosed === "1" || includeClosed === "true",
    today: kstDateIso(new Date()),
  };
}

/** List page URL for the same search on another page — the inverse of parseSearchQuery. */
export function searchPageUrl(query: SearchQuery, page: number): string {
  const params = new URLSearchParams();
  if (query.q) params.set("q", query.q);
  if (query.dmnd) params.set("dmnd", query.dmnd);
  if (query.from) params.set("from", query.from);
  if (query.to) params.set("to", query.to);
  if (query.includeClosed) params.set("includeClosed", "1");
  params.set("page", String(page));
  return `/?${params.toString()}`;
}
