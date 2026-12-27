import { describe, expect, it } from "vitest";
import { DEFAULT_RULES } from "../src/collector/filter";
import type { BidRow, SearchResult } from "../src/db/repo";
import {
  contractMethodClass,
  formatAmount,
  formatDate,
  renderPage,
  renderStatusBadge,
} from "../src/web/render";

function row(over: Partial<BidRow> & Pick<BidRow, "bid_ntce_no">): BidRow {
  return {
    bid_ntce_ord: "00",
    bid_ntce_nm: "테스트 공고",
    bid_ntce_sttus_nm: "공고중",
    bid_ntce_date: "2026-05-01",
    bsns_div_nm: "용역",
    ntce_instt_nm: "발주기관",
    dmnd_instt_nm: "테스트대학교",
    cntrct_cncls_mthd_nm: "일반경쟁",
    bid_clse_date: "2026-12-31",
    bid_clse_tm: "0900",
    openg_date: "202612311000",
    openg_tm: "1000",
    asign_bdgt_amt: 100000000,
    presmpt_prce: 90000000,
    bidprc_psbl_indstryty_nm: "소프트웨어",
    bid_ntce_url: "https://example.com/1",
    proposal_request_file_nm: null,
    proposal_request_url: null,
    collected_at: "2026-05-29T00:00:00Z",
    ...over,
  };
}

const TODAY = "2026-05-29";
const baseQuery = {
  q: "",
  dmnd: "",
  from: "",
  to: "",
  page: 1,
  includeClosed: false,
  today: TODAY,
};
const visitor = { isAdmin: false, filterRules: DEFAULT_RULES };

describe("formatAmount", () => {
  it("formats null", () => {
    expect(formatAmount(null)).toBe("미정");
  });

  it("formats zero", () => {
    expect(formatAmount(0)).toBe("0.0억원");
  });

  it("formats 1.9e8", () => {
    expect(formatAmount(190000000)).toBe("1.9억원");
  });

  it("formats 0.5e8", () => {
    expect(formatAmount(50000000)).toBe("0.5억원");
  });

  it("rounds budgets up at the exact midpoint in won", () => {
    expect(formatAmount(114_999_999)).toBe("1.1억원");
    expect(formatAmount(115_000_000)).toBe("1.2억원");
  });

  it("rounds to one decimal", () => {
    expect(formatAmount(123456789)).toBe("1.2억원");
  });
});

describe("formatDate", () => {
  it("formats null", () => {
    expect(formatDate(null)).toBe("-");
  });

  it("formats YYYYMMDDHHMM", () => {
    expect(formatDate("202501010900")).toBe("2025-01-01 09:00");
  });

  it("formats YYYYMMDD", () => {
    expect(formatDate("20250101")).toBe("2025-01-01");
  });

  it("formats dashed date", () => {
    expect(formatDate("2026-05-29")).toBe("2026-05-29");
  });

  it("formats dashed datetime", () => {
    expect(formatDate("2026-05-29 09:00:00")).toBe("2026-05-29 09:00");
  });

  it("formats non-date input", () => {
    expect(formatDate("--")).toBe("-");
  });

  it("keeps short digits", () => {
    expect(formatDate("2025")).toBe("2025");
  });

  it("keeps partial date", () => {
    expect(formatDate("2025-05")).toBe("2025-05");
  });
});

describe("renderStatusBadge", () => {
  it("renders null as empty", () => {
    expect(renderStatusBadge(null, null, TODAY)).toBe("");
  });

  it("renders empty as empty", () => {
    expect(renderStatusBadge("", null, TODAY)).toBe("");
  });

  it("marks expired notices as closed even without a status", () => {
    for (const status of ["", null]) {
      expect(renderStatusBadge(status, "2026-05-28", TODAY)).toContain(
        '<span class="badge badge-closed">마감</span>',
      );
    }
  });

  it("shows a notice as open through its closing date", () => {
    expect(renderStatusBadge("공고중", TODAY, TODAY)).toContain("badge-open");
  });

  it("preserves the cancellation label after the closing date", () => {
    expect(renderStatusBadge("취소", "2026-05-28", TODAY)).toContain("취소");
  });

  it("renders closed statuses", () => {
    for (const status of ["마감", "취소", "종료", "개찰"]) {
      expect(renderStatusBadge(status, null, TODAY)).toContain("badge-closed");
    }
  });

  it("renders open statuses", () => {
    for (const status of ["공고중", "진행"]) {
      expect(renderStatusBadge(status, null, TODAY)).toContain("badge-open");
    }
  });

  it("keeps stopped notice as default", () => {
    const html = renderStatusBadge("공고중지", null, TODAY);
    expect(html).toContain("badge-default");
    expect(html).not.toContain("badge-open");
  });

  it("escapes status text", () => {
    expect(renderStatusBadge("<마감>", null, TODAY)).toContain("&lt;마감&gt;");
  });
});

