import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { BidItem } from "../src/collector/types";
import { upsertBids } from "../src/db/repo";
import type { Env } from "../src/types";
import { adminRouter } from "../src/web/admin";
import { webRouter } from "../src/web/routes";

function bid(over: Partial<BidItem> & Pick<BidItem, "bidNtceNo">): BidItem {
  return {
    bidNtceOrd: "00",
    bidNtceNm: "테스트 공고",
    bidNtceSttusNm: "공고중",
    bidNtceDate: "2026-05-27",
    bsnsDivNm: "용역",
    ntceInsttNm: "발주기관",
    dmndInsttNm: "테스트대학교",
    cntrctCnclsMthdNm: "일반경쟁",
    bidClseDate: "2099-12-31", // 미래 마감 → retention 필터 통과, from/to 동작만 격리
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

const testEnv: Env = {
  DB: env.DB,
  OPEN_DATA_API_PROXY_URL: "",
  OPEN_DATA_X_API_KEY: "",
  ADMIN_PASSWORD: "", // routes 테스트는 admin auth 미사용 — 빈 값 (secret 스캐너 오탐 방지)
};

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM bids").run();
});

describe("GET /favicon.svg", () => {
  it("serves cacheable SVG favicon", async () => {
    const res = await webRouter.request("/favicon.svg", {}, testEnv);
    const svg = new TextDecoder().decode(await res.arrayBuffer());

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/svg+xml; charset=utf-8");
    expect(res.headers.get("Cache-Control")).toBe("public, max-age=604800");
    expect(svg).toContain("<svg");
    expect(svg).toContain('viewBox="0 0 32 32"');
  });

  it("redirects default favicon.ico request to SVG favicon", async () => {
    const res = await webRouter.request("/favicon.ico", {}, testEnv);

    expect(res.status).toBe(308);
    expect(res.headers.get("Location")).toBe("/favicon.svg");
  });
});

describe("GET / bid notice date from/to filter", () => {
  it("shows notices on or after from date", async () => {
    await upsertBids(env.DB, [
      bid({ bidNtceNo: "in", bidNtceNm: "범위내공고ABC", bidNtceDate: "2026-05-27" }),
      bid({ bidNtceNo: "out", bidNtceNm: "범위밖공고XYZ", bidNtceDate: "2026-05-20" }),
    ]);

    const res = await webRouter.request("/?from=2026-05-25", {}, testEnv);
    const html = await res.text();

    expect(html).toContain("범위내공고ABC");
    expect(html).not.toContain("범위밖공고XYZ");
  });

  it("shows notices on or before to date", async () => {
    await upsertBids(env.DB, [
      bid({ bidNtceNo: "in", bidNtceNm: "범위내공고ABC", bidNtceDate: "2026-05-20" }),
      bid({ bidNtceNo: "out", bidNtceNm: "범위밖공고XYZ", bidNtceDate: "2026-05-27" }),
    ]);

    const res = await webRouter.request("/?to=2026-05-25", {}, testEnv);
    const html = await res.text();

    expect(html).toContain("범위내공고ABC");
    expect(html).not.toContain("범위밖공고XYZ");
  });
});

