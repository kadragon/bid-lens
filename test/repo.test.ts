import { applyD1Migrations, env } from "cloudflare:test";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_RULES } from "../src/collector/filter";
import type { BidItem } from "../src/collector/types";
import {
  addFilterRule,
  CLOSED_STATUS_KEYWORDS,
  deleteFilterRule,
  getFilterRules,
  listFilterRules,
  searchBids,
  setFilterRuleEnabled,
  upsertBids,
} from "../src/db/repo";
import { bid } from "./koneps";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM bids").run();
});

it("leaves no bids_fts tables or sync triggers after migrations", async () => {
  const { results } = await env.DB.prepare(
    `SELECT name FROM sqlite_schema
     WHERE name GLOB 'bids_fts*' OR name IN ('bids_ai', 'bids_ad', 'bids_au')`,
  ).all();
  expect(results).toEqual([]);
});

describe("searchBids close-date handling", () => {
  it("keeps closed bids in default results", async () => {
    await upsertBids(env.DB, [
      bid({ bidNtceNo: "past", bidClseDate: "2026-05-28" }),
      bid({ bidNtceNo: "today", bidClseDate: "2026-05-29" }),
      bid({ bidNtceNo: "future", bidClseDate: "2026-06-01" }),
      bid({ bidNtceNo: "empty", bidClseDate: "" }),
    ]);

    const res = await searchBids(env.DB, {});
    const nos = res.rows.map((r) => r.bid_ntce_no).sort();

    expect(nos).toEqual(["empty", "future", "past", "today"]);
    expect(res.total).toBe(4);
  });

  it("combines q with closed bids still visible", async () => {
    await upsertBids(env.DB, [
      bid({ bidNtceNo: "a", bidNtceNm: "AI 플랫폼 구축", bidClseDate: "2026-05-28" }),
      bid({ bidNtceNo: "b", bidNtceNm: "AI 플랫폼 운영", bidClseDate: "2026-06-01" }),
      bid({ bidNtceNo: "c", bidNtceNm: "포털 구축", bidClseDate: "2026-06-01" }), // q 불일치
    ]);

    const res = await searchBids(env.DB, { q: "플랫폼" });
    const nos = res.rows.map((r) => r.bid_ntce_no).sort();

    expect(nos).toEqual(["a", "b"]);
  });
});

const TODAY = "2026-05-29";

describe("searchBids closed-notice soft filter", () => {
  it("excludes a cancelled notice even when its close date is in the future", async () => {
    await upsertBids(env.DB, [
      bid({ bidNtceNo: "cancelled", bidNtceSttusNm: "취소", bidClseDate: "2026-12-31" }),
      bid({ bidNtceNo: "open", bidNtceSttusNm: "공고중", bidClseDate: "2026-12-31" }),
    ]);

    const res = await searchBids(env.DB, { today: TODAY });

    expect(res.rows.map((r) => r.bid_ntce_no)).toEqual(["open"]);
    expect(res.total).toBe(1);
  });

  it("excludes every closed status keyword and keeps a NULL status", async () => {
    await upsertBids(env.DB, [
      ...CLOSED_STATUS_KEYWORDS.map((kw, i) =>
        bid({ bidNtceNo: `closed-${i}`, bidNtceSttusNm: `입찰${kw}`, bidClseDate: "2026-12-31" }),
      ),
      bid({ bidNtceNo: "nostatus", bidClseDate: "2026-12-31" }),
      bid({ bidNtceNo: "open", bidClseDate: "2026-12-31" }),
    ]);
    await env.DB.prepare(
      "UPDATE bids SET bid_ntce_sttus_nm = NULL WHERE bid_ntce_no = 'nostatus'",
    ).run();

    const res = await searchBids(env.DB, { today: TODAY });
    const nos = res.rows.map((r) => r.bid_ntce_no).sort();

    expect(nos).toEqual(["nostatus", "open"]);
  });

  it("excludes a past close date and keeps NULL or empty ones", async () => {
    await upsertBids(env.DB, [
      bid({ bidNtceNo: "past", bidClseDate: "2026-05-28" }),
      bid({ bidNtceNo: "today", bidClseDate: TODAY }),
      bid({ bidNtceNo: "future", bidClseDate: "2026-06-01" }),
      bid({ bidNtceNo: "empty", bidClseDate: "" }),
      bid({ bidNtceNo: "nullish", bidClseDate: "" }),
    ]);
    await env.DB.prepare(
      "UPDATE bids SET bid_clse_date = NULL WHERE bid_ntce_no = 'nullish'",
    ).run();

    const res = await searchBids(env.DB, { today: TODAY });
    const nos = res.rows.map((r) => r.bid_ntce_no).sort();

    expect(nos).toEqual(["empty", "future", "nullish", "today"]);
  });

  it("returns closed notices when includeClosed is set", async () => {
    await upsertBids(env.DB, [
      bid({ bidNtceNo: "cancelled", bidNtceSttusNm: "취소", bidClseDate: "2026-12-31" }),
      bid({ bidNtceNo: "past", bidClseDate: "2026-05-28" }),
      bid({ bidNtceNo: "open", bidClseDate: "2026-12-31" }),
    ]);

    const res = await searchBids(env.DB, { today: TODAY, includeClosed: true });
    const nos = res.rows.map((r) => r.bid_ntce_no).sort();

    expect(nos).toEqual(["cancelled", "open", "past"]);
    expect(res.total).toBe(3);
  });
});

