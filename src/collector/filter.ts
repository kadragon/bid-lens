import type { BidItem } from "./types";

/** 동적 수집 필터 규칙. 각 그룹은 패턴 문자열 배열. */
export interface FilterRules {
  /** dmndInsttNm 에 포함되어야 함 (그룹 내 OR). 빈 그룹 → 제약 비활성. */
  dmndInclude: string[];
  /** dmndInsttNm 에 포함되면 제외. */
  dmndExclude: string[];
  /** bsnsDivNm 완전일치 중 하나여야 함. 빈 그룹 → 제약 비활성. */
  bsnsDivEquals: string[];
  /** bidNtceNm 에 포함되면 제외. */
  nameExclude: string[];
  /** 업종 세그먼트에 포함되어야 함 (그룹 내 OR). 빈 그룹 → 업종 제약 비활성. */
  industryInclude: string[];
  /** 업종 세그먼트에 포함되면 해당 세그먼트 탈락. */
  industryExclude: string[];
}

/**
 * Each rule group and its rule_type in D1 filter_rules — the only list of rule types.
 * A group added to FilterRules does not compile until it has a type here.
 */
const RULE_TYPE_BY_GROUP = {
  dmndInclude: "dmnd_include",
  dmndExclude: "dmnd_exclude",
  bsnsDivEquals: "bsns_div_equals",
  nameExclude: "name_exclude",
  industryInclude: "industry_include",
  industryExclude: "industry_exclude",
} as const satisfies Record<keyof FilterRules, string>;

const RULE_GROUPS = Object.keys(RULE_TYPE_BY_GROUP) as (keyof FilterRules)[];

/** rule_type 식별자 — D1 filter_rules.rule_type 와 1:1. */
export type RuleType = (typeof RULE_TYPE_BY_GROUP)[keyof FilterRules];

export function isRuleType(v: string): v is RuleType {
  return (Object.values(RULE_TYPE_BY_GROUP) as string[]).includes(v);
}

/** Collect stored rules into their groups, in row order. Rows of an unknown type are ignored. */
export function groupRules(rows: readonly { rule_type: string; pattern: string }[]): FilterRules {
  const rules: Partial<FilterRules> = {};
  for (const group of RULE_GROUPS) {
    const type = RULE_TYPE_BY_GROUP[group];
    rules[group] = rows.filter((row) => row.rule_type === type).map((row) => row.pattern);
  }
  return rules as FilterRules;
}

/**
 * 기본 규칙 — 하드코딩 시절 동작과 동일.
 * migrations/0002_filter_rules.sql 시드값과 **반드시 동기**.
 */
export const DEFAULT_RULES: FilterRules = {
  dmndInclude: ["대학"],
  dmndExclude: ["병원"],
  bsnsDivEquals: ["용역"],
  nameExclude: ["유지보수"],
  industryInclude: ["소프트웨어", "컴퓨터", "정보보호", "이러닝서비스업", "정보통신"],
  industryExclude: ["디지털콘텐츠개발서비스사업"],
};

export interface SegmentInfo {
  segment: string;
  /** industryInclude 에서 최초 매칭된 패턴. 없으면 null. excluded=true 이면 항상 null. */
  matchedBy: string | null;
  /** industryExclude 패턴에 매칭 → 이 세그먼트는 탈락. */
  excluded: boolean;
}

interface SegmentVerdict {
  segment: string;
  /** First matching industryInclude pattern; null when none matches or the group is empty. */
  includedBy: string | null;
  /** First matching industryExclude pattern; null when none matches. */
  excludedBy: string | null;
  /** Meets the include rule — an empty industryInclude lifts the constraint. */
  included: boolean;
}

/** The industry segment rule — single implementation behind explainBid and classifySegments. */
function judgeSegments(indstrytyNm: string, rules: FilterRules): SegmentVerdict[] {
  return indstrytyNm.split(",").map((raw) => {
    const segment = raw.trim();
    const includedBy = rules.industryInclude.find((kw) => segment.includes(kw)) ?? null;
    const excludedBy = rules.industryExclude.find((kw) => segment.includes(kw)) ?? null;
    const included = rules.industryInclude.length === 0 || includedBy !== null;
    return { segment, includedBy, excludedBy, included };
  });
}

/**
 * 업종 문자열을 세그먼트별 분류 — 시각화용 (판정은 judgeSegments 공유).
 * industryInclude 빈 그룹 → matchedBy 항상 null (포함 제약 해제 상태).
 */
export function classifySegments(indstrytyNm: string, rules: FilterRules): SegmentInfo[] {
  return judgeSegments(indstrytyNm, rules).map(({ segment, includedBy, excludedBy }) => {
    const excluded = excludedBy !== null;
    return { segment, matchedBy: excluded ? null : includedBy, excluded };
  });
}

/** BidItem fields the filter reads. */
export type FilterInput = Pick<
  BidItem,
  "dmndInsttNm" | "bsnsDivNm" | "bidNtceNm" | "bidprcPsblIndstrytyNm"
>;

/** Filter verdict plus the reason behind it. */
export interface BidVerdict {
  pass: boolean;
  /** Rule that rejected the bid; null when pass. Industry rejections use industry_include / industry_exclude. */
  rule: RuleType | null;
  /**
   * Pattern behind the verdict — on reject: the matched exclude pattern (null for an unmet include rule);
   * on pass: the matched industryInclude pattern (null when industryInclude is empty).
   */
  keyword: string | null;
}

