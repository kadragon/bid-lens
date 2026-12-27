import { DEFAULT_RULES, type FilterRules, groupRules, isRuleType } from "../collector/filter";
import type { BidItem } from "../collector/types";

export interface BidRow {
  bid_ntce_no: string;
  bid_ntce_ord: string;
  bid_ntce_nm: string | null;
  bid_ntce_sttus_nm: string | null;
  bid_ntce_date: string | null;
  bsns_div_nm: string | null;
  ntce_instt_nm: string | null;
  dmnd_instt_nm: string | null;
  cntrct_cncls_mthd_nm: string | null;
  bid_clse_date: string | null;
  bid_clse_tm: string | null;
  openg_date: string | null;
  openg_tm: string | null;
  asign_bdgt_amt: number | null;
  presmpt_prce: number | null;
  bidprc_psbl_indstryty_nm: string | null;
  bid_ntce_url: string | null;
  proposal_request_file_nm: string | null;
  proposal_request_url: string | null;
  collected_at: string;
  history_ords?: string;
}

/** 마감 상태 어휘 — 검색 필터(`searchBids`)와 상태 배지(`renderStatusBadge`)가 공유하는 단일 원천. */
export const CLOSED_STATUS_KEYWORDS = ["마감", "취소", "종료", "개찰"] as const;

export interface SearchParams {
  q?: string;
  dmnd?: string;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
  clampPage?: boolean;
  /** true면 마감 지난 공고 포함. 기본 false → 마감 공고 제외. */
  includeClosed?: boolean;
  /** 마감 기준일 YYYY-MM-DD (KST). includeClosed=false일 때만 사용. 생략 시 마감 필터 비활성. */
  today?: string;
}

export interface SearchResult {
  rows: BidRow[];
  total: number;
  page: number;
  pageSize: number;
}

function parseAmount(v: string): number | null {
  const n = Number(v);
  return Number.isNaN(n) || n === 0 ? null : n;
}

/**
 * Condition for a literal substring match on a bound word. Not LIKE: D1 rejects a pattern over 50
 * bytes, which is 17 Korean characters. `lower()` folds ASCII only, the same case rule as LIKE.
 */
function containsWord(column: "bid_ntce_nm" | "dmnd_instt_nm"): string {
  return `instr(lower(${column}), lower(?)) > 0`;
}

/**
 * Words used per search field; the rest are ignored. Each word costs one bound parameter and one
 * level of expression depth, and D1 allows 100 of each per query. The cap is per field so that a
 * long title search cannot drop the institution filter.
 */
const MAX_WORDS_PER_FIELD = 30;

function searchWords(v: string): string[] {
  return v.trim().split(/\s+/).filter(Boolean).slice(0, MAX_WORDS_PER_FIELD);
}

/** Columns of `bids`. `history_ords` is computed by searchBids, not stored. */
type BidColumn = Exclude<keyof BidRow, "history_ords">;

/**
 * Each stored column and the value it takes from a collected notice, the only place that pairs them.
 * A column added to BidRow does not compile until it has a value here.
 */
const BID_COLUMN_VALUES: Record<
  BidColumn,
  (item: BidItem, collectedAt: string) => string | number | null
> = {
  bid_ntce_no: (item) => item.bidNtceNo,
  bid_ntce_ord: (item) => item.bidNtceOrd,
  bid_ntce_nm: (item) => item.bidNtceNm,
  bid_ntce_sttus_nm: (item) => item.bidNtceSttusNm,
  bid_ntce_date: (item) => item.bidNtceDate,
  bsns_div_nm: (item) => item.bsnsDivNm,
  ntce_instt_nm: (item) => item.ntceInsttNm,
  dmnd_instt_nm: (item) => item.dmndInsttNm,
  cntrct_cncls_mthd_nm: (item) => item.cntrctCnclsMthdNm,
  bid_clse_date: (item) => item.bidClseDate,
  bid_clse_tm: (item) => item.bidClseTm,
  openg_date: (item) => item.opengDate,
  openg_tm: (item) => item.opengTm,
  asign_bdgt_amt: (item) => parseAmount(item.asignBdgtAmt),
  presmpt_prce: (item) => parseAmount(item.presmptPrce),
  bidprc_psbl_indstryty_nm: (item) => item.bidprcPsblIndstrytyNm,
  bid_ntce_url: (item) => item.bidNtceUrl,
  proposal_request_file_nm: (item) => item.proposalRequestFileNm ?? null,
  proposal_request_url: (item) => item.proposalRequestUrl ?? null,
  collected_at: (_item, collectedAt) => collectedAt,
};