describe("search pagination", () => {
  it("recovers a saved HTML page using the original filters", async () => {
    await upsertBids(env.DB, [
      bid({ bidNtceNo: "open", bidNtceNm: "플랫폼 신규 구축" }),
      bid({ bidNtceNo: "closed", bidNtceNm: "플랫폼 종료 사업", bidClseDate: "2000-01-01" }),
      bid({ bidNtceNo: "other", bidNtceNm: "플랫폼 운영 사업", dmndInsttNm: "다른대학교" }),
    ]);
    const filters = new URLSearchParams({ q: "플랫폼", dmnd: "테스트대학교", page: "2" });

    const res = await webRouter.request(`/?${filters}`, {}, testEnv);
    const html = await res.text();

    expect(res.status).toBe(200);
    expect(html).toContain("플랫폼 신규 구축");
    expect(html).not.toContain("플랫폼 종료 사업");
    expect(html).not.toContain("플랫폼 운영 사업");
    expect(html).toContain("총 1건 · 1/1 페이지");
    expect(html).toContain('value="플랫폼"');
    expect(html).toContain('value="테스트대학교"');
  });

  it("keeps every filter on the next page link", async () => {
    const matching = Array.from({ length: 21 }, (_, i) =>
      bid({ bidNtceNo: `match-${i}`, bidNtceNm: "R&D 플랫폼 구축", bidClseDate: "2000-01-01" }),
    );
    await upsertBids(env.DB, [
      ...matching,
      bid({ bidNtceNo: "other-title" }),
      bid({ bidNtceNo: "other-institution", bidNtceNm: "R&D 플랫폼", dmndInsttNm: "다른대학교" }),
      bid({ bidNtceNo: "too-early", bidNtceNm: "R&D 플랫폼", bidNtceDate: "2026-05-25" }),
      bid({ bidNtceNo: "too-late", bidNtceNm: "R&D 플랫폼", bidNtceDate: "2026-05-29" }),
    ]);
    const filters = {
      q: "R&D 플랫폼",
      dmnd: "테스트대학교",
      from: "2026-05-26",
      to: "2026-05-28",
      includeClosed: "1",
    };

    const first = await webRouter.request(`/?${new URLSearchParams(filters)}`, {}, testEnv);
    const next = (await first.text()).match(/<a href="([^"]+)">›<\/a>/)?.[1] ?? "";
    expect(Object.fromEntries(new URL(next, "https://bid-lens.example").searchParams)).toEqual({
      ...filters,
      page: "2",
    });

    const second = await webRouter.request(next, {}, testEnv);
    expect(await second.text()).toContain("총 21건 · 2/2 페이지");
  });

  it("returns an empty page for an out-of-range JSON API request", async () => {
    await upsertBids(env.DB, [bid({ bidNtceNo: "open" })]);

    const res = await webRouter.request("/api/bids?page=2", {}, testEnv);

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ rows: [], total: 1, page: 2 });
  });

  // 1e300 is an integer to JS but too large for SQLite's OFFSET.
  it.each(["abc", "1.01", "1e300"])("falls back to page 1 when page=%s", async (page) => {
    await upsertBids(env.DB, [bid({ bidNtceNo: "open", bidNtceNm: "정상공고XYZ" })]);

    const html = await webRouter.request(`/?page=${page}`, {}, testEnv);
    expect(html.status).toBe(200);
    expect(await html.text()).toContain("정상공고XYZ");

    const json = await webRouter.request(`/api/bids?page=${page}`, {}, testEnv);
    expect(json.status).toBe(200);
    expect(await json.json()).toMatchObject({ rows: [{ bid_ntce_no: "open" }], page: 1 });
  });

  it.each(["abc", "1.5"])("falls back to 20 rows when pageSize=%s", async (pageSize) => {
    const res = await webRouter.request(`/api/bids?pageSize=${pageSize}`, {}, testEnv);

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ page: 1, pageSize: 20 });
  });

  it("answers an empty page for the largest page and pageSize", async () => {
    const page = Number.MAX_SAFE_INTEGER;
    const res = await webRouter.request(`/api/bids?page=${page}&pageSize=100`, {}, testEnv);

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ rows: [], page });
  });

  it("still clamps out-of-range integers", async () => {
    const res = await webRouter.request("/api/bids?page=-3&pageSize=500", {}, testEnv);

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ page: 1, pageSize: 100 });
  });
});

