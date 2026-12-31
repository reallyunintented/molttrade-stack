import type { ZodError, ZodIssue } from "zod";

export interface ServiceFailureBody {
  code: string;
  message: string;
  retryable?: boolean;
}

export class AgentSdkError extends Error {
  constructor(message: string, readonly causeValue?: unknown) {
    super(message);
    this.name = new.target.name;
  }
}

export class AgentSdkApiError extends AgentSdkError {
  readonly code: string;
  readonly retryable: boolean;

  constructor(
    readonly status: number,
    readonly failure: ServiceFailureBody,
    readonly body: unknown,
  ) {
    super(
      `${failure.code}: ${failure.message} (status ${status})`,
      body,
    );
    this.code = failure.code;
    this.retryable = failure.retryable ?? status >= 500;
  }
}

export class AgentSdkHttpError extends AgentSdkError {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {
    super(`HTTP request failed with status ${status}`, body);
  }
}

export class AgentSdkValidationError extends AgentSdkError {
  readonly issues: ZodIssue[];

  constructor(
    readonly operation: string,
    readonly error: ZodError,
    readonly body: unknown,
  ) {
    super(`Response validation failed for ${operation}`, body);
    this.issues = error.issues;
  }
}

export class AgentSdkPollingTimeoutError extends AgentSdkError {
  constructor(
    readonly quoteId: string,
    readonly timeoutMs: number,
  ) {
    super(`Polling timed out for quote ${quoteId} after ${timeoutMs}ms`);
  }
}

export class SellBudgetExceededError extends AgentSdkError {
  constructor(
    readonly sellToken: string,
    readonly sellAmount: bigint,
    readonly remaining: bigint,
  ) {
    super(`Sell amount ${sellAmount} of ${sellToken} exceeds the remaining sell budget ${remaining}`);
  }
}

export function isServiceFailureBody(value: unknown): value is ServiceFailureBody {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.code === "string" &&
    typeof candidate.message === "string" &&
    (candidate.retryable === undefined || typeof candidate.retryable === "boolean")
  );
}

export function isRetryableAgentSdkError(value: unknown): boolean {
  if (value instanceof AgentSdkApiError) {
    return value.retryable;
  }

  if (value instanceof AgentSdkHttpError) {
    return value.status >= 500 || value.status === 429;
  }

  if (value instanceof TypeError) {
    return true;
  }

  return false;
}