function reject(rule: RuleType, keyword: string | null = null): BidVerdict {
  return { pass: false, rule, keyword };
}

/**
 * University SW service bid verdict with its reason — the single implementation behind isTargetBid.
 *
 * Conditions (AND, evaluated in order; the first failing one is reported):
 * 1. dmndInsttNm contains one of dmndInclude (empty group → skipped)
 * 2. dmndInsttNm contains none of dmndExclude
 * 3. bsnsDivNm equals one of bsnsDivEquals (empty group → skipped)
 * 4. bidNtceNm contains none of nameExclude
 * 5. Some industry segment matches industryInclude AND no industryExclude
 *    (empty industryInclude → include constraint skipped)
 */
export function explainBid(item: FilterInput, rules: FilterRules = DEFAULT_RULES): BidVerdict {
  if (
    rules.dmndInclude.length > 0 &&
    !rules.dmndInclude.some((kw) => item.dmndInsttNm.includes(kw))
  )
    return reject("dmnd_include");
  const dmndExcluded = rules.dmndExclude.find((kw) => item.dmndInsttNm.includes(kw));
  if (dmndExcluded !== undefined) return reject("dmnd_exclude", dmndExcluded);
  if (rules.bsnsDivEquals.length > 0 && !rules.bsnsDivEquals.includes(item.bsnsDivNm))
    return reject("bsns_div_equals");
  const nameExcluded = rules.nameExclude.find((kw) => item.bidNtceNm.includes(kw));
  if (nameExcluded !== undefined) return reject("name_exclude", nameExcluded);

  // Empty industryInclude lifts the include constraint, but industryExclude always applies
  // (consistent with dmnd/name exclude). Per segment — any segment not excluded passes.
  // Only a segment that met the include rule and was then excluded is reported as industry_exclude.
  let excludedBy: string | null = null;
  for (const seg of judgeSegments(item.bidprcPsblIndstrytyNm, rules)) {
    if (!seg.included) continue;
    if (seg.excludedBy === null) return { pass: true, rule: null, keyword: seg.includedBy };
    excludedBy ??= seg.excludedBy;
  }
  return excludedBy === null ? reject("industry_include") : reject("industry_exclude", excludedBy);
}

/** University SW service bid filter — pure function with injected rules. Conditions: see explainBid. */
export function isTargetBid(item: BidItem, rules: FilterRules = DEFAULT_RULES): boolean {
  return explainBid(item, rules).pass;
}

export interface VerdictChange<T> {
  item: T;
  before: BidVerdict;
  after: BidVerdict;
}

export interface RuleComparison<T> {
  /** passed under before, rejected under after */
  newlyExcluded: VerdictChange<T>[];
  /** rejected under before, passed under after */
  newlyIncluded: VerdictChange<T>[];
  /** samples whose pass/fail did not change */
  unchanged: number;
}

/** Apply both rule sets to the samples and collect bids whose pass/fail flips — for trying rules before saving. */
export function compareRules<T extends FilterInput>(
  items: readonly T[],
  before: FilterRules,
  after: FilterRules,
): RuleComparison<T> {
  const result: RuleComparison<T> = { newlyExcluded: [], newlyIncluded: [], unchanged: 0 };
  for (const item of items) {
    const change = { item, before: explainBid(item, before), after: explainBid(item, after) };
    if (change.before.pass === change.after.pass) result.unchanged++;
    else if (change.before.pass) result.newlyExcluded.push(change);
    else result.newlyIncluded.push(change);
  }
  return result;
}

const INPUT_KEYS: readonly (keyof FilterInput)[] = [
  "dmndInsttNm",
  "bsnsDivNm",
  "bidNtceNm",
  "bidprcPsblIndstrytyNm",
];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

// Mirrors production: addFilterRule trims and rejects empty patterns, and getFilterRules falls
// back to DEFAULT_RULES when no rule is enabled (src/db/repo.ts). Pure: throws Error on bad input.
export function parseFilterRules(raw: unknown): { rules: FilterRules; usedDefault: boolean } {
  if (!isRecord(raw)) throw new Error("expected a FilterRules object");
  const rules: Partial<FilterRules> = {};
  for (const key of RULE_GROUPS) {
    const v = raw[key];
    if (!Array.isArray(v) || !v.every((p) => typeof p === "string")) {
      throw new Error(`"${key}" must be a string array`);
    }
    const patterns = v.map((p: string) => p.trim());
    if (patterns.includes("")) throw new Error(`"${key}" has an empty pattern`);
    rules[key] = patterns;
  }
  if (RULE_GROUPS.every((key) => rules[key]?.length === 0)) {
    return { rules: structuredClone(DEFAULT_RULES), usedDefault: true };
  }
  return { rules: rules as FilterRules, usedDefault: false };
}

// Validates sample notices for the rule trial; items are returned as-is (extra fields kept).
export function parseFilterInputs(raw: unknown): (FilterInput & Record<string, unknown>)[] {
  if (!Array.isArray(raw)) throw new Error("expected an array of notices");
  return raw.map((item: unknown, i) => {
    if (!isRecord(item)) throw new Error(`[${i}]: expected an object`);
    for (const key of INPUT_KEYS) {
      if (typeof item[key] !== "string") throw new Error(`[${i}]: "${key}" must be a string`);
    }
    return item as FilterInput & Record<string, unknown>;
  });
}
