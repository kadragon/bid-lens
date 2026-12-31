import { afterEach, describe, expect, it, vi } from "vitest";
import {
  extractProposalRequestAttachment,
  fetchBids,
  PartialBidError,
} from "../src/collector/client";
import { bid, onePage, stubKoneps } from "./koneps";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("extractProposalRequestAttachment", () => {
  it("returns first proposal file link", () => {
    const result = extractProposalRequestAttachment({
      bidNtceNo: "bid-1",
      bidNtceOrd: "00",
      ntceSpecFileNm1: "공고문.pdf",
      ntceSpecDocUrl1: "https://example.com/notice",
      ntceSpecFileNm2: "기술제안서.hwp",
      ntceSpecDocUrl2: "https://example.com/rfp",
    });

    expect(result).toEqual({
      fileName: "기술제안서.hwp",
      url: "https://example.com/rfp",
    });
  });

  it("ignores proposal files without links", () => {
    const result = extractProposalRequestAttachment({
      bidNtceNo: "bid-1",
      bidNtceOrd: "00",
      ntceSpecFileNm1: "제안서.hwp",
      ntceSpecDocUrl1: "",
    });

    expect(result).toBeNull();
  });
});

describe("fetchBids attachment merge", () => {
  it("matches proposal attachments to each revision, including the last file slot", async () => {
    const requests = stubKoneps({
      "20260501": {
        bids: onePage(bid({ bidNtceNo: "bid-1" }), bid({ bidNtceNo: "bid-1", bidNtceOrd: "01" })),
        attachments: onePage(
          {
            bidNtceNo: "bid-1",
            bidNtceOrd: "00",
            ntceSpecFileNm3: "기술제안서.hwp",
            ntceSpecDocUrl3: "https://example.com/rfp",
          },
          {
            bidNtceNo: "bid-1",
            bidNtceOrd: "01",
            ntceSpecFileNm10: "수정제안서.hwp",
            ntceSpecDocUrl10: "https://example.com/revised",
          },
        ),
      },
    });

    const result = await fetchBids(
      { proxyUrl: "https://proxy.example", apiKey: "test-key" },
      "202605010000",
      "202605012359",
    );

    expect(result[0]?.proposalRequestFileNm).toBe("기술제안서.hwp");
    expect(result[0]?.proposalRequestUrl).toBe("https://example.com/rfp");
    expect(result[1]?.proposalRequestFileNm).toBe("수정제안서.hwp");
    expect(result[1]?.proposalRequestUrl).toBe("https://example.com/revised");
    expect(requests[0]?.url.href).toContain("PubDataOpnStdService");
    expect(requests[2]?.url.href).toContain("BidPublicInfoService");
  });
});