const BID_COLUMNS = Object.keys(BID_COLUMN_VALUES) as BidColumn[];
const BID_KEY: readonly BidColumn[] = ["bid_ntce_no", "bid_ntce_ord"];
/** Kept when a later collection has no value: the attachment feed can fail while the bids arrive. */
const KEPT_WHEN_MISSING: readonly BidColumn[] = [
  "proposal_request_file_nm",
  "proposal_request_url",
];

// Built from the constant column names above only; every value is a bound parameter.
const UPSERT_BID_SQL = `
  INSERT INTO bids (${BID_COLUMNS.join(", ")})
  VALUES (${BID_COLUMNS.map(() => "?").join(", ")})
  ON CONFLICT(${BID_KEY.join(", ")}) DO UPDATE SET
  ${BID_COLUMNS.filter((column) => !BID_KEY.includes(column))
    .map((column) =>
      KEPT_WHEN_MISSING.includes(column)
        ? `${column} = COALESCE(excluded.${column}, bids.${column})`
        : `${column} = excluded.${column}`,
    )
    .join(", ")}
`.trim();

export async function upsertBids(db: D1Database, items: BidItem[]): Promise<number> {
  if (items.length === 0) return 0;

  const now = new Date().toISOString();
  const stmts = items.map((item) =>
    db
      .prepare(UPSERT_BID_SQL)
      .bind(...BID_COLUMNS.map((column) => BID_COLUMN_VALUES[column](item, now))),
  );

  await db.batch(stmts);
  return items.length;
}

export async function searchBids(db: D1Database, params: SearchParams): Promise<SearchResult> {
  const requestedPage = Math.max(1, params.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, params.pageSize ?? 20));

  const conditions: string[] = [];
  const bindings: (string | number)[] = [];

  if (params.q) {
    for (const token of searchWords(params.q)) {
      conditions.push(containsWord("bid_ntce_nm"));
      bindings.push(token);
    }
  }
  if (params.dmnd) {
    // Institution searches need substring matches inside a single FTS token.
    for (const token of searchWords(params.dmnd)) {
      conditions.push(containsWord("dmnd_instt_nm"));
      bindings.push(token);
    }
  }
  if (params.from) {
    conditions.push("bid_ntce_date >= ?");
    bindings.push(params.from);
  }
  if (params.to) {
    conditions.push("bid_ntce_date <= ?");
    bindings.push(params.to);
  }
  // 마감 지난 공고 제외 (soft 필터 — 삭제 없음). bid_clse_date 저장 포맷은 YYYY-MM-DD
  // (prod 확인 — client.ts raw 저장). today도 동일 포맷이라 사전순=시간순 비교 성립.
  // 컬럼 미래핑 → idx_bids_clse 사용. null·빈값은 정보 없음 → 숨기지 않음.
  if (!params.includeClosed && params.today) {
    conditions.push("(bid_clse_date IS NULL OR bid_clse_date = '' OR bid_clse_date >= ?)");
    bindings.push(params.today);

    // 마감/취소 상태 공고 제외 — 미래 마감일이어도 상태가 종료면 노출 대상 아님.
    // 키워드는 고정 내부 상수라 LIKE 메타문자 없음 → ESCAPE 불필요.
    const statusNotLike = CLOSED_STATUS_KEYWORDS.map(() => "bid_ntce_sttus_nm NOT LIKE ?").join(
      " AND ",
    );
    conditions.push(`(bid_ntce_sttus_nm IS NULL OR (${statusNotLike}))`);
    for (const keyword of CLOSED_STATUS_KEYWORDS) bindings.push(`%${keyword}%`);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  // Keep the total, clamped page and rows in one snapshot, even during a collection.
  const pageSql = params.clampPage ? "MIN(?, 1 + MAX(0, COUNT(*) - 1) / CAST(? AS INTEGER))" : "?";
  bindings.push(requestedPage);
  if (params.clampPage) bindings.push(pageSize);

  const querySql = `
    WITH ranked AS (
      SELECT *,
             ROW_NUMBER() OVER (PARTITION BY bid_ntce_no ORDER BY bid_ntce_ord DESC) as rn
      FROM bids
    ),
    latest_bids AS (
      SELECT * FROM ranked WHERE rn = 1
    ),
    filtered AS (
      SELECT * FROM latest_bids ${where}
    ),
    totals AS (
      SELECT COUNT(*) AS total, ${pageSql} AS page FROM filtered
    ),
    paginated AS (
      SELECT * FROM filtered
      ORDER BY bid_ntce_date DESC, bid_ntce_no DESC
      LIMIT ? OFFSET (SELECT (page - 1) * ? FROM totals)
    )
    SELECT *,
           (SELECT GROUP_CONCAT(b2.bid_ntce_ord, ',') FROM bids b2 WHERE b2.bid_ntce_no = paginated.bid_ntce_no ORDER BY b2.bid_ntce_ord ASC) as history_ords
    FROM totals LEFT JOIN paginated ON TRUE
    ORDER BY bid_ntce_date DESC, bid_ntce_no DESC
  `.trim();

  // The LEFT JOIN keeps the metadata even when the requested page has no rows.
  type PageRow = (BidRow | { bid_ntce_no: null }) & { total: number; page: number };
  const { results } = await db
    .prepare(querySql)
    .bind(...bindings, pageSize, pageSize)
    .all<PageRow>();
  const rows = results.flatMap((result) => {
    if (result.bid_ntce_no === null) return [];
    const { total: _total, page: _page, ...row } = result;
    return [row];
  });
  return { rows, total: results[0]?.total ?? 0, page: results[0]?.page ?? 1, pageSize };
}

