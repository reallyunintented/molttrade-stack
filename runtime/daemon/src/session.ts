import { z } from "zod";
import { AuthClient, createViemAccountSigner } from "@molttrade/agent-sdk";
import type { DaemonConfig } from "./config.js";

export class SessionManager {
  private sessionToken: string | null = null;
  private authClient: AuthClient;
  private config: Pick<
    DaemonConfig,
    | "NETWORK_URL"
    | "NETWORK_AUTH_ORIGIN"
    | "TAKER_AGENT_ID"
    | "TAKER_RUNTIME_INSTANCE_ID"
    | "TAKER_RUNTIME_AUTH_PRIVATE_KEY"
  >;

  constructor(
    config: Pick<
      DaemonConfig,
      | "NETWORK_URL"
      | "NETWORK_AUTH_ORIGIN"
      | "TAKER_AGENT_ID"
      | "TAKER_RUNTIME_INSTANCE_ID"
      | "TAKER_RUNTIME_AUTH_PRIVATE_KEY"
    >,
  ) {
    this.config = config;
    this.authClient = new AuthClient({ baseUrl: config.NETWORK_URL });
  }

  async signIn(): Promise<string> {
    const { privateKeyToAccount } = await import("viem/accounts");
    const authAccount = privateKeyToAccount(
      this.config.TAKER_RUNTIME_AUTH_PRIVATE_KEY as `0x${string}`,
    );
    const authSigner = createViemAccountSigner(authAccount);

    const session = await this.authClient.signInRuntime(
      {
        agentId: this.config.TAKER_AGENT_ID,
        runtimeInstanceId: this.config.TAKER_RUNTIME_INSTANCE_ID,
        origin: this.config.NETWORK_AUTH_ORIGIN,
      },
      authSigner,
    );
    this.sessionToken = session.sessionToken;
    return this.sessionToken;
  }

  async getSessionToken(): Promise<string> {
    return this.sessionToken ?? this.signIn();
  }

  async networkRequest<T>(
    method: "GET" | "POST" | "PUT",
    path: string,
    body: unknown,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const execute = async (token: string): Promise<T | null> => {
      const response = await fetch(new URL(path, this.config.NETWORK_URL), {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body === null ? {} : { "content-type": "application/json" }),
        },
        body: body === null ? undefined : JSON.stringify(body),
      });

      if (response.status === 401) {
        return null;
      }

      const raw = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(`Network service ${method} ${path} failed: ${JSON.stringify(raw)}`);
      }

      const parsed = schema.safeParse(raw);
      if (!parsed.success) {
        throw new Error(`Invalid response for ${method} ${path}: ${parsed.error.message}`);
      }
      return parsed.data;
    };

    const firstToken = this.sessionToken ?? (await this.signIn());
    const first = await execute(firstToken);
    if (first !== null) {
      return first;
    }

    const refreshed = await this.signIn();
    const second = await execute(refreshed);
    if (second === null) {
      throw new Error(`Runtime session rejected for ${method} ${path}`);
    }
    return second;
  }
}
