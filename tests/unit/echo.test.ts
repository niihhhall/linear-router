import { describe, expect, it } from "vitest";
import { echoReason, isRouterActor, matchesLastWrite } from "../../src/domain/echo.js";

describe("isRouterActor (R13)", () => {
  it("is true only for the same non-empty id", () => {
    expect(isRouterActor("app-1", "app-1")).toBe(true);
    expect(isRouterActor("user-1", "app-1")).toBe(false);
    expect(isRouterActor(null, "app-1")).toBe(false);
    expect(isRouterActor(undefined, undefined)).toBe(false);
    expect(isRouterActor("", "")).toBe(false);
    expect(isRouterActor("app-1", null)).toBe(false);
  });
});

describe("matchesLastWrite (R13)", () => {
  const last = { lastHash: "h1", lastWrittenSide: "client" as const };

  it("is true only for the same hash on the same side", () => {
    expect(matchesLastWrite(last, "client", "h1")).toBe(true);
    expect(matchesLastWrite(last, "hub", "h1")).toBe(false);
    expect(matchesLastWrite(last, "client", "h2")).toBe(false);
    expect(matchesLastWrite(null, "client", "h1")).toBe(false);
    expect(matchesLastWrite(undefined, "client", "h1")).toBe(false);
    expect(matchesLastWrite({ lastHash: null, lastWrittenSide: "client" }, "client", "h1")).toBe(
      false,
    );
  });
});

describe("echoReason", () => {
  const last = { lastHash: "h1", lastWrittenSide: "hub" as const };

  it("checks the actor before the hash", () => {
    expect(
      echoReason({ actorId: "app-1", routerUserId: "app-1", side: "hub", last, hash: "h1" }),
    ).toBe("router_actor");
  });

  it("finds a hash echo from a person's actor id", () => {
    expect(
      echoReason({ actorId: "user-1", routerUserId: "app-1", side: "hub", last, hash: "h1" }),
    ).toBe("same_hash");
  });

  it("is null for a real change", () => {
    expect(
      echoReason({ actorId: "user-1", routerUserId: "app-1", side: "hub", last, hash: "h2" }),
    ).toBeNull();
    expect(echoReason({ actorId: "user-1", routerUserId: "app-1", side: "hub" })).toBeNull();
  });
});
