import { describe, expect, it } from "vitest";

import { assertTransition, toPublicState, type InternalState } from "../../src/state/transitions.js";

describe("state transitions", () => {
  it("allows the documented transitions", () => {
    const pairs: Array<[InternalState, InternalState]> = [
      ["requested", "quoted"],
      ["requested", "failed"],
      ["quoted", "accepted"],
      ["quoted", "expired"],
      ["accepted", "simulating"],
      ["accepted", "failed"],
      ["simulating", "queued"],
      ["simulating", "failed"],
      ["queued", "submitting"],
      ["queued", "failed"],
      ["submitting", "submitted"],
      ["submitting", "failed"],
      ["submitted", "settled"],
      ["submitted", "failed"],
    ];

    for (const [from, to] of pairs) {
      expect(() => assertTransition(from, to)).not.toThrow();
    }
  });

  it("rejects invalid transitions", () => {
    expect(() => assertTransition("requested", "accepted")).toThrow();
    expect(() => assertTransition("settled", "failed")).toThrow();
    expect(() => assertTransition("expired", "quoted")).toThrow();
  });

  it("maps internal states to public states", () => {
    expect(toPublicState("quoted", false)).toBe("quoted");
    expect(toPublicState("accepted", false)).toBe("accepted");
    expect(toPublicState("simulating", false)).toBe("accepted");
    expect(toPublicState("queued", false)).toBe("accepted");
    expect(toPublicState("submitting", false)).toBe("accepted");
    expect(toPublicState("submitted", true)).toBe("submitted");
    expect(toPublicState("submitted", false)).toBe("accepted");
    expect(toPublicState("settled", true)).toBe("settled");
    expect(toPublicState("failed", false)).toBe("failed");
    expect(toPublicState("expired", false)).toBe("expired");
  });
});