describe("fetchBids paging", () => {
  const STANDARD = "/PubDataOpnStdService/getDataSetOpnStdBidPblancInfo";
  const SERVICE = "/BidPublicInfoService/getBidPblancListInfoServc";
  const config = { proxyUrl: "https://proxy.example", apiKey: "test-key" };

  it.each([{ empty: null }, { empty: "" }, { empty: [] }])(
    "rejects an empty bid page ($empty) with a positive count",
    async ({ empty }) => {
      stubKoneps({
        "20260501": { bids: { totalCount: 1, pages: [empty] }, attachments: onePage() },
      });

      await expect(fetchBids(config, "202605010000", "202605012359")).rejects.toThrow(
        "empty page 1",
      );
    },
  );

  it("reports an empty attachment page while keeping the bids", async () => {
    const notice = bid({ bidNtceNo: "kept" });
    stubKoneps({
      "20260501": { bids: onePage(notice), attachments: { totalCount: "1", pages: [null] } },
    });

    await expect(fetchBids(config, "202605010000", "202605012359")).rejects.toMatchObject({
      message: expect.stringContaining("empty page 1"),
      items: [notice],
    });
  });

  it("keeps a proposal already read when the newly reported attachment page fails", async () => {
    const notice = bid({ bidNtceNo: "early" });
    const proposal = {
      bidNtceNo: notice.bidNtceNo,
      bidNtceOrd: notice.bidNtceOrd,
      ntceSpecFileNm1: "제안요청서.pdf",
      ntceSpecDocUrl1: "https://example.com/early",
    };
    const requests = stubKoneps({
      "20260501": {
        bids: onePage(notice),
        attachments: {
          preflightCount: 500,
          totalCount: 501,
          pages: [[proposal], new Response(null, { status: 503 })],
        },
      },
    });

    await expect(fetchBids(config, "202605010000", "202605012359")).rejects.toMatchObject({
      message: expect.stringContaining("HTTP 503"),
      items: [
        {
          ...notice,
          proposalRequestUrl: proposal.ntceSpecDocUrl1,
          proposalRequestFileNm: proposal.ntceSpecFileNm1,
        },
      ],
    });

    expect(
      requests.some(
        ({ url }) => url.pathname === SERVICE && url.searchParams.get("pageNo") === "2",
      ),
    ).toBe(true);
  });

  it("reads every page and reports partial results and progress across empty pages", async () => {
    const requests = stubKoneps({
      "20260501": {
        bids: {
          totalCount: 1001,
          pages: [
            [{ bidNtceNo: "a", bidNtceOrd: "00" }],
            "", // KONEPS answers an empty page with a string
            [{ bidNtceNo: "b", bidNtceOrd: "01" }],
          ],
        },
        attachments: {
          totalCount: 501,
          pages: [
            null,
            [
              {
                bidNtceNo: "b",
                bidNtceOrd: "01",
                ntceSpecFileNm1: "제안요청서.hwp",
                ntceSpecDocUrl1: "https://example.com/b",
              },
            ],
          ],
        },
      },
    });
    const progress: unknown[] = [];

    const run = fetchBids(config, "202605010000", "202605012359", (event) => {
      progress.push(event);
    });

    await expect(run).rejects.toBeInstanceOf(PartialBidError);
    await expect(run).rejects.toMatchObject({
      message: expect.stringContaining("empty page 2"),
      items: [
        { bidNtceNo: "a", bidNtceOrd: "00" },
        {
          bidNtceNo: "b",
          bidNtceOrd: "01",
          proposalRequestFileNm: "제안요청서.hwp",
          proposalRequestUrl: "https://example.com/b",
        },
      ],
    });
    expect(progress).toEqual([
      { page: 0, totalPages: 3, fetched: 0, totalCount: 1001 },
      { page: 1, totalPages: 3, fetched: 1, totalCount: 1001 },
      { page: 2, totalPages: 3, fetched: 1, totalCount: 1001 },
      { page: 3, totalPages: 3, fetched: 2, totalCount: 1001 },
    ]);
    const standard = `${STANDARD}?bidNtceBgnDt=202605010000&bidNtceEndDt=202605012359`;
    const service = `${SERVICE}?inqryDiv=1&inqryBgnDt=202605010000&inqryEndDt=202605012359`;
    expect(requests.map(({ url }) => `${url.pathname}${url.search}`)).toEqual([
      `${standard}&numOfRows=1&pageNo=1&type=json`,
      `${standard}&numOfRows=500&pageNo=1&type=json`,
      `${standard}&numOfRows=500&pageNo=2&type=json`,
      `${standard}&numOfRows=500&pageNo=3&type=json`,
      `${service}&numOfRows=1&pageNo=1&type=json`,
      `${service}&numOfRows=500&pageNo=1&type=json`,
      `${service}&numOfRows=500&pageNo=2&type=json`,
    ]);
  });

  it("accepts an empty trailing page when the reduced count is already satisfied", async () => {
    const first = Array.from({ length: 500 }, (_, i) => bid({ bidNtceNo: String(i) }));
    stubKoneps({
      "20260501": {
        bids: { preflightCount: 501, totalCount: 500, pages: [first, null] },
        attachments: onePage(),
      },
    });

    await expect(fetchBids(config, "202605010000", "202605012359")).resolves.toEqual(first);
  });

  it("reports a gap if bids resume after a page reports a zero count", async () => {
    const last = bid({ bidNtceNo: "last" });
    const feed = { preflightCount: 501, totalCount: 0, pages: [null, [last]] };
    stubKoneps({ "20260501": { bids: feed, attachments: onePage() } });

    const run = fetchBids(config, "202605010000", "202605012359", ({ page }) => {
      if (page === 1) feed.totalCount = 501;
    });

    await expect(run).rejects.toMatchObject({
      message: expect.stringContaining("empty page 1"),
      items: [last],
    });
  });

  it("skips attachments when the bid count falls to zero after preflight", async () => {
    const requests = stubKoneps({
      "20260501": { bids: { preflightCount: 1, totalCount: 0, pages: [null] } },
    });

    await expect(fetchBids(config, "202605010000", "202605012359")).resolves.toEqual([]);
    expect(requests).toHaveLength(2);
  });

  it("reads a new last page when the bid count grows after preflight", async () => {
    const first = Array.from({ length: 500 }, (_, i) => bid({ bidNtceNo: String(i) }));
    const last = bid({ bidNtceNo: "late" });
    const feed = { totalCount: first.length, pages: [first, [last]] };
    stubKoneps({ "20260501": { bids: feed, attachments: onePage() } });
    const progress: unknown[] = [];

    const result = await fetchBids(config, "202605010000", "202605012359", (event) => {
      progress.push(event);
      if (event.page === 0) feed.totalCount++;
    });

    expect(result).toHaveLength(501);
    expect(result.at(-1)).toEqual(last);
    expect(progress.at(-1)).toEqual({ page: 2, totalPages: 2, fetched: 501, totalCount: 501 });
  });

  it("follows a new last page when a later count grows from 999 to 1001 as text", async () => {
    const last = bid({ bidNtceNo: "late" });
    const feed = {
      totalCount: "999",
      pages: [[bid({ bidNtceNo: "a" })], [bid({ bidNtceNo: "b" })], [last]],
    };
    stubKoneps({ "20260501": { bids: feed, attachments: onePage() } });

    const result = await fetchBids(config, "202605010000", "202605012359", ({ page }) => {
      if (page === 1) feed.totalCount = "1001";
    });

    expect(result.at(-1)).toEqual(last);
  });

  it("keeps the known page range when a later response omits its count", async () => {
    const first = bid({ bidNtceNo: "first" });
    const last = bid({ bidNtceNo: "last" });
    const feed = { totalCount: 501 as number | null, pages: [[first], [last]] };
    stubKoneps({ "20260501": { bids: feed, attachments: onePage() } });

    const result = await fetchBids(config, "202605010000", "202605012359", ({ page }) => {
      if (page === 0) feed.totalCount = null;
    });

    expect(result).toEqual([first, last]);
  });

  it.each([null, "", "unknown", -1, 1.5])(
    "rejects an invalid bid count %j instead of reporting an empty day",
    async (totalCount) => {
      stubKoneps({
        "20260501": { bids: { totalCount, pages: [[bid({ bidNtceNo: "lost" })]] } },
      });

      await expect(fetchBids(config, "202605010000", "202605012359")).rejects.toThrow("totalCount");
    },
  );

  it("stops after the preflight when the day has no bids", async () => {
    const requests = stubKoneps({ "20260501": { bids: onePage() } });
    const progress: unknown[] = [];

    const bids = await fetchBids(config, "202605010000", "202605012359", (event) => {
      progress.push(event);
    });

    expect(bids).toEqual([]);
    expect(progress).toEqual([{ page: 0, totalPages: 0, fetched: 0, totalCount: 0 }]);
    expect(requests).toHaveLength(1);
  });

  it("retries a response body timeout once, then propagates the second timeout", async () => {
    const timeout = new DOMException("Body timed out", "TimeoutError");
    const fetch = vi.fn(async () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.error(timeout);
        },
      });
      return new Response(body);
    });
    vi.stubGlobal("fetch", fetch);

    await expect(fetchBids(config, "202605010000", "202605012359")).rejects.toThrow(
      "Body timed out",
    );
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("rejects a KONEPS error even when HTTP succeeds with an empty feed", async () => {
    stubKoneps({
      "20260501": {
        bids: { ...onePage(), header: { resultCode: "03", resultMsg: "Feed unavailable" } },
      },
    });

    await expect(fetchBids(config, "202605010000", "202605012359")).rejects.toThrow(
      "Feed unavailable",
    );
  });

  it("fails on an item list of unknown shape instead of reporting no bids", async () => {
    stubKoneps({
      "20260501": { bids: { totalCount: 1, pages: [{ item: { bidNtceNo: "a" } }] } },
    });

    await expect(fetchBids(config, "202605010000", "202605012359")).rejects.toThrow(TypeError);
  });

  it("keeps the bids when the attachment feed fails", async () => {
    stubKoneps({ "20260501": { bids: onePage({ bidNtceNo: "a", bidNtceOrd: "00" }) } });

    const run = fetchBids(config, "202605010000", "202605012359");
    await expect(run).rejects.toBeInstanceOf(PartialBidError);
    await expect(run).rejects.toMatchObject({
      message: expect.stringContaining("HTTP 503"),
      items: [{ bidNtceNo: "a", bidNtceOrd: "00" }],
    });
  });
});