describe("searchBids revisions and paging", () => {
  it("returns a consistent total and page while a collection inserts a notice", async () => {
    const [result] = await Promise.all([
      searchBids(env.DB, {}),
      upsertBids(env.DB, [bid({ bidNtceNo: "new" })]),
    ]);

    expect(result.rows).toHaveLength(result.total);
  });

  it("counts and pages the latest revision of each matching notice", async () => {
    await upsertBids(env.DB, [
      bid({ bidNtceNo: "a", bidNtceOrd: "00", bidNtceDate: "2026-05-01" }),
      bid({ bidNtceNo: "a", bidNtceOrd: "01", bidNtceDate: "2026-05-04" }),
      bid({ bidNtceNo: "b", bidNtceDate: "2026-05-03" }),
      bid({ bidNtceNo: "c", bidNtceDate: "2026-05-02" }),
      // The tie with b crosses the page boundary. The higher notice number comes first.
      bid({ bidNtceNo: "ab", bidNtceDate: "2026-05-03" }),
      // Only its superseded revision matches the search word.
      bid({ bidNtceNo: "renamed", bidNtceOrd: "00" }),
      bid({ bidNtceNo: "renamed", bidNtceOrd: "01", bidNtceNm: "다른 사업" }),
    ]);
    const search = (page: number) => searchBids(env.DB, { q: "테스트", page, pageSize: 2 });

    const first = await search(1);
    expect(first.rows.map((r) => [r.bid_ntce_no, r.bid_ntce_ord, r.history_ords])).toEqual([
      ["a", "01", "00,01"],
      ["b", "00", "00"],
    ]);
    expect(first.total).toBe(4);

    const second = await search(2);
    expect(second.rows.map((r) => r.bid_ntce_no)).toEqual(["ab", "c"]);
    expect(second.total).toBe(4);
  });
});

