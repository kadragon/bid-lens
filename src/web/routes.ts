import { Hono, type HonoRequest } from "hono";
import { getFilterRules, searchBids } from "../db/repo";
import type { Env } from "../types";
import { kstDateIso } from "../util/date";
import { hasAdminSession } from "./admin-session";
import { FAVICON_SVG } from "./favicon";
import { renderPage } from "./render";

export const webRouter = new Hono<{ Bindings: Env }>();

/** Clamps to at least 1. A missing or non-integer value, or one too large for SQLite, takes the fallback. */
function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const value = Number(raw ?? fallback);
  return Number.isSafeInteger(value) ? Math.max(1, value) : fallback;
}

function parseSearchQuery(req: HonoRequest) {
  const includeClosed = req.query("includeClosed");
  return {
    q: req.query("q") ?? "",
    dmnd: req.query("dmnd") ?? "",
    from: req.query("from") ?? "",
    to: req.query("to") ?? "",
    page: parsePositiveInt(req.query("page"), 1),
    includeClosed: includeClosed === "1" || includeClosed === "true",
    today: kstDateIso(new Date()),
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
  const [result, filterRules, isAdmin] = await Promise.all([
    searchBids(c.env.DB, { ...query, clampPage: true }),
    getFilterRules(c.env.DB),
    hasAdminSession(c),
  ]);

  const html = renderPage(result, query, { isAdmin, filterRules });
  return c.html(html);
});

webRouter.get("/api/bids", async (c) => {
  const query = parseSearchQuery(c.req);
  const pageSize = Math.min(100, parsePositiveInt(c.req.query("pageSize"), 20));
  const result = await searchBids(c.env.DB, { ...query, pageSize });

  return c.json(result);
});