describe("search with very many words", () => {
  const words = (word: string, count: number) => Array(count).fill(word).join(" ");
  const dates = { from: "2026-01-01", to: "2026-12-31" };

  it.each([
    ["q", { q: words("공고", 100) }],
    ["dmnd", { dmnd: words("대학", 100) }],
    ["q and dmnd", { q: words("공고", 50), dmnd: words("대학", 50) }],
    [
      "q and dmnd with every other filter",
      { q: words("공고", 100), dmnd: words("대학", 100), ...dates },
    ],
  ])("answers 200 for a long %s", async (_label, filters) => {
    await upsertBids(env.DB, [
      bid({ bidNtceNo: "match" }),
      bid({ bidNtceNo: "other-title", bidNtceNm: "플랫폼 구축", dmndInsttNm: "연구원" }),
    ]);
    const query = new URLSearchParams(filters);

    const html = await webRouter.request(`/?${query}`, {}, testEnv);
    expect(html.status).toBe(200);

    const json = await webRouter.request(`/api/bids?${query}`, {}, testEnv);
    expect(json.status).toBe(200);
    expect(await json.json()).toMatchObject({ rows: [{ bid_ntce_no: "match" }], total: 1 });
  });

  it("still filters by institution when q alone is over the limit", async () => {
    await upsertBids(env.DB, [
      bid({ bidNtceNo: "match" }),
      bid({ bidNtceNo: "other", dmndInsttNm: "다른대학교" }),
    ]);
    const query = new URLSearchParams({ q: words("공고", 100), dmnd: "테스트대학교" });

    const res = await webRouter.request(`/api/bids?${query}`, {}, testEnv);

    expect(await res.json()).toMatchObject({ rows: [{ bid_ntce_no: "match" }], total: 1 });
  });
});

// D1 rejects a LIKE pattern over 50 bytes, which is 17 Korean characters between two `%`.
describe("search with a very long word", () => {
  const korean = "차세대통합정보시스템구축및운영유지관리용역";
  const mixed = `${korean}_100%\\ERP`;

  it.each([
    ["q", korean, korean, korean.replace("용역", "사업")],
    ["dmnd", korean, korean, korean.replace("용역", "사업")],
    // The near miss would match if `_` were a wildcard.
    ["q with symbols and other ASCII case", mixed, mixed.toLowerCase(), mixed.replace("_", "X")],
    ["dmnd with symbols and other ASCII case", mixed, mixed.toLowerCase(), mixed.replace("_", "X")],
  ])("finds the notice containing a long %s", async (label, stored, word, nearMiss) => {
    const field = label.startsWith("q") ? "q" : "dmnd";
    const text = (value: string) => (field === "q" ? { bidNtceNm: value } : { dmndInsttNm: value });
    await upsertBids(env.DB, [
      bid({ bidNtceNo: "match", ...text(`2026 ${stored} 공고`) }),
      bid({ bidNtceNo: "near-miss", ...text(nearMiss) }),
    ]);
    const query = new URLSearchParams({ [field]: word });

    const html = await webRouter.request(`/?${query}`, {}, testEnv);
    expect(html.status).toBe(200);

    const json = await webRouter.request(`/api/bids?${query}`, {}, testEnv);
    expect(json.status).toBe(200);
    expect(await json.json()).toMatchObject({ rows: [{ bid_ntce_no: "match" }], total: 1 });
  });

  it("ignores ASCII case for a short word", async () => {
    await upsertBids(env.DB, [bid({ bidNtceNo: "match", bidNtceNm: "대학 ERP 구축" })]);

    const res = await webRouter.request("/api/bids?q=erp", {}, testEnv);

    expect(await res.json()).toMatchObject({ rows: [{ bid_ntce_no: "match" }], total: 1 });
  });
});

