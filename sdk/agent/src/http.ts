import { z, type ZodType } from "zod";

import {
  AgentSdkApiError,
  AgentSdkHttpError,
  AgentSdkValidationError,
  type ServiceFailureBody,
  isServiceFailureBody,
} from "./errors.js";
import { type RetryPolicy, type SleepFn, withRetry } from "./retry.js";

export type FetchLike = typeof fetch;

const GenericFailureSchema = z.object({
  code: z.string(),
  message: z.string(),
  retryable: z.boolean().optional(),
});

export interface HttpClientOptions {
  baseUrl: string;
  fetch?: FetchLike;
  retryPolicy?: Partial<RetryPolicy>;
  sleep?: SleepFn;
  defaultHeaders?: Record<string, string>;
}

export class JsonHttpClient {
  protected readonly baseUrl: string;
  protected readonly fetchFn: FetchLike;
  protected readonly retryPolicy?: Partial<RetryPolicy>;
  protected readonly sleep?: SleepFn;
  protected readonly defaultHeaders: Record<string, string>;

  constructor(options: HttpClientOptions) {
    this.baseUrl = options.baseUrl;
    this.fetchFn = options.fetch ?? fetch;
    this.retryPolicy = options.retryPolicy;
    this.sleep = options.sleep;
    this.defaultHeaders = options.defaultHeaders ?? {};
  }

  protected async request<TResponse>({
    method,
    path,
    query,
    body,
    schema,
    operation,
  }: {
    method: "GET" | "POST" | "PUT" | "PATCH";
    path: string;
    query?: Record<string, string | number | boolean | undefined>;
    body?: unknown;
    schema: ZodType<TResponse>;
    operation: string;
  }): Promise<TResponse> {
    return withRetry(
      async () => {
        const url = new URL(path, this.baseUrl);
        if (query) {
          for (const [key, value] of Object.entries(query)) {
            if (value !== undefined) {
              url.searchParams.set(key, String(value));
            }
          }
        }

        const response = await this.fetchFn(url, {
          method,
          headers: {
            ...this.defaultHeaders,
            ...(body === undefined ? {} : { "content-type": "application/json" }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });

        const parsedBody = await parseResponseBody(response);

        if (!response.ok) {
          const parsedFailure = GenericFailureSchema.safeParse(parsedBody);
          if (parsedFailure.success || isServiceFailureBody(parsedBody)) {
            const failure: ServiceFailureBody = parsedFailure.success
              ? parsedFailure.data
              : (parsedBody as ServiceFailureBody);
            throw new AgentSdkApiError(
              response.status,
              failure,
              parsedBody,
            );
          }

          throw new AgentSdkHttpError(response.status, parsedBody);
        }

        const parsed = schema.safeParse(parsedBody);
        if (!parsed.success) {
          throw new AgentSdkValidationError(operation, parsed.error, parsedBody);
        }

        return parsed.data;
      },
      {
        policy: this.retryPolicy,
        sleep: this.sleep,
      },
    );
  }
}

async function parseResponseBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text.length === 0) {
    return null;
  }

  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
