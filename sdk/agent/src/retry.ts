import { AgentSdkError, isRetryableAgentSdkError } from "./errors.js";

export interface RetryPolicy {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  jitter: boolean;
}

export type SleepFn = (delayMs: number) => Promise<void>;

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 3,
  baseDelayMs: 150,
  maxDelayMs: 1_000,
  jitter: false,
};

export function mergeRetryPolicy(overrides?: Partial<RetryPolicy>): RetryPolicy {
  return {
    ...DEFAULT_RETRY_POLICY,
    ...overrides,
  };
}

export function defaultSleep(delayMs: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, delayMs);
  });
}

export function computeRetryDelay(
  attemptNumber: number,
  policy: RetryPolicy,
): number {
  const uncapped = policy.baseDelayMs * 2 ** Math.max(attemptNumber - 1, 0);
  const capped = Math.min(uncapped, policy.maxDelayMs);

  if (!policy.jitter) {
    return capped;
  }

  return Math.floor(Math.random() * capped);
}

export async function withRetry<T>(
  operation: () => Promise<T>,
  options?: {
    policy?: Partial<RetryPolicy>;
    sleep?: SleepFn;
    shouldRetry?: (error: unknown) => boolean;
  },
): Promise<T> {
  const policy = mergeRetryPolicy(options?.policy);
  const sleep = options?.sleep ?? defaultSleep;
  const shouldRetry = options?.shouldRetry ?? isRetryableAgentSdkError;

  let lastError: unknown = new AgentSdkError("Retry operation did not start");

  for (let attempt = 1; attempt <= policy.maxAttempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      const retryable = attempt < policy.maxAttempts && shouldRetry(error);

      if (!retryable) {
        throw error;
      }

      await sleep(computeRetryDelay(attempt, policy));
    }
  }

  throw lastError;
}
