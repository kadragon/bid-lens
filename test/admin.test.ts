import { applyD1Migrations, env } from "cloudflare:test";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { countRecentFailures, getFilterRules } from "../src/db/repo";
import type { Env } from "../src/types";
import { adminRouter } from "../src/web/admin";
import { renderAdminPage } from "../src/web/render-admin";
import { bid, onePage, stubKoneps } from "./koneps";

const PW = "test-pw";
const AUTH = `Basic ${btoa(`admin:${PW}`)}`;

const testEnv: Env = {
  DB: env.DB,
  OPEN_DATA_API_PROXY_URL: "https://proxy.example",
  OPEN_DATA_X_API_KEY: "",
  ADMIN_PASSWORD: PW,
};

function form(data: Record<string, string>): RequestInit {
  return {
    method: "POST",
    headers: { Authorization: AUTH, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(data).toString(),
  };
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM filter_rules").run();
});

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM bids").run();
});

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM login_attempts").run();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("admin auth", () => {
  it("accepts the original single-byte encoding from older clients", async () => {
    const password = "café:été";
    const res = await adminRouter.request(
      "/",
      { headers: { Authorization: `Basic ${btoa(`admin:${password}`)}` } },
      { ...testEnv, ADMIN_PASSWORD: password },
    );
    expect(res.status).toBe(200);
  });

  it("includes SVG favicon link in head", () => {
    const html = renderAdminPage([]);

    expect(html).toContain('<link rel="icon" type="image/svg+xml" href="/favicon.svg" />');
  });

  // An unbalanced brace makes the browser drop the rule after it without any error.
  it("keeps the braces in the style block balanced", () => {
    const css = renderAdminPage([]).match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? "";
    let depth = 0;
    for (const char of css) {
      if (char === "{") depth += 1;
      if (char === "}") depth -= 1;
      expect(depth).toBeGreaterThanOrEqual(0);
    }

    expect(css).toContain(".group h2 {");
    expect(depth).toBe(0);
  });

  // A value written into the form stays there and becomes part of the next collection.
  it("leaves the collection form fields as the admin entered them", () => {
    const html = renderAdminPage([]);

    expect(html).toContain("new FormData(form)");
    expect(html).not.toMatch(/\.value\s*=(?!=)/);
  });

  it("identifies the section and pattern in rule control names", () => {
    const html = renderAdminPage([
      { id: 1, rule_type: "dmnd_include", pattern: 'A"B', enabled: 1, created_at: "" },
      { id: 2, rule_type: "dmnd_exclude", pattern: 'A"B', enabled: 0, created_at: "" },
    ]);

    expect(html).toContain('aria-label="수요기관 포함 A&quot;B 비활성화"');
    expect(html).toContain('aria-label="수요기관 제외 A&quot;B 활성화"');
    expect(html).toContain('aria-label="수요기관 제외 A&quot;B 삭제"');
    expect(html).toContain('aria-label="수요기관 포함 패턴 추가"');
    expect(html).toContain('aria-label="수요기관 제외 규칙 추가"');
  });

  it("returns rule posts to controls that survive the redirect", () => {
    const html = renderAdminPage([
      { id: 42, rule_type: "industry_exclude", pattern: "sample", enabled: 1, created_at: "" },
    ]);

    expect(html).toContain('action="/admin/rules/42/toggle#toggle-42"');
    expect(html).toContain('<button id="toggle-42"');
    expect(html).toContain('action="/admin/rules/42/delete#add-industry_exclude"');
    expect(html).toContain('action="/admin/rules#add-industry_exclude"');
    expect(html).toContain('<input id="add-industry_exclude" name="pattern"');
  });

  it("shows one section per rule type, in a fixed order", () => {
    const types = [...renderAdminPage([]).matchAll(/name="rule_type" value="([^"]+)"/g)];

    expect(types.map((match) => match[1])).toEqual([
      "dmnd_include",
      "dmnd_exclude",
      "bsns_div_equals",
      "name_exclude",
      "industry_include",
      "industry_exclude",
    ]);
  });

  it("returns 401 for GET /admin without auth header", async () => {
    const res = await adminRouter.request("/", {}, testEnv);
    expect(res.status).toBe(401);
  });

  it("renders page for GET /admin with valid creds", async () => {
    const res = await adminRouter.request("/", { headers: { Authorization: AUTH } }, testEnv);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("수집 필터 규칙");
    expect(html).toContain('action="/admin/collect"');
    expect(html).toContain('name="startDate"');
    expect(html).toContain('name="endDate"');
    expect(html).toContain('id="collect-progress"');
  });

  it("accepts a UTF-8 password from a browser", async () => {
    const password = "테스트:비밀번호";
    const bytes = new TextEncoder().encode(`admin:${password}`);
    const authorization = `Basic ${btoa(String.fromCharCode(...bytes))}`;
    const res = await adminRouter.request(
      "/",
      { headers: { Authorization: authorization } },
      { ...testEnv, ADMIN_PASSWORD: password },
    );
    expect(res.status).toBe(200);
  });

  it("returns 401 for POST /rules with invalid creds", async () => {
    const res = await adminRouter.request(
      "/rules",
      {
        method: "POST",
        headers: {
          Authorization: `Basic ${btoa("admin:wrong")}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ rule_type: "dmnd_include", pattern: "x" }).toString(),
      },
      testEnv,
    );
    expect(res.status).toBe(401);
  });

  it("returns 503 when ADMIN_PASSWORD is unset", async () => {
    const res = await adminRouter.request("/", {}, { ...testEnv, ADMIN_PASSWORD: "" });
    expect(res.status).toBe(503);
  });
});

describe("admin daily collection", () => {
  it("counts saved bids and reports a failed day when the added page is unavailable", async () => {
    stubKoneps({
      "20260501": {
        bids: {
          preflightCount: 500,
          totalCount: 501,
          pages: [[bid({ bidNtceNo: "partial" })], new Response(null, { status: 503 })],
        },
        attachments: onePage(),
      },
    });

    const res = await adminRouter.request("/collect", form({ startDate: "2026-05-01" }), testEnv);
    const events = (await res.text())
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(events).toContainEqual(expect.objectContaining({ type: "day-error", date: "20260501" }));
    expect(events.at(-1)).toEqual({
      type: "complete",
      fetched: 1,
      filtered: 1,
      upserted: 1,
      errors: 1,
    });
  });

  it.each([
    [{ type: "fatal", error: "Stopped" }, "Stopped"],
    [null, "수집이 완료되기 전에 연결이 끊겼습니다."],
    [{ type: "complete", fetched: 3, filtered: 2, upserted: 1, errors: 0 }, "완료 · 전체 3"],
  ] as const)("shows the final collection state for %j", async (last, expected) => {
    const events = [{ type: "start", totalDays: 1 }, last].filter(Boolean);
    const response = new Response(events.map((event) => `${JSON.stringify(event)}\n`).join(""));
    const status = { textContent: "" };
    class Button {
      disabled = false;
      ariaDisabled: string | null = null;
    }
    const button = new Button();
    const form = {
      reportValidity: () => true,
      querySelector: () => button,
      addEventListener: vi.fn(),
    };
    const document = {
      querySelector: () => form,
      getElementById: (id: string) => (id === "collect-status" ? status : { style: {} }),
    };

    // Exercise the script served to the browser with a local form and NDJSON response.
    const html = renderAdminPage([]);
    expect(html).toContain('<span id="collect-status" role="status" aria-atomic="true"></span>');
    const script = html.split("<script>")[1]?.split("</script>")[0] ?? "";
    const run = new Function("document", "fetch", "HTMLButtonElement", script);
    const fetch = vi.fn(async () => response);
    run(document, fetch, Button);
    const submit = form.addEventListener.mock.calls[0]?.[1];
    const pending = submit({ preventDefault() {} });
    expect(button.disabled).toBe(false);
    expect(button.ariaDisabled).toBe("true");
    await submit({ preventDefault() {} });
    expect(fetch).toHaveBeenCalledTimes(1);
    await pending;
    expect(button.ariaDisabled).toBe("false");
    expect(status.textContent).toContain(expected);
  });

  it("POST /collect-day returns 404 for a signed-in admin", async () => {
    stubKoneps({ "20260501": { bids: onePage(), attachments: onePage() } });

    const res = await adminRouter.request("/collect-day", form({ date: "2026-05-01" }), testEnv);

    expect(res.status).toBe(404);
  });

  it("POST /collect streams progress for an inclusive date range", async () => {
    await env.DB.prepare(
      "INSERT INTO bids (bid_ntce_no, bid_ntce_ord, bid_ntce_nm, bid_ntce_date, collected_at) VALUES (?, ?, ?, ?, ?)",
    )
      .bind("manual-1", "00", "old title", "2026-05-01", "2026-05-01T00:00:00.000Z")
      .run();

    stubKoneps({
      "20260501": {
        bids: onePage(
          bid({ bidNtceNo: "manual-1", bidNtceNm: "new title", bidNtceDate: "2026-05-01" }),
        ),
        attachments: onePage(),
      },
      "20260502": { bids: onePage() },
    });

    const res = await adminRouter.request(
      "/collect",
      form({ startDate: "2026-05-01", endDate: "2026-05-02" }),
      testEnv,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("application/x-ndjson");
    const body = new TextDecoder().decode(await res.arrayBuffer());
    const events = body
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { type: string; date?: string; upserted?: number });

    expect(events).toContainEqual({ type: "start", totalDays: 2 });
    expect(events).toContainEqual({ type: "day-start", date: "20260501", dayIndex: 1 });
    expect(events).toContainEqual({
      type: "day-complete",
      date: "20260501",
      fetched: 1,
      filtered: 1,
      upserted: 1,
    });
    expect(events).toContainEqual({ type: "day-start", date: "20260502", dayIndex: 2 });
    expect(events).toContainEqual({
      type: "day-complete",
      date: "20260502",
      fetched: 0,
      filtered: 0,
      upserted: 0,
    });
    expect(events.at(-1)).toEqual({
      type: "complete",
      fetched: 1,
      filtered: 1,
      upserted: 1,
      errors: 0,
    });

    const row = await env.DB.prepare("SELECT bid_ntce_nm FROM bids WHERE bid_ntce_no = ?")
      .bind("manual-1")
      .first<{ bid_ntce_nm: string }>();
    expect(row?.bid_ntce_nm).toBe("new title");
  });

  it.each([
    ["/collect", { startDate: "2026-05-01" }],
    ["/collect", { startDate: "2026-05-01", endDate: "" }],
  ])("POST %s calls the configured KONEPS proxy with its key", async (path, data) => {
    const apiKey = crypto.randomUUID();
    const requests = stubKoneps({ "20260501": { bids: onePage() } });

    const res = await adminRouter.request(path, form(data), {
      ...testEnv,
      OPEN_DATA_API_PROXY_URL: "https://proxy.example",
      OPEN_DATA_X_API_KEY: apiKey,
    });
    await res.arrayBuffer();

    expect(requests).toHaveLength(1);
    expect(requests[0]?.url.href).toMatch(/^https:\/\/proxy\.example\/PubDataOpnStdService\//);
    expect(requests[0]?.apiKey).toBe(apiKey);
  });

  it("counts a failed day even when the error has no message", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error()));
    const res = await adminRouter.request("/collect", form({ startDate: "2026-05-01" }), testEnv);
    const events = (await res.text()).trim().split("\n");
    expect(JSON.parse(events.at(-1) ?? "")).toMatchObject({ type: "complete", errors: 1 });
  });

  it("POST /collect rejects reversed ranges", async () => {
    const res = await adminRouter.request(
      "/collect",
      form({ startDate: "2026-05-02", endDate: "2026-05-01" }),
      testEnv,
    );

    expect(res.status).toBe(400);
  });

  it("POST /collect rejects ranges over seven days", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const res = await adminRouter.request(
      "/collect",
      form({ startDate: "2026-05-01", endDate: "2026-05-08" }),
      testEnv,
    );

    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("admin rule mutations", () => {
  it("POST /rules redirects and updates getFilterRules", async () => {
    const res = await adminRouter.request(
      "/rules",
      form({ rule_type: "name_exclude", pattern: "테스트제외" }),
      testEnv,
    );
    expect(res.status).toBe(302);

    const rules = await getFilterRules(env.DB);
    expect(rules.nameExclude).toContain("테스트제외");
  });

  it("returns 400 for POST /rules with invalid rule_type", async () => {
    const res = await adminRouter.request(
      "/rules",
      form({ rule_type: "bogus", pattern: "x" }),
      testEnv,
    );
    expect(res.status).toBe(400);
  });

  it("returns 400 for non-positive rule id", async () => {
    const res = await adminRouter.request("/rules/0/delete", form({}), testEnv);
    expect(res.status).toBe(400);
  });

  it("redirects for missing id delete as idempotent no-op", async () => {
    const res = await adminRouter.request("/rules/999999/delete", form({}), testEnv);
    expect(res.status).toBe(302);
  });

  it("POST /rules/:id/delete redirects and removes rule", async () => {
    await adminRouter.request(
      "/rules",
      form({ rule_type: "dmnd_exclude", pattern: "삭제대상" }),
      testEnv,
    );
    await adminRouter.request(
      "/rules",
      form({ rule_type: "dmnd_exclude", pattern: "유지대상" }),
      testEnv,
    );
    const before = await getFilterRules(env.DB);
    expect(before.dmndExclude).toContain("삭제대상");

    const row = await env.DB.prepare(
      "SELECT id FROM filter_rules WHERE pattern = '삭제대상'",
    ).first<{
      id: number;
    }>();
    expect(row).not.toBeNull();
    if (!row) return;

    const res = await adminRouter.request(`/rules/${row.id}/delete`, form({}), testEnv);
    expect(res.status).toBe(302);

    const after = await getFilterRules(env.DB);
    expect(after.dmndExclude).not.toContain("삭제대상");
    expect(after.dmndExclude).toContain("유지대상");
  });

  it("POST /rules/:id/toggle supports off then on", async () => {
    await adminRouter.request(
      "/rules",
      form({ rule_type: "dmnd_include", pattern: "대학" }),
      testEnv,
    );
    await adminRouter.request(
      "/rules",
      form({ rule_type: "dmnd_exclude", pattern: "병원" }),
      testEnv,
    );
    const row = await env.DB.prepare("SELECT id FROM filter_rules WHERE pattern = '병원'").first<{
      id: number;
    }>();
    expect(row).not.toBeNull();
    if (!row) return;

    // off
    const off = await adminRouter.request(
      `/rules/${row.id}/toggle`,
      form({ enabled: "0" }),
      testEnv,
    );
    expect(off.status).toBe(302);
    const afterOff = await getFilterRules(env.DB);
    expect(afterOff.dmndInclude).toContain("대학");
    expect(afterOff.dmndExclude).not.toContain("병원");

    // on (재활성 경로 — enabled=1 / setFilterRuleEnabled true 브랜치 커버)
    const on = await adminRouter.request(
      `/rules/${row.id}/toggle`,
      form({ enabled: "1" }),
      testEnv,
    );
    expect(on.status).toBe(302);
    const afterOn = await getFilterRules(env.DB);
    expect(afterOn.dmndExclude).toContain("병원");
  });

  it("sets admin_auth cookie on successful login", async () => {
    const res = await adminRouter.request("/", { headers: { Authorization: AUTH } }, testEnv);
    expect(res.status).toBe(200);
    const setCookie = res.headers.get("Set-Cookie");
    expect(setCookie).toMatch(/admin_auth=/);
  });

  it("blocks access after MAX_FAILURES wrong-credential attempts from same IP", async () => {
    const failAuth = `Basic ${btoa("admin:wrong")}`;
    for (let i = 0; i < 10; i++) {
      await adminRouter.request(
        "/",
        { headers: { Authorization: failAuth, "CF-Connecting-IP": "1.2.3.4" } },
        testEnv,
      );
    }
    const res = await adminRouter.request(
      "/",
      { headers: { Authorization: AUTH, "CF-Connecting-IP": "1.2.3.4" } },
      testEnv,
    );
    expect(res.status).toBe(429);
  });

  it.each([
    ["a wrong password", `Basic ${btoa("admin:wrong")}`],
    ["a wrong username", `Basic ${btoa(`root:${testEnv.ADMIN_PASSWORD}`)}`],
    ["credentials without a colon", `Basic ${btoa("admin")}`],
    ["malformed base64", "Basic %%%"],
    ["another scheme", "Bearer token"],
  ])("challenges and counts %s once", async (_name, authorization) => {
    const request = (auth: string) =>
      adminRouter.request(
        "/",
        { headers: { Authorization: auth, "CF-Connecting-IP": "5.5.5.5" } },
        testEnv,
      );

    for (let i = 0; i < 9; i++) await request(`Basic ${btoa("admin:wrong")}`);
    const res = await request(authorization);
    expect(res.status).toBe(401);
    expect(await res.text()).toBe("Unauthorized");
    expect(res.headers.get("WWW-Authenticate")).toBe('Basic realm="bid-lens admin"');
    expect(res.headers.get("Set-Cookie")).toBeNull();

    expect(await countRecentFailures(env.DB, "5.5.5.5", 0)).toBe(10);
    expect((await request(AUTH)).status).toBe(429);
  });

  it("clears earlier failures on a successful login", async () => {
    const request = (auth: string) =>
      adminRouter.request(
        "/",
        { headers: { Authorization: auth, "CF-Connecting-IP": "6.6.6.6" } },
        testEnv,
      );

    for (let i = 0; i < 9; i++) await request(`Basic ${btoa("admin:wrong")}`);
    expect((await request(AUTH)).status).toBe(200);
    await request(`Basic ${btoa("admin:wrong")}`);
    expect((await request(AUTH)).status).toBe(200);
  });

  it("does not count missing auth header as a failure", async () => {
    for (let i = 0; i < 10; i++) {
      await adminRouter.request("/", { headers: { "CF-Connecting-IP": "2.3.4.5" } }, testEnv);
    }
    const res = await adminRouter.request(
      "/",
      { headers: { "CF-Connecting-IP": "2.3.4.5" } },
      testEnv,
    );
    expect(res.status).toBe(401);
  });

  it("different IPs have independent failure counters", async () => {
    const failAuth = `Basic ${btoa("admin:wrong")}`;
    for (let i = 0; i < 10; i++) {
      await adminRouter.request(
        "/",
        { headers: { Authorization: failAuth, "CF-Connecting-IP": "3.3.3.3" } },
        testEnv,
      );
    }
    const res = await adminRouter.request(
      "/",
      { headers: { Authorization: AUTH, "CF-Connecting-IP": "4.4.4.4" } },
      testEnv,
    );
    expect(res.status).toBe(200);
  });

  it("blocks cross-origin POST and allows same-origin POST", async () => {
    const csrf = await adminRouter.request(
      "/rules",
      {
        method: "POST",
        headers: {
          Authorization: AUTH,
          "Content-Type": "application/x-www-form-urlencoded",
          Origin: "https://evil.example",
        },
        body: new URLSearchParams({ rule_type: "name_exclude", pattern: "공격" }).toString(),
      },
      testEnv,
    );
    expect(csrf.status).toBe(403);
    expect((await getFilterRules(env.DB)).nameExclude).not.toContain("공격");

    const same = await adminRouter.request(
      "/rules",
      {
        method: "POST",
        headers: {
          Authorization: AUTH,
          "Content-Type": "application/x-www-form-urlencoded",
          Origin: "http://localhost",
        },
        body: new URLSearchParams({ rule_type: "name_exclude", pattern: "정상" }).toString(),
      },
      testEnv,
    );
    expect(same.status).toBe(302);
    expect((await getFilterRules(env.DB)).nameExclude).toContain("정상");
  });
});
