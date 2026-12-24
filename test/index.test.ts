import { applyD1Migrations, createExecutionContext, env } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { BidItem } from "../src/collector/types";
import { searchBids } from "../src/db/repo";
import worker from "../src/index";
import type { Env } from "../src/types";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function testEnv(): Env {
  return {
    DB: env.DB,
    OPEN_DATA_API_PROXY_URL: "https://proxy.example",
    OPEN_DATA_X_API_KEY: crypto.randomUUID(),
    ADMIN_PASSWORD: "",
  };
}

describe("scheduled collection", () => {
  it("asks the configured KONEPS proxy for the previous two days", async () => {
    vi.useFakeTimers({ now: new Date("2026-05-03T00:00:00.000Z"), toFake: ["Date"] });
    const apiKey = crypto.randomUUID();
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({
        response: {
          header: { resultCode: "00", resultMsg: "OK" },
          body: { items: [], numOfRows: 1, pageNo: 1, totalCount: 0 },
        },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const testEnv: Env = {
      DB: env.DB,
      OPEN_DATA_API_PROXY_URL: "https://proxy.example",
      OPEN_DATA_X_API_KEY: apiKey,
      ADMIN_PASSWORD: "",
    };

    await worker.scheduled({} as ScheduledEvent, testEnv, createExecutionContext());

    const requests = fetchMock.mock.calls.map(([url, init]) => ({
      origin: new URL(url).origin,
      from: new URL(url).searchParams.get("bidNtceBgnDt"),
      key: new Headers(init.headers).get("x-api-key"),
    }));
    expect(requests).toEqual([
      { origin: "https://proxy.example", from: "202605020000", key: apiKey },
      { origin: "https://proxy.example", from: "202605010000", key: apiKey },
    ]);
  });

  it("ends as failed when every day fails", async () => {
    vi.useFakeTimers({ now: new Date("2026-05-03T00:00:00.000Z"), toFake: ["Date"] });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("unavailable", { status: 503 })),
    );

    await expect(
      worker.scheduled({} as ScheduledEvent, testEnv(), createExecutionContext()),
    ).rejects.toThrow("20260502, 20260501");
  });

  it("ends as failed when one day fails, after saving the other day", async () => {
    vi.useFakeTimers({ now: new Date("2026-05-03T00:00:00.000Z"), toFake: ["Date"] });
    const notice: BidItem = {
      bidNtceNo: "PARTIAL-RUN",
      bidNtceOrd: "000",
      bidNtceNm: "학사관리시스템 구축",
      bidNtceSttusNm: "공고중",
      bidNtceDate: "2026-05-01",
      bsnsDivNm: "용역",
      ntceInsttNm: "조달청",
      dmndInsttNm: "테스트대학교",
      cntrctCnclsMthdNm: "일반경쟁",
      bidClseDate: "2026-05-31",
      bidClseTm: "0900",
      opengDate: "2026-06-01",
      opengTm: "1000",
      asignBdgtAmt: "100000000",
      presmptPrce: "90000000",
      bidprcPsblIndstrytyNm: "소프트웨어개발공급업",
      bidNtceUrl: "https://example.com/notice",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = new URL(input);
        if (url.searchParams.get("bidNtceBgnDt") === "202605020000") {
          return new Response("unavailable", { status: 503 });
        }
        const isNoticeFeed = url.pathname.endsWith("/getDataSetOpnStdBidPblancInfo");
        const items = isNoticeFeed ? [notice] : [];
        return Response.json({
          response: {
            header: { resultCode: "00", resultMsg: "OK" },
            body: { items, numOfRows: 1, pageNo: 1, totalCount: items.length },
          },
        });
      }),
    );

    await expect(
      worker.scheduled({} as ScheduledEvent, testEnv(), createExecutionContext()),
    ).rejects.toThrow(/실패: 20260502$/);

    const saved = await searchBids(env.DB, { includeClosed: true });
    expect(saved.rows.map((row) => row.bid_ntce_no)).toEqual(["PARTIAL-RUN"]);
  });
});
