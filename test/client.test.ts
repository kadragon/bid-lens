import { afterEach, describe, expect, it, vi } from "vitest";
import { extractProposalRequestAttachment, fetchBids } from "../src/collector/client";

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
  it("merges proposal attachment from service notice API", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          response: {
            header: { resultCode: "00", resultMsg: "OK" },
            body: { items: [], numOfRows: 1, pageNo: 1, totalCount: 1 },
          },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          response: {
            header: { resultCode: "00", resultMsg: "OK" },
            body: {
              items: [
                {
                  bidNtceNo: "bid-1",
                  bidNtceOrd: "00",
                  bidNtceNm: "대학 소프트웨어 구축",
                  bidNtceSttusNm: "공고중",
                  bidNtceDate: "2026-05-01",
                  bsnsDivNm: "용역",
                  ntceInsttNm: "발주기관",
                  dmndInsttNm: "테스트대학교",
                  cntrctCnclsMthdNm: "일반경쟁",
                  bidClseDate: "2026-05-02",
                  bidClseTm: "0900",
                  opengDate: "202605031000",
                  opengTm: "1000",
                  asignBdgtAmt: "100000000",
                  presmptPrce: "90000000",
                  bidprcPsblIndstrytyNm: "소프트웨어",
                  bidNtceUrl: "https://example.com/bid-1",
                },
              ],
              numOfRows: 500,
              pageNo: 1,
              totalCount: 1,
            },
          },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          response: {
            header: { resultCode: "00", resultMsg: "OK" },
            body: { items: [], numOfRows: 1, pageNo: 1, totalCount: 1 },
          },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          response: {
            header: { resultCode: "00", resultMsg: "OK" },
            body: {
              items: [
                {
                  bidNtceNo: "bid-1",
                  bidNtceOrd: "00",
                  ntceSpecFileNm3: "기술제안서.hwp",
                  ntceSpecDocUrl3: "https://example.com/rfp",
                },
              ],
              numOfRows: 500,
              pageNo: 1,
              totalCount: 1,
            },
          },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const result = await fetchBids(
      { proxyUrl: "https://proxy.example", apiKey: "test-key" },
      "202605010000",
      "202605012359",
    );

    expect(result[0]?.proposalRequestFileNm).toBe("기술제안서.hwp");
    expect(result[0]?.proposalRequestUrl).toBe("https://example.com/rfp");
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("PubDataOpnStdService");
    expect(String(fetchMock.mock.calls[2]?.[0])).toContain("BidPublicInfoService");
  });
});

describe("fetchBids paging", () => {
  const STANDARD = "/PubDataOpnStdService/getDataSetOpnStdBidPblancInfo";
  const SERVICE = "/BidPublicInfoService/getBidPblancListInfoServc";
  const config = { proxyUrl: "https://proxy.example", apiKey: "test-key" };

  /** Fake KONEPS proxy: answers from `pages` by path and page number, and records each request. */
  function stubKoneps(feeds: Record<string, { totalCount: number; pages: unknown[] }>): string[] {
    const requests: string[] = [];
    vi.stubGlobal("fetch", async (input: string) => {
      const url = new URL(input);
      requests.push(`${url.pathname}${url.search}`);
      const feed = feeds[url.pathname];
      if (!feed) return new Response("down", { status: 503 });
      const preflight = url.searchParams.get("numOfRows") === "1";
      const items = preflight ? [] : feed.pages[Number(url.searchParams.get("pageNo")) - 1];
      return Response.json({
        response: {
          header: { resultCode: "00", resultMsg: "OK" },
          body: { items, numOfRows: 500, pageNo: 1, totalCount: feed.totalCount },
        },
      });
    });
    return requests;
  }

  it("reads every page of both feeds and reports progress after each bid page", async () => {
    const requests = stubKoneps({
      [STANDARD]: {
        totalCount: 1001,
        pages: [
          [{ bidNtceNo: "a", bidNtceOrd: "00" }],
          "", // KONEPS answers an empty page with a string
          [{ bidNtceNo: "b", bidNtceOrd: "01" }],
        ],
      },
      [SERVICE]: {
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
    });
    const progress: unknown[] = [];

    const bids = await fetchBids(config, "202605010000", "202605012359", (event) => {
      progress.push(event);
    });

    expect(bids).toEqual([
      { bidNtceNo: "a", bidNtceOrd: "00" },
      {
        bidNtceNo: "b",
        bidNtceOrd: "01",
        proposalRequestFileNm: "제안요청서.hwp",
        proposalRequestUrl: "https://example.com/b",
      },
    ]);
    expect(progress).toEqual([
      { page: 0, totalPages: 3, fetched: 0, totalCount: 1001 },
      { page: 1, totalPages: 3, fetched: 1, totalCount: 1001 },
      { page: 2, totalPages: 3, fetched: 1, totalCount: 1001 },
      { page: 3, totalPages: 3, fetched: 2, totalCount: 1001 },
    ]);
    const standard = `${STANDARD}?bidNtceBgnDt=202605010000&bidNtceEndDt=202605012359`;
    const service = `${SERVICE}?inqryDiv=1&inqryBgnDt=202605010000&inqryEndDt=202605012359`;
    expect(requests).toEqual([
      `${standard}&numOfRows=1&pageNo=1&type=json`,
      `${standard}&numOfRows=500&pageNo=1&type=json`,
      `${standard}&numOfRows=500&pageNo=2&type=json`,
      `${standard}&numOfRows=500&pageNo=3&type=json`,
      `${service}&numOfRows=1&pageNo=1&type=json`,
      `${service}&numOfRows=500&pageNo=1&type=json`,
      `${service}&numOfRows=500&pageNo=2&type=json`,
    ]);
  });

  it("stops after the preflight when the day has no bids", async () => {
    const requests = stubKoneps({ [STANDARD]: { totalCount: 0, pages: [] } });
    const progress: unknown[] = [];

    const bids = await fetchBids(config, "202605010000", "202605012359", (event) => {
      progress.push(event);
    });

    expect(bids).toEqual([]);
    expect(progress).toEqual([{ page: 0, totalPages: 0, fetched: 0, totalCount: 0 }]);
    expect(requests).toHaveLength(1);
  });

  it("fails on an item list of unknown shape instead of reporting no bids", async () => {
    stubKoneps({ [STANDARD]: { totalCount: 1, pages: [{ item: { bidNtceNo: "a" } }] } });

    await expect(fetchBids(config, "202605010000", "202605012359")).rejects.toThrow(TypeError);
  });

  it("keeps the bids when the attachment feed fails", async () => {
    stubKoneps({
      [STANDARD]: { totalCount: 1, pages: [[{ bidNtceNo: "a", bidNtceOrd: "00" }]] },
    });

    expect(await fetchBids(config, "202605010000", "202605012359")).toEqual([
      { bidNtceNo: "a", bidNtceOrd: "00" },
    ]);
  });
});
