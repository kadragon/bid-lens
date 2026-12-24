import { applyD1Migrations, createExecutionContext, env } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import type { Env } from "../src/types";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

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
});
