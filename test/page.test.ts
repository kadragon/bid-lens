import { describe, expect, it } from "vitest";
import { DEFAULT_RULES } from "../src/collector/filter";
import { renderPage } from "../src/web/render";
import { renderAdminPage } from "../src/web/render-admin";

const list = renderPage(
  { rows: [], total: 0, page: 1, pageSize: 20 },
  { q: "", dmnd: "", from: "", to: "", page: 1, includeClosed: false, today: "2026-05-29" },
  { isAdmin: false, filterRules: DEFAULT_RULES },
);

// The shared shell declares some tokens and each page adds its own. CSS ignores a missing one silently.
describe("page color tokens", () => {
  it.each([
    ["bid list", list],
    ["admin", renderAdminPage([])],
  ])("the %s page declares every token it uses", (_name, html) => {
    const used = new Set([...html.matchAll(/var\((--[\w-]+)\)/g)].map((match) => match[1]));
    const declared = new Set([...html.matchAll(/(--[\w-]+):/g)].map((match) => match[1]));

    expect(used.size).toBeGreaterThan(0);
    expect([...used].filter((token) => !declared.has(token))).toEqual([]);
  });
});
