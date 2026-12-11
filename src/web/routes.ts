import { Hono, type HonoRequest } from "hono";
import { getCookie } from "hono/cookie";
import { getFilterRules, searchBids } from "../db/repo";
import type { Env } from "../types";
import { passwordFingerprint } from "./admin";
import { FAVICON_SVG } from "./favicon";
import { renderPage } from "./render";

export const webRouter = new Hono<{ Bindings: Env }>();

export function getKstToday(): string {
  const now = new Date();
  // KST는 UTC+9
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  return kst.toISOString().split("T")[0] ?? "";
}

function parseSearchQuery(req: HonoRequest) {
  const includeClosed = req.query("includeClosed");
  return {
    q: req.query("q") ?? "",
    dmnd: req.query("dmnd") ?? "",
    from: req.query("from") ?? "",
    to: req.query("to") ?? "",
    page: Math.max(1, Number(req.query("page") ?? "1")),
    includeClosed: includeClosed === "1" || includeClosed === "true",
    today: getKstToday(),
  };
}

webRouter.get("/favicon.svg", () => {
  return new Response(FAVICON_SVG, {
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": "public, max-age=604800",
    },
  });
});

webRouter.get("/favicon.ico", (c) => c.redirect("/favicon.svg", 308));

webRouter.get("/", async (c) => {
  const query = parseSearchQuery(c.req);
  const [result, filterRules] = await Promise.all([
    searchBids(c.env.DB, { ...query, clampPage: true }),
    getFilterRules(c.env.DB),
  ]);

  // admin_auth 쿠키값이 현재 비밀번호 핑거프린트와 일치하면 isAdmin
  let isAdmin = false;
  if (c.env.ADMIN_PASSWORD) {
    const cookie = getCookie(c, "admin_auth");
    if (cookie) {
      const expected = await passwordFingerprint(c.env.ADMIN_PASSWORD);
      isAdmin = cookie === expected;
    }
  }

  const html = renderPage(result, query, { isAdmin, filterRules });
  return c.html(html);
});

webRouter.get("/api/bids", async (c) => {
  const query = parseSearchQuery(c.req);
  const pageSize = Math.min(100, Math.max(1, Number(c.req.query("pageSize") ?? "20")));
  const result = await searchBids(c.env.DB, { ...query, pageSize });

  return c.json(result);
});