describe("searchBids text matching and escaping", () => {
  it("matches a title substring within a token", async () => {
    const title = "한국교원대학교 정보시스템 구축";
    await upsertBids(env.DB, [bid({ bidNtceNo: "infix", bidNtceNm: title })]);

    const res = await searchBids(env.DB, { q: "교원대학교" });

    expect(res.rows.map((row) => row.bid_ntce_nm)).toEqual([title]);
    expect(res.total).toBe(1);
  });

  it("matches multiple words split by space (AND matching)", async () => {
    await upsertBids(env.DB, [
      bid({ bidNtceNo: "a", bidNtceNm: "AI 플랫폼 구축 사업" }),
      bid({ bidNtceNo: "b", bidNtceNm: "AI 시스템 구축" }),
      bid({ bidNtceNo: "c", bidNtceNm: "플랫폼 운영 사업" }),
    ]);

    const res = await searchBids(env.DB, { q: "AI 플랫폼" });
    const nos = res.rows.map((r) => r.bid_ntce_no).sort();

    expect(nos).toEqual(["a"]);
  });

  it("matches q percent literally", async () => {
    await upsertBids(env.DB, [
      bid({ bidNtceNo: "lit", bidNtceNm: "할인 50% 행사" }),
      bid({ bidNtceNo: "other", bidNtceNm: "할인 5000원 행사" }),
    ]);

    const res = await searchBids(env.DB, { q: "50%" });

    expect(res.rows.map((r) => r.bid_ntce_no)).toEqual(["lit"]);
    expect(res.total).toBe(1);
  });

  it("matches an institution name within a token", async () => {
    await upsertBids(env.DB, [
      bid({ bidNtceNo: "institution", dmndInsttNm: "한국교원대학교" }),
      bid({ bidNtceNo: "title", bidNtceNm: "교원대학교 시스템 구축" }),
    ]);

    const res = await searchBids(env.DB, { dmnd: "교원대학교" });

    expect(res.rows.map((r) => r.bid_ntce_no)).toEqual(["institution"]);
    expect(res.total).toBe(1);
  });

  it("matches dmnd underscore literally", async () => {
    await upsertBids(env.DB, [
      bid({ bidNtceNo: "u", dmndInsttNm: "A_대학교" }),
      bid({ bidNtceNo: "v", dmndInsttNm: "AX대학교" }),
    ]);

    const res = await searchBids(env.DB, { dmnd: "A_대" });

    expect(res.rows.map((r) => r.bid_ntce_no)).toEqual(["u"]);
  });

  it("handles double quotes safely", async () => {
    await upsertBids(env.DB, [
      bid({ bidNtceNo: "quote", bidNtceNm: '스마트 "캠퍼스" 구축' }),
      bid({ bidNtceNo: "plain", bidNtceNm: "스마트 캠퍼스 구축" }),
    ]);

    const res = await searchBids(env.DB, { q: '"캠퍼스"' });
    const nos = res.rows.map((r) => r.bid_ntce_no);
    expect(nos).toEqual(["quote"]);
  });
});

describe("upsertBids column mapping", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const item: BidItem = {
    bidNtceNo: "map",
    bidNtceOrd: "01",
    bidNtceNm: "v-name",
    bidNtceSttusNm: "v-status",
    bidNtceDate: "v-notice-date",
    bsnsDivNm: "v-division",
    ntceInsttNm: "v-notice-institution",
    dmndInsttNm: "v-demand-institution",
    cntrctCnclsMthdNm: "v-method",
    bidClseDate: "v-close-date",
    bidClseTm: "v-close-time",
    opengDate: "v-open-date",
    opengTm: "v-open-time",
    asignBdgtAmt: "111",
    presmptPrce: "222",
    bidprcPsblIndstrytyNm: "v-industry",
    bidNtceUrl: "v-url",
    proposalRequestFileNm: "v-file",
    proposalRequestUrl: "v-file-url",
  };
  const row = {
    bid_ntce_no: "map",
    bid_ntce_ord: "01",
    bid_ntce_nm: "v-name",
    bid_ntce_sttus_nm: "v-status",
    bid_ntce_date: "v-notice-date",
    bsns_div_nm: "v-division",
    ntce_instt_nm: "v-notice-institution",
    dmnd_instt_nm: "v-demand-institution",
    cntrct_cncls_mthd_nm: "v-method",
    bid_clse_date: "v-close-date",
    bid_clse_tm: "v-close-time",
    openg_date: "v-open-date",
    openg_tm: "v-open-time",
    asign_bdgt_amt: 111,
    presmpt_prce: 222,
    bidprc_psbl_indstryty_nm: "v-industry",
    bid_ntce_url: "v-url",
    proposal_request_file_nm: "v-file",
    proposal_request_url: "v-file-url",
    collected_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    history_ords: "01",
  };

  it("stores every field in its own column", async () => {
    await upsertBids(env.DB, [item]);

    expect((await searchBids(env.DB, {})).rows[0]).toMatchObject(row);
  });

  it("overwrites every column when the notice is collected again", async () => {
    const old = Object.fromEntries(Object.keys(item).map((key) => [key, "old"]));
    vi.useFakeTimers({ now: new Date("2026-05-01T00:00:00.000Z"), toFake: ["Date"] });
    await upsertBids(env.DB, [{ ...item, ...old, bidNtceNo: "map", bidNtceOrd: "01" }]);

    vi.setSystemTime(new Date("2026-05-02T00:00:00.000Z"));
    await upsertBids(env.DB, [item]);

    const res = await searchBids(env.DB, {});
    expect(res.total).toBe(1);
    expect(res.rows[0]).toMatchObject({ ...row, collected_at: "2026-05-02T00:00:00.000Z" });
  });

  it.each(["0", "", "미정"])("stores amount %j as unknown", async (amount) => {
    await upsertBids(env.DB, [{ ...item, asignBdgtAmt: amount, presmptPrce: amount }]);

    expect((await searchBids(env.DB, {})).rows[0]).toMatchObject({
      asign_bdgt_amt: null,
      presmpt_prce: null,
    });
  });
});

