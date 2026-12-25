import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseSearchQuery, type SearchQuery, searchPageUrl } from "../src/web/search-query";

const app = new Hono().get("/", (c) => c.json(parseSearchQuery(c.req)));

async function parse(url: string): Promise<SearchQuery> {
  return (await app.request(url)).json();
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-05-29T03:00:00Z"), toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("search query URL", () => {
  it("reads back every field that a page link writes", async () => {
    // Typed in full and without default values, so a new field that the link drops fails here.
    const query: SearchQuery = {
      q: "R&D 플랫폼 50%",
      dmnd: "테스트 대학교",
      from: "2026-05-01",
      to: "2026-05-31",
      page: 1,
      includeClosed: true,
      today: "2026-05-29",
    };

    expect(await parse(searchPageUrl(query, 3))).toEqual({ ...query, page: 3 });
  });

  it("leaves unset filters out of the link", async () => {
    expect(searchPageUrl(await parse("/"), 2)).toBe("/?page=2");
  });
});