export interface FilterRuleRow {
  id: number;
  rule_type: string;
  pattern: string;
  enabled: number;
  created_at: string;
}

/**
 * 활성(enabled=1) 규칙을 그룹핑해 FilterRules 반환.
 * 활성 규칙 0건(미시드 또는 전체 비활성) → DEFAULT_RULES 폴백 (fail-safe).
 */
export async function getFilterRules(db: D1Database): Promise<FilterRules> {
  const res = await db
    .prepare("SELECT rule_type, pattern FROM filter_rules WHERE enabled = 1")
    .all<{ rule_type: string; pattern: string }>();

  // 참조 반환 시 호출부 mutation 이 전역 상수 오염 → 복제.
  if (res.results.length === 0) return structuredClone(DEFAULT_RULES);

  return groupRules(res.results);
}

/** 어드민용 — 비활성 포함 전체 규칙 (rule_type, id 순). */
export async function listFilterRules(db: D1Database): Promise<FilterRuleRow[]> {
  const res = await db
    .prepare(
      "SELECT id, rule_type, pattern, enabled, created_at FROM filter_rules ORDER BY rule_type, id",
    )
    .all<FilterRuleRow>();
  return res.results;
}

export async function addFilterRule(
  db: D1Database,
  ruleType: string,
  pattern: string,
): Promise<void> {
  if (!isRuleType(ruleType)) throw new Error(`invalid rule_type: ${ruleType}`);
  const trimmed = pattern.trim();
  if (trimmed === "") throw new Error("pattern must not be empty");

  // 중복 (rule_type, pattern) → 새 행 만들지 않고 기존 행 재활성화 (idempotent add).
  await db
    .prepare(
      "INSERT INTO filter_rules (rule_type, pattern, enabled, created_at) VALUES (?, ?, 1, ?) " +
        "ON CONFLICT(rule_type, pattern) DO UPDATE SET enabled = 1",
    )
    .bind(ruleType, trimmed, new Date().toISOString())
    .run();
}

export async function deleteFilterRule(db: D1Database, id: number): Promise<void> {
  await db.prepare("DELETE FROM filter_rules WHERE id = ?").bind(id).run();
}

export async function setFilterRuleEnabled(
  db: D1Database,
  id: number,
  enabled: boolean,
): Promise<void> {
  await db
    .prepare("UPDATE filter_rules SET enabled = ? WHERE id = ?")
    .bind(enabled ? 1 : 0, id)
    .run();
}

// --- login rate-limiting ---

export async function countRecentFailures(
  db: D1Database,
  ip: string,
  since: number,
): Promise<number> {
  const res = await db
    .prepare(
      "SELECT COUNT(*) as count FROM login_attempts WHERE ip = ? AND attempted_at >= ? AND success = 0",
    )
    .bind(ip, since)
    .first<{ count: number }>();
  return res?.count ?? 0;
}

export async function recordLoginFailure(db: D1Database, ip: string, now: number): Promise<void> {
  await db
    .prepare("INSERT INTO login_attempts (ip, attempted_at, success) VALUES (?, ?, 0)")
    .bind(ip, now)
    .run();
}

export async function clearLoginFailures(db: D1Database, ip: string): Promise<void> {
  await db.prepare("DELETE FROM login_attempts WHERE ip = ? AND success = 0").bind(ip).run();
}

export async function pruneOldLoginAttempts(db: D1Database, before: number): Promise<void> {
  await db.prepare("DELETE FROM login_attempts WHERE attempted_at < ?").bind(before).run();
}
