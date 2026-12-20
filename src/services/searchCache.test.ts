import { describe, expect, it, beforeEach } from "vitest";
import { searchCache } from "./searchCache";

describe("searchCache dataset invalidation", () => {
  beforeEach(() => {
    searchCache.invalidateUser();
  });

  it("returns cached results before the user's screenshot dataset changes", () => {
    searchCache.set("user-a", "passport", []);
    expect(searchCache.get("user-a", "passport")).toEqual([]);
  });

  it("does not return stale results after a screenshot mutation invalidates that user", () => {
    searchCache.set("user-a", "passport", []);
    searchCache.invalidateUser("user-a");

    expect(searchCache.get("user-a", "passport")).toBeNull();
  });

  it("keeps another user's cached search isolated", () => {
    searchCache.set("user-a", "passport", []);
    searchCache.set("user-b", "passport", []);

    searchCache.invalidateUser("user-a");

    expect(searchCache.get("user-a", "passport")).toBeNull();
    expect(searchCache.get("user-b", "passport")).toEqual([]);
  });
});
