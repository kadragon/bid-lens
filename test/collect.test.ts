import { afterEach, describe, expect, it, vi } from "vitest";
import { collectDateRange, getQueryDates } from "../src/collector/collect";

afterEach(() => {
  vi.useRealTimers();
});

describe("getQueryDates", () => {
  it("lists the previous days, latest first, across a year boundary", () => {
    vi.useFakeTimers({ now: new Date("2027-01-02T00:00:00.000Z"), toFake: ["Date"] });

    expect(getQueryDates(3)).toEqual(["20270101", "20261231", "20261230"]);
  });
});

describe("collectDateRange", () => {
  it("lists every day of an inclusive range across a year boundary", () => {
    expect(collectDateRange("2026-12-30", "2027-01-02")).toEqual([
      "20261230",
      "20261231",
      "20270101",
      "20270102",
    ]);
  });

  it("reads an empty end date as a single day", () => {
    expect(collectDateRange("2026-05-01", "")).toEqual(["20260501"]);
  });

  it("allows seven days and rejects eight", () => {
    expect(collectDateRange("2026-05-01", "2026-05-07")).toHaveLength(7);
    expect(collectDateRange("2026-05-01", "2026-05-08")).toBeNull();
  });

  it("rejects a date that does not exist", () => {
    expect(collectDateRange("2026-02-30", "2026-03-01")).toBeNull();
    expect(collectDateRange("2026-02-28", "2026-02-29")).toBeNull();
  });
});