describe("upsertBids proposal request attachment", () => {
  it("stores proposal request link fields", async () => {
    await upsertBids(env.DB, [
      bid({
        bidNtceNo: "rfp",
        proposalRequestFileNm: "기술제안서.hwp",
        proposalRequestUrl: "https://example.com/rfp",
      }),
    ]);

    const res = await searchBids(env.DB, { q: "테스트" });

    expect(res.rows[0]?.proposal_request_file_nm).toBe("기술제안서.hwp");
    expect(res.rows[0]?.proposal_request_url).toBe("https://example.com/rfp");
  });

  it("keeps existing proposal link when new collection has no attachment data", async () => {
    await upsertBids(env.DB, [
      bid({
        bidNtceNo: "rfp",
        bidNtceNm: "old title",
        proposalRequestFileNm: "기술제안서.hwp",
        proposalRequestUrl: "https://example.com/rfp",
      }),
    ]);

    await upsertBids(env.DB, [bid({ bidNtceNo: "rfp", bidNtceNm: "new title" })]);

    const res = await searchBids(env.DB, { q: "new title" });

    expect(res.rows[0]?.proposal_request_file_nm).toBe("기술제안서.hwp");
    expect(res.rows[0]?.proposal_request_url).toBe("https://example.com/rfp");
  });
});

// filter_rules 시드 무결성 → test/seed.test.ts (order-independent, 폴백 마스킹 차단).