describe("contractMethodClass", () => {
  it("maps general competition", () => {
    expect(contractMethodClass("일반경쟁")).toBe("method-general");
  });

  it("maps limited competition", () => {
    expect(contractMethodClass("제한경쟁")).toBe("method-limited");
  });

  it("maps unknown method", () => {
    expect(contractMethodClass("수의계약")).toBe("method-default");
  });

  it("maps null method", () => {
    expect(contractMethodClass(null)).toBe("method-default");
  });
});

describe("renderPage search form", () => {
  it("links SVG favicon", () => {
    const result: SearchResult = { rows: [], total: 0, page: 1, pageSize: 20 };
    const html = renderPage(result, baseQuery, visitor);

    expect(html).toContain('<link rel="icon" type="image/svg+xml" href="/favicon.svg" />');
  });

  it("renders the closed filter checkbox unchecked by default", () => {
    const result: SearchResult = { rows: [], total: 0, page: 1, pageSize: 20 };
    const html = renderPage(result, baseQuery, visitor);

    expect(html).toContain('name="includeClosed" value="1"');
    expect(html).toContain("마감 포함");
    expect(html).not.toContain('name="includeClosed" value="1" checked');
  });

  it("checks the closed filter checkbox when the query sets it", () => {
    const result: SearchResult = { rows: [], total: 0, page: 1, pageSize: 20 };
    const html = renderPage(result, { ...baseQuery, includeClosed: true }, visitor);

    expect(html).toContain('name="includeClosed" value="1" checked');
  });

  it("names the page directions and exposes the current page", () => {
    const html = renderPage(
      { rows: [row({ bid_ntce_no: "a" })], total: 50, page: 2, pageSize: 20 },
      baseQuery,
      visitor,
    );

    expect(html).toContain('<nav class="pagination" aria-label="공고 페이지">');
    expect(html).toContain('aria-label="이전 페이지">‹</a>');
    expect(html).toContain('aria-current="page">2</span>');
    expect(html).toContain('aria-label="다음 페이지">›</a>');
  });

  it("preserves closed filter in pagination only when set", () => {
    const result: SearchResult = {
      rows: [row({ bid_ntce_no: "a" })],
      total: 50,
      page: 1,
      pageSize: 20,
    };

    expect(renderPage(result, { ...baseQuery, includeClosed: true }, visitor)).toContain(
      "includeClosed=1",
    );
    expect(renderPage(result, baseQuery, visitor)).not.toContain("includeClosed=1");
  });

  it("allows horizontal scrolling on the bid table's immediate wrapper", () => {
    const html = renderPage(
      { rows: [row({ bid_ntce_no: "scroll" })], total: 1, page: 1, pageSize: 20 },
      baseQuery,
      visitor,
    );

    expect(html).toMatch(/<div class="table-wrap">\s*<table>/);
    expect(html).toMatch(/\.table-wrap\s*\{[^}]*overflow-x:\s*auto/);
  });

  it("shows the assigned budget even when the estimated price differs", () => {
    const notice = row({
      bid_ntce_no: "budget",
      asign_bdgt_amt: 230_000_000,
      presmpt_prce: 210_000_000,
    });
    const result = { rows: [notice], total: 1, page: 1, pageSize: 20 };

    expect(renderPage(result, baseQuery, visitor)).toContain("2.3억원");
  });

  it("distinguishes proposal links with the same filename by notice", () => {
    const result: SearchResult = {
      rows: [
        row({
          bid_ntce_no: "rfp",
          bid_ntce_nm: '플랫폼 "A&B"',
          proposal_request_file_nm: "기술제안서.hwp",
          proposal_request_url: "https://example.com/rfp",
        }),
        row({
          bid_ntce_no: "rfp2",
          bid_ntce_nm: null,
          proposal_request_file_nm: "기술제안서.hwp",
          proposal_request_url: "https://example.com/rfp2",
        }),
      ],
      total: 2,
      page: 1,
      pageSize: 20,
    };
    const html = renderPage(result, baseQuery, visitor);

    expect(html).toContain("<th>제안</th>");
    expect(html).toContain(
      '<a class="proposal-link" href="https://example.com/rfp" target="_blank" rel="noopener noreferrer" title="기술제안서.hwp" aria-label="제안 첨부파일 보기 — 플랫폼 &quot;A&amp;B&quot; (rfp)">보기</a>',
    );
    expect(html).toContain('aria-label="제안 첨부파일 보기 — rfp2"');
  });
});

