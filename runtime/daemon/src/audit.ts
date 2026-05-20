import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";

export interface AuditEntry {
  event: string;
  ts: number;
  [key: string]: unknown;
}

export class AuditLog {
  private filePath: string;
  private ready: Promise<void>;

  constructor(filePath: string) {
    this.filePath = filePath;
    this.ready = mkdir(path.dirname(path.resolve(filePath)), { recursive: true }).then(() => undefined);
  }

  async append(entry: AuditEntry): Promise<void> {
    await this.ready;
    await appendFile(this.filePath, JSON.stringify(entry) + "\n", "utf8");
  }

  async log(event: string, data: Record<string, unknown> = {}): Promise<void> {
    await this.append({ event, ts: Date.now(), ...data });
  }
}
