import { describe, expect, it } from "vitest";

import {
  buildOpenClawPrompt,
  extractDecisionFromOpenClawResponse,
} from "../src/decision/openclaw.js";

describe("OpenClaw decision helpers", () => {
  it("builds a prompt that asks for strict JSON output", () => {
    const prompt = buildOpenClawPrompt({
      kind: "quote",
      allowedActions: ["accept", "defer", "reject"],
    });

    expect(prompt).toContain("Return exactly one JSON object and nothing else.");
    expect(prompt).toContain('"allowedActions":["accept","defer","reject"]');
  });

  it("extracts a daemon decision from an OpenClaw payload", () => {
    const decision = extractDecisionFromOpenClawResponse({
      runId: "run-1",
      status: "completed",
      result: {
        payloads: [
          {
            text: '{"action":"defer","reason":"need approval"}',
          },
        ],
      },
    });

    expect(decision).toEqual({
      action: "defer",
      reason: "need approval",
    });
  });

  it("accepts fenced JSON payload text", () => {
    const decision = extractDecisionFromOpenClawResponse({
      runId: "run-2",
      status: "completed",
      result: {
        payloads: [
          {
            text: '```json\n{"action":"dispatch","reason":"looks good"}\n```',
          },
        ],
      },
    });

    expect(decision).toEqual({
      action: "dispatch",
      reason: "looks good",
    });
  });
});
