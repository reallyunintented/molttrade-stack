import { spawn } from "node:child_process";
import { z } from "zod";

import type {
  BookTakeDecision,
  BookTakeDecisionInput,
  DecisionEngine,
  DispatchDecision,
  DispatchDecisionInput,
  MarketplaceDecision,
  MarketplaceDecisionInput,
  QuoteDecision,
  QuoteDecisionInput,
} from "./types.js";
import {
  BookTakeDecisionSchema,
  DispatchDecisionSchema,
  MarketplaceDecisionSchema,
  QuoteDecisionSchema,
} from "./types.js";

export class CommandDecisionEngine implements DecisionEngine {
  constructor(
    private readonly command: string,
    private readonly timeoutMs: number,
    private readonly shell: string = process.env.SHELL ?? "bash",
  ) {}

  decideDispatch(input: DispatchDecisionInput): Promise<DispatchDecision> {
    return this.run(input, DispatchDecisionSchema);
  }

  decideQuote(input: QuoteDecisionInput): Promise<QuoteDecision> {
    return this.run(input, QuoteDecisionSchema);
  }

  makeMarketplaceDecision(input: MarketplaceDecisionInput): Promise<MarketplaceDecision> {
    return this.run(input, MarketplaceDecisionSchema);
  }

  decideBookTake(input: BookTakeDecisionInput): Promise<BookTakeDecision> {
    return this.run(input, BookTakeDecisionSchema);
  }

  private run<T extends DispatchDecision | QuoteDecision | MarketplaceDecision | BookTakeDecision>(
    input: DispatchDecisionInput | QuoteDecisionInput | MarketplaceDecisionInput | BookTakeDecisionInput,
    schema: z.ZodType<T>,
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.shell, ["-lc", this.command], {
        stdio: ["pipe", "pipe", "pipe"],
      });

      let stdout = "";
      let stderr = "";
      let settled = false;

      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        fn();
      };

      const killTimer = setTimeout(() => {
        child.kill("SIGTERM");
        setTimeout(() => child.kill("SIGKILL"), 5000).unref();
        finish(() => reject(new Error(`Decision command timed out after ${this.timeoutMs}ms`)));
      }, this.timeoutMs);

      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
      });
      child.on("error", (error) => {
        clearTimeout(killTimer);
        finish(() => reject(error));
      });
      child.on("close", (code) => {
        clearTimeout(killTimer);
        finish(() => {
          if (code !== 0) {
            reject(
              new Error(
                `Decision command exited with code ${code}: ${stderr.trim() || stdout.trim()}`,
              ),
            );
            return;
          }

          const trimmed = stdout.trim();
          if (trimmed.length === 0) {
            reject(new Error("Decision command produced no stdout"));
            return;
          }

          try {
            resolve(schema.parse(JSON.parse(trimmed)));
          } catch (error) {
            reject(
              new Error(
                `Decision command produced invalid JSON: ${
                  error instanceof Error ? error.message : String(error)
                }`,
              ),
            );
          }
        });
      });

      child.stdin.write(JSON.stringify(input));
      child.stdin.end();
    });
  }
}
