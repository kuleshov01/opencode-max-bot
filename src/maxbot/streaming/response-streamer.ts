import { Bot } from "@maxhub/max-bot-api";
import { logger } from "../../utils/logger.js";

export interface StreamingMessagePayload {
  parts: string[];
  format: "markdown" | "raw";
  sendOptions?: any;
  editOptions?: any;
}

export interface ResponseStreamerOptions {
  throttleMs: number;
  sendText: (text: string, format: "markdown" | "raw", options?: any) => Promise<string>;
  editText: (messageId: string, text: string, format: "markdown" | "raw", options?: any) => Promise<void>;
  deleteText: (messageId: string) => Promise<void>;
}

export class ResponseStreamer {
  private pendingUpdates: Map<string, { timeout: NodeJS.Timeout; pending: boolean }> = new Map();
  private lastSentText: Map<string, string> = new Map();
  private throttleMs: number;

  constructor(options: ResponseStreamerOptions) {
    this.throttleMs = options.throttleMs;
  }

  async enqueue(sessionId: string, messageId: string, payload: StreamingMessagePayload): Promise<void> {
    const key = `${sessionId}:${messageId}`;
    
    if (this.pendingUpdates.has(key)) {
      const pending = this.pendingUpdates.get(key)!;
      if (pending.pending) {
        clearTimeout(pending.timeout);
        pending.pending = false;
      }
    }

    const update = () => {
      this.pendingUpdates.delete(key);
    };

    const timeout = setTimeout(update, this.throttleMs);
    this.pendingUpdates.set(key, { timeout, pending: true });
  }

  clearMessage(sessionId: string, messageId: string, reason: string): void {
    const key = `${sessionId}:${messageId}`;
    const pending = this.pendingUpdates.get(key);
    
    if (pending) {
      clearTimeout(pending.timeout);
      this.pendingUpdates.delete(key);
    }
    
    logger.debug(`[ResponseStreamer] Clearing message ${key}: ${reason}`);
  }

  clearAll(reason: string): void {
    for (const [key, pending] of this.pendingUpdates) {
      clearTimeout(pending.timeout);
    }
    this.pendingUpdates.clear();
    this.lastSentText.clear();
    logger.debug(`[ResponseStreamer] Cleared all: ${reason}`);
  }
}
