import { applyD1Migrations, createExecutionContext, env } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { addFilterRule, searchBids } from "../src/db/repo";
import worker from "../src/index";
import type { Env } from "../src/types";
import { bid, onePage, stubKoneps } from "./koneps";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  await env.DB.prepare("DELETE FROM bids").run();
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
  it("saves matching bids but fails the day when a newly reported page is unavailable", async () => {
    vi.useFakeTimers({ now: new Date("2026-05-03T00:00:00.000Z"), toFake: ["Date"] });
    stubKoneps({
      "20260502": {
        bids: {
          preflightCount: 500,
          totalCount: 501,
          pages: [
            [bid({ bidNtceNo: "kept" }), bid({ bidNtceNo: "skip", bsnsDivNm: "물품" })],
            new Response(null, { status: 503 }),
          ],
        },
        attachments: onePage(),
      },
      "20260501": { bids: onePage() },
    });

    const run = worker.scheduled({} as ScheduledEvent, testEnv(), createExecutionContext());
    await expect(run).rejects.toThrow(/실패: 20260502$/);
    const saved = await searchBids(env.DB, { includeClosed: true });
    expect(saved.rows.map((row) => row.bid_ntce_no)).toEqual(["kept"]);
  });

  it("fails on an attachment 503 and fills the same notice revision on retry", async () => {
    vi.useFakeTimers({ now: new Date("2026-05-03T00:00:00.000Z"), toFake: ["Date"] });
    const notice = { bidNtceNo: "retry", bidNtceOrd: "01" };
    const bids = onePage(bid(notice));
    const run = () => worker.scheduled({} as ScheduledEvent, testEnv(), createExecutionContext());
    const stored = env.DB.prepare(
      "SELECT bid_ntce_no, bid_ntce_ord, proposal_request_url FROM bids",
    );
    const key = { bid_ntce_no: "retry", bid_ntce_ord: "01" };
    stubKoneps({
      "20260502": { bids },
      "20260501": { bids: onePage() },
    });

    await expect(run()).rejects.toThrow(/실패: 20260502$/);
    expect((await stored.all()).results).toEqual([{ ...key, proposal_request_url: null }]);

    const url = "https://example.com/retry";
    stubKoneps({
      "20260502": {
        bids,
        attachments: {
          totalCount: 501,
          pages: [
            [
              {
                ...notice,
                bidNtceOrd: "00",
                ntceSpecFileNm1: "제안서.hwp",
                ntceSpecDocUrl1: "https://example.com/old",
              },
            ],
            [{ ...notice, ntceSpecFileNm1: "제안서.hwp", ntceSpecDocUrl1: url }],
          ],
        },
      },
      "20260501": { bids: onePage() },
    });
    await run();
    expect((await stored.all()).results).toEqual([{ ...key, proposal_request_url: url }]);
  });

  it("asks the configured KONEPS proxy for the previous two days", async () => {
    vi.useFakeTimers({ now: new Date("2026-05-03T00:00:00.000Z"), toFake: ["Date"] });
    const requests = stubKoneps({
      "20260502": { bids: onePage() },
      "20260501": { bids: onePage() },
    });
    const workerEnv = testEnv();

    await worker.scheduled({} as ScheduledEvent, workerEnv, createExecutionContext());

    expect(
      requests.map(({ url, apiKey }) => ({
        origin: url.origin,
        from: url.searchParams.get("bidNtceBgnDt"),
        to: url.searchParams.get("bidNtceEndDt"),
        key: apiKey,
      })),
    ).toEqual([
      {
        origin: "https://proxy.example",
        from: "202605020000",
        to: "202605022359",
        key: workerEnv.OPEN_DATA_X_API_KEY,
      },
      {
        origin: "https://proxy.example",
        from: "202605010000",
        to: "202605012359",
        key: workerEnv.OPEN_DATA_X_API_KEY,
      },
    ]);
  });

  it("ends as failed when every day fails", async () => {
    vi.useFakeTimers({ now: new Date("2026-05-03T00:00:00.000Z"), toFake: ["Date"] });
    stubKoneps({});

    await expect(
      worker.scheduled({} as ScheduledEvent, testEnv(), createExecutionContext()),
    ).rejects.toThrow("20260502, 20260501");
  });

  it("reports a failed day after saving only matching bids from the other day", async () => {
    vi.useFakeTimers({ now: new Date("2026-05-03T00:00:00.000Z"), toFake: ["Date"] });
    await addFilterRule(env.DB, "name_exclude", "점검");
    stubKoneps({
      "20260501": {
        bids: onePage(
          bid({ bidNtceNo: "PARTIAL-RUN" }),
          bid({ bidNtceNo: "exclude", bidNtceNm: "소프트웨어 점검" }),
        ),
        attachments: onePage(),
      },
    });

    await expect(
      worker.scheduled({} as ScheduledEvent, testEnv(), createExecutionContext()),
    ).rejects.toThrow(/실패: 20260502$/);

    const saved = await searchBids(env.DB, { includeClosed: true });
    expect(saved.rows.map((row) => row.bid_ntce_no)).toEqual(["PARTIAL-RUN"]);
  });
});
