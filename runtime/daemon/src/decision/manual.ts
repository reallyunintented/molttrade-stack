import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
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

export class ManualDecisionEngine implements DecisionEngine {
  constructor(
    private readonly directory: string,
    private readonly timeoutMs: number,
    private readonly sleep: (ms: number) => Promise<void> = (ms) =>
      new Promise((resolve) => setTimeout(resolve, ms)),
  ) {}

  decideDispatch(input: DispatchDecisionInput): Promise<DispatchDecision> {
    return this.awaitDecision(input, DispatchDecisionSchema);
  }

  decideQuote(input: QuoteDecisionInput): Promise<QuoteDecision> {
    return this.awaitDecision(input, QuoteDecisionSchema);
  }

  makeMarketplaceDecision(input: MarketplaceDecisionInput): Promise<MarketplaceDecision> {
    return this.awaitDecision(input, MarketplaceDecisionSchema);
  }

  decideBookTake(input: BookTakeDecisionInput): Promise<BookTakeDecision> {
    return this.awaitDecision(input, BookTakeDecisionSchema);
  }

  private async awaitDecision<
    T extends DispatchDecision | QuoteDecision | MarketplaceDecision | BookTakeDecision,
  >(
    input: DispatchDecisionInput | QuoteDecisionInput | MarketplaceDecisionInput | BookTakeDecisionInput,
    schema: z.ZodType<T>,
  ): Promise<T> {
    await mkdir(this.directory, { recursive: true });

    const pendingPath = path.join(this.directory, `${input.decisionId}.pending.json`);
    const decisionPath = path.join(this.directory, `${input.decisionId}.decision.json`);

    await rm(decisionPath, { force: true });
    await writeFile(pendingPath, `${JSON.stringify(input, null, 2)}\n`, "utf8");

    const startedAt = Date.now();
    while (Date.now() - startedAt < this.timeoutMs) {
      try {
        const raw = await readFile(decisionPath, "utf8");
        const parsed = schema.parse(JSON.parse(raw));
        await Promise.all([
          rm(pendingPath, { force: true }),
          rm(decisionPath, { force: true }),
        ]);
        return parsed;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          throw error;
        }
      }

      await this.sleep(250);
    }

    throw new Error(`Timed out waiting for manual decision ${input.decisionId}`);
  }
}