// Route-level guard: the includeClosed wiring is what commit 704eada silently deleted.
// repo.test.ts covers the SQL and render.test.ts the markup — only these assert that the
// query param actually reaches searchBids, so a repeat deletion cannot pass a green suite.
describe("includeClosed query param wiring", () => {
  async function seedCancelled() {
    await upsertBids(env.DB, [
      bid({
        bidNtceNo: "cancelled",
        bidNtceNm: "취소공고ABC",
        bidNtceSttusNm: "취소",
        bidClseDate: "2099-12-31",
      }),
      bid({
        bidNtceNo: "open",
        bidNtceNm: "정상공고XYZ",
        bidNtceSttusNm: "공고중",
        bidClseDate: "2099-12-31",
      }),
    ]);
  }

  it("omits closed notices from /api/bids by default", async () => {
    await seedCancelled();

    const res = await webRouter.request("/api/bids", {}, testEnv);
    const body = (await res.json()) as { rows: { bid_ntce_no: string }[]; total: number };

    expect(body.rows.map((r) => r.bid_ntce_no)).toEqual(["open"]);
    expect(body.total).toBe(1);
  });

  it.each(["1", "true"])("includes closed notices when includeClosed=%s", async (value) => {
    await seedCancelled();

    const res = await webRouter.request(`/api/bids?includeClosed=${value}`, {}, testEnv);
    const body = (await res.json()) as { rows: { bid_ntce_no: string }[]; total: number };

    expect(body.rows.map((r) => r.bid_ntce_no).sort()).toEqual(["cancelled", "open"]);
    expect(body.total).toBe(2);
  });

  it("passes includeClosed through GET / to the rendered page", async () => {
    await seedCancelled();

    const def = await (await webRouter.request("/", {}, testEnv)).text();
    const inc = await (await webRouter.request("/?includeClosed=1", {}, testEnv)).text();

    expect(def).not.toContain("취소공고ABC");
    expect(def).toContain("정상공고XYZ");
    expect(inc).toContain("취소공고ABC");
    expect(inc).toContain('name="includeClosed" value="1" checked');
  });

  it("applies pageSize to JSON search only", async () => {
    await seedCancelled();

    const query = "?includeClosed=1&pageSize=1";
    const res = await webRouter.request(`/api/bids${query}`, {}, testEnv);
    const body = (await res.json()) as { rows: unknown[]; total: number; pageSize: number };
    expect(body.total).toBe(2);
    expect(body.pageSize).toBe(1);
    expect(body.rows).toHaveLength(1);

    const html = await (await webRouter.request(`/${query}`, {}, testEnv)).text();
    expect(html).toContain("취소공고ABC");
    expect(html).toContain("정상공고XYZ");
  });
});

describe("admin controls on GET /", () => {
  const password = crypto.randomUUID(); // no literal — secret scanners flag one
  const adminEnv: Env = { ...testEnv, ADMIN_PASSWORD: password };
  const ADMIN_CONTROL = 'action="/admin/rules"';

  async function loginCookie(): Promise<string> {
    const res = await adminRouter.request(
      "/",
      { headers: { Authorization: `Basic ${btoa(`admin:${password}`)}` } },
      adminEnv,
    );
    return res.headers.get("Set-Cookie")?.split(";")[0] ?? "";
  }

  async function listPage(cookie: string | null, routeEnv: Env): Promise<string> {
    const headers: Record<string, string> = cookie === null ? {} : { Cookie: cookie };
    return (await webRouter.request("/", { headers }, routeEnv)).text();
  }

  beforeEach(async () => {
    await upsertBids(env.DB, [bid({ bidNtceNo: "open" })]);
  });

  it("shows them for the session cookie issued by /admin", async () => {
    expect(await listPage(await loginCookie(), adminEnv)).toContain(ADMIN_CONTROL);
  });

  it("hides them without a cookie or with a wrong one", async () => {
    expect(await listPage(null, adminEnv)).not.toContain(ADMIN_CONTROL);
    expect(await listPage("admin_auth=forged", adminEnv)).not.toContain(ADMIN_CONTROL);
  });

  it("hides them when the password is changed or unset", async () => {
    const cookie = await loginCookie();
    const changed = { ...adminEnv, ADMIN_PASSWORD: crypto.randomUUID() };
    expect(await listPage(cookie, changed)).not.toContain(ADMIN_CONTROL);
    expect(await listPage(cookie, testEnv)).not.toContain(ADMIN_CONTROL);
  });
});