describe("renderPage output escaping", () => {
  const page = (over: Partial<BidRow>): string =>
    renderPage(
      { rows: [row({ bid_ntce_no: "esc", ...over })], total: 1, page: 1, pageSize: 20 },
      baseQuery,
      visitor,
    );

  it("returns to the affected notice after an industry exclusion", () => {
    const notice = row({ bid_ntce_no: "A&B", bidprc_psbl_indstryty_nm: "컴퓨터" });
    const html = renderPage({ rows: [notice], total: 1, page: 1, pageSize: 20 }, baseQuery, {
      ...visitor,
      isAdmin: true,
    });

    expect(html).toContain('action="/admin/rules#bid-A%26B"');
    expect(html).toContain('id="bid-A&amp;B" tabindex="-1"');
  });

  it("names each admin exclusion button after its industry", () => {
    const notice = row({
      bid_ntce_no: "industries",
      bidprc_psbl_indstryty_nm: '소프트웨어 "A&B",컴퓨터',
    });
    const html = renderPage({ rows: [notice], total: 1, page: 1, pageSize: 20 }, baseQuery, {
      ...visitor,
      isAdmin: true,
    });

    const buttons = html.match(/<button [^>]*class="ind-x-btn"[^>]*>/g);
    expect(buttons).toEqual([
      expect.stringContaining('aria-label="소프트웨어 &quot;A&amp;B&quot; 업종 제외 규칙 추가"'),
      expect.stringContaining('aria-label="컴퓨터 업종 제외 규칙 추가"'),
    ]);
  });

  it("escapes the notice date", () => {
    expect(page({ bid_ntce_date: "<2026>" })).toContain('<td class="ntce-date">&lt;2026&gt;</td>');
  });

  it("escapes the revision number in the history badge title", () => {
    expect(page({ bid_ntce_ord: "02", history_ords: '0"1,02' })).toContain(
      'title="이전 공고 0&quot;1차 보기"',
    );
  });
});

describe("renderPage history badge and expired status", () => {
  it("renders history badges for older ords", () => {
    const result: SearchResult = {
      rows: [
        row({
          bid_ntce_no: "123",
          bid_ntce_ord: "02",
          bid_ntce_nm: "AI 플랫폼 구축",
          history_ords: "00,01,02",
        }),
      ],
      total: 1,
      page: 1,
      pageSize: 20,
    };

    const html = renderPage(result, baseQuery, visitor);
    expect(html).toContain("00차");
    expect(html).toContain("01차");
  });

  it("links each history badge to the revision it names", () => {
    const result: SearchResult = {
      rows: [
        row({
          bid_ntce_no: "R26BK00000001",
          bid_ntce_ord: "001",
          bid_ntce_url:
            "https://www.g2b.go.kr/link/PNPE027_01/single/?bidPbancNo=R26BK00000001&bidPbancOrd=001",
          history_ords: "000,001",
        }),
      ],
      total: 1,
      page: 1,
      pageSize: 20,
    };

    const badge = renderPage(result, baseQuery, visitor).match(/<a [^>]*>000차<\/a>/)?.[0];
    expect(badge).toContain("bidPbancOrd=000");
  });

  it("forces closed badge when bid_clse_date is in the past", () => {
    const result: SearchResult = {
      rows: [
        row({
          bid_ntce_no: "exp",
          bid_ntce_sttus_nm: "공고중",
          bid_clse_date: "2026-05-28",
        }),
      ],
      total: 1,
      page: 1,
      pageSize: 20,
    };

    const html = renderPage(result, baseQuery, visitor);

    expect(html).toContain("badge-closed");
    expect(html).toContain("마감");
    expect(html).not.toContain('class="badge badge-open"');
  });

  it("forces closed badge when bid_clse_date is in the past for non-공고중 status", () => {
    const result: SearchResult = {
      rows: [
        row({
          bid_ntce_no: "exp-progress",
          bid_ntce_sttus_nm: "진행",
          bid_clse_date: "2026-05-28",
        }),
      ],
      total: 1,
      page: 1,
      pageSize: 20,
    };

    const html = renderPage(result, baseQuery, visitor);

    expect(html).toContain("badge-closed");
    expect(html).toContain("마감");
    expect(html).not.toContain('class="badge badge-open"');
  });
});
