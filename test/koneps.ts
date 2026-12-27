import { vi } from "vitest";
import type { BidApiResponseHeader, BidItem } from "../src/collector/types";

/** A notice as KONEPS sends it. It passes the default filter and stays open. */
export function bid(over: Partial<BidItem> & Pick<BidItem, "bidNtceNo">): BidItem {
  return {
    bidNtceOrd: "00",
    bidNtceNm: "테스트 공고",
    bidNtceSttusNm: "공고중",
    bidNtceDate: "2026-05-27",
    bsnsDivNm: "용역",
    ntceInsttNm: "발주기관",
    dmndInsttNm: "테스트대학교",
    cntrctCnclsMthdNm: "일반경쟁",
    bidClseDate: "2099-12-31",
    bidClseTm: "0900",
    opengDate: "2099-12-31",
    opengTm: "1000",
    asignBdgtAmt: "100000000",
    presmptPrce: "90000000",
    bidprcPsblIndstrytyNm: "소프트웨어",
    bidNtceUrl: "https://example.com/1",
    ...over,
  };
}

interface Feed {
  preflightCount?: number;
  header?: BidApiResponseHeader;
  totalCount: number | string | null;
  /** The `items` value of each page. KONEPS answers an empty page with null or a string. */
  pages: unknown[];
}

/** A feed that fits on one page. */
export function onePage(...items: object[]): Feed {
  return { totalCount: items.length, pages: [items] };
}

interface KonepsRequest {
  url: URL;
  apiKey: string | null;
}

const FEED_BY_PATH = {
  "/PubDataOpnStdService/getDataSetOpnStdBidPblancInfo": "bids",
  "/BidPublicInfoService/getBidPblancListInfoServc": "attachments",
} as const;

/**
 * Replaces fetch with a fake KONEPS proxy that serves these feeds, by day (YYYYMMDD). A day or a
 * feed that is left out answers 503. Returns the live list of requests received. The test must call
 * vi.unstubAllGlobals() afterwards.
 */
export function stubKoneps(
  days: Record<string, { bids?: Feed; attachments?: Feed }>,
): KonepsRequest[] {
  const requests: KonepsRequest[] = [];
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    requests.push({ url, apiKey: new Headers(init?.headers).get("x-api-key") });

    const params = url.searchParams;
    const day = (params.get("bidNtceBgnDt") ?? params.get("inqryBgnDt") ?? "").slice(0, 8);
    const name = FEED_BY_PATH[url.pathname as keyof typeof FEED_BY_PATH];
    const feed = days[day]?.[name];
    if (!feed) return new Response("down", { status: 503 });

    const preflight = params.get("numOfRows") === "1";
    const items = preflight ? [] : feed.pages[Number(params.get("pageNo")) - 1];
    if (items instanceof Response) return items;
    const totalCount = preflight ? (feed.preflightCount ?? feed.totalCount) : feed.totalCount;
    return Response.json({
      response: {
        header: feed.header ?? { resultCode: "00", resultMsg: "OK" },
        body: { items, numOfRows: 500, pageNo: 1, totalCount },
      },
    });
  });
  return requests;
}
