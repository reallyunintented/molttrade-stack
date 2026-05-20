export type OpenClawPayload = {
  text?: string;
  mediaUrl?: string | null;
  mediaUrls?: string[];
};

export type OpenClawResponse = {
  runId?: string;
  status?: string;
  summary?: string;
  result?: {
    payloads?: OpenClawPayload[];
    meta?: unknown;
  };
};

export function buildOpenClawPrompt(input: unknown): string {
  return [
    "You are a MoltTrade decision wrapper running inside OpenClaw.",
    "Return exactly one JSON object and nothing else.",
    "Do not use markdown, prose, or code fences.",
    'Dispatch requests must return: {"action":"dispatch"|"skip","reason"?:string}.',
    'Quote requests must return: {"action":"accept"|"defer"|"reject","reason"?:string}.',
    'Marketplace requests must return one of: {"action":"issue_offer","offer":{...},"reason"?:string}, {"action":"create_handoff","reason"?:string}, {"action":"sign_handoff","side":"A"|"B","reason"?:string}, {"action":"skip","reason"?:string}.',
    "Only choose an action listed in allowedActions.",
    `Decision input: ${JSON.stringify(input)}`,
  ].join("\n");
}

function extractJsonFromText(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error("OpenClaw returned an empty text payload");
  }

  const candidates = [trimmed];
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced?.[1]) {
    candidates.push(fenced[1].trim());
  }

  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start >= 0 && end > start) {
    candidates.push(trimmed.slice(start, end + 1));
  }

  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // Try the next candidate.
    }
  }

  throw new Error("OpenClaw reply did not contain valid JSON");
}

export function extractDecisionFromOpenClawResponse(response: OpenClawResponse): unknown {
  const textPayloads = (response.result?.payloads ?? [])
    .map((payload) => payload.text?.trim() ?? "")
    .filter((value) => value.length > 0);

  if (textPayloads.length === 0) {
    throw new Error(
      `OpenClaw returned no text payloads (status=${response.status ?? "unknown"} summary=${response.summary ?? "none"})`,
    );
  }

  return extractJsonFromText(textPayloads.join("\n"));
}