describe("filter_rules CRUD", () => {
  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM filter_rules").run();
  });

  it("falls back with no active rules", async () => {
    expect(await getFilterRules(env.DB)).toEqual(DEFAULT_RULES);
  });

  it("groups added rules by type", async () => {
    await addFilterRule(env.DB, "dmnd_include", "대학");
    await addFilterRule(env.DB, "industry_include", "소프트웨어");
    await addFilterRule(env.DB, "industry_include", "컴퓨터");

    const r = await getFilterRules(env.DB);
    expect(r.dmndInclude).toEqual(["대학"]);
    expect(r.industryInclude).toEqual(["소프트웨어", "컴퓨터"]);
    expect(r.dmndExclude).toEqual([]);
  });

  it("puts each rule type in its own group", async () => {
    await addFilterRule(env.DB, "dmnd_include", "a");
    await addFilterRule(env.DB, "dmnd_exclude", "b");
    await addFilterRule(env.DB, "bsns_div_equals", "c");
    await addFilterRule(env.DB, "name_exclude", "d");
    await addFilterRule(env.DB, "industry_include", "e");
    await addFilterRule(env.DB, "industry_exclude", "f");

    expect(await getFilterRules(env.DB)).toEqual({
      dmndInclude: ["a"],
      dmndExclude: ["b"],
      bsnsDivEquals: ["c"],
      nameExclude: ["d"],
      industryInclude: ["e"],
      industryExclude: ["f"],
    });
  });

  it("omits disabled rules", async () => {
    await addFilterRule(env.DB, "dmnd_include", "대학");
    await addFilterRule(env.DB, "dmnd_exclude", "병원");

    const rows = await listFilterRules(env.DB);
    const target = rows.find((x) => x.rule_type === "dmnd_exclude");
    expect(target).toBeDefined();
    if (!target) return;
    await setFilterRuleEnabled(env.DB, target.id, false);

    const r = await getFilterRules(env.DB);
    expect(r.dmndInclude).toEqual(["대학"]);
    expect(r.dmndExclude).toEqual([]);
  });

  it("falls back when all rules disabled", async () => {
    await addFilterRule(env.DB, "dmnd_include", "대학");
    const rows = await listFilterRules(env.DB);
    const first = rows.find((x) => x.rule_type === "dmnd_include");
    expect(first).toBeDefined();
    if (!first) return;
    await setFilterRuleEnabled(env.DB, first.id, false);

    expect(await getFilterRules(env.DB)).toEqual(DEFAULT_RULES);
  });

  it("deletes rules", async () => {
    await addFilterRule(env.DB, "name_exclude", "유지보수");
    const rows = await listFilterRules(env.DB);
    const target = rows.find((x) => x.rule_type === "name_exclude");
    expect(target).toBeDefined();
    if (!target) return;
    await deleteFilterRule(env.DB, target.id);

    expect(await listFilterRules(env.DB)).toHaveLength(0);
  });

  it("rejects invalid rule_type", async () => {
    await expect(addFilterRule(env.DB, "bogus_type", "x")).rejects.toThrow();
  });

  it("rejects blank pattern", async () => {
    await expect(addFilterRule(env.DB, "dmnd_include", "   ")).rejects.toThrow();
  });

  it("keeps duplicate rule unique", async () => {
    await addFilterRule(env.DB, "dmnd_include", "대학");
    await addFilterRule(env.DB, "dmnd_include", "대학");
    const matches = (await listFilterRules(env.DB)).filter(
      (r) => r.rule_type === "dmnd_include" && r.pattern === "대학",
    );
    expect(matches).toHaveLength(1);
  });

  it("reactivates duplicate disabled rule", async () => {
    await addFilterRule(env.DB, "dmnd_include", "대학"); // 활성 규칙 — DEFAULT 폴백 방지
    await addFilterRule(env.DB, "name_exclude", "유지보수");
    const target = (await listFilterRules(env.DB)).find((r) => r.pattern === "유지보수");
    expect(target).toBeDefined();
    if (!target) return;
    await setFilterRuleEnabled(env.DB, target.id, false);
    expect((await getFilterRules(env.DB)).nameExclude).not.toContain("유지보수");

    await addFilterRule(env.DB, "name_exclude", "유지보수");
    expect((await getFilterRules(env.DB)).nameExclude).toContain("유지보수");
  });
});

describe("searchBids latest ord and history tracking", () => {
  it("only returns the latest ord bid and compiles history_ords", async () => {
    await upsertBids(env.DB, [
      bid({ bidNtceNo: "123", bidNtceOrd: "00", bidNtceNm: "AI 플랫폼 v0" }),
      bid({ bidNtceNo: "123", bidNtceOrd: "01", bidNtceNm: "AI 플랫폼 v1" }),
      bid({ bidNtceNo: "123", bidNtceOrd: "02", bidNtceNm: "AI 플랫폼 v2" }),
      bid({ bidNtceNo: "456", bidNtceOrd: "00", bidNtceNm: "포털 시스템 구축" }),
    ]);

    const res = await searchBids(env.DB, {});

    // 두 개의 고유 공고번호만 반환되어야 함
    expect(res.total).toBe(2);
    expect(res.rows).toHaveLength(2);

    const latest123 = res.rows.find((r) => r.bid_ntce_no === "123");
    expect(latest123).toBeDefined();
    if (latest123) {
      expect(latest123.bid_ntce_ord).toBe("02");
      expect(latest123.bid_ntce_nm).toBe("AI 플랫폼 v2");
      expect(latest123.history_ords).toBe("00,01,02");
    }

    const single456 = res.rows.find((r) => r.bid_ntce_no === "456");
    expect(single456).toBeDefined();
    if (single456) {
      expect(single456.bid_ntce_ord).toBe("00");
      expect(single456.history_ords).toBe("00");
    }
  });

  it("ignores matches on older ords if the latest ord does not match", async () => {
    await upsertBids(env.DB, [
      bid({ bidNtceNo: "123", bidNtceOrd: "00", bidNtceNm: "AI 플랫폼 v0" }),
      bid({ bidNtceNo: "123", bidNtceOrd: "01", bidNtceNm: "포털 고도화 v1" }),
    ]);

    const res = await searchBids(env.DB, { q: "플랫폼" });
    expect(res.rows).toHaveLength(0);
    expect(res.total).toBe(0);
  });
});
