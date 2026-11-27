import type { Response } from "express";

export type CafeEventType =
  | "connected"
  | "order.created"
  | "order.status_changed"
  | "order.paid"
  | "table.updated"
  | "print_job.updated"
  | "inquiry.created"
  | "inquiry.updated";

interface SseClient {
  id: string;
  channel: "staff" | "order";
  orderNumber?: string;
  res: Response;
}

class EventHub {
  private clients = new Map<string, SseClient>();
  private counter = 0;

  subscribe(res: Response, channel: "staff" | "order", orderNumber?: string): () => void {
    const id = `${channel}-${++this.counter}`;
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    this.clients.set(id, { id, channel, orderNumber, res });
    this.sendToClient(res, "connected", { clientId: id, timestamp: new Date().toISOString() });

    const heartbeat = setInterval(() => {
      res.write(": heartbeat\n\n");
    }, 25000);

    return () => {
      clearInterval(heartbeat);
      this.clients.delete(id);
    };
  }

  broadcast(event: CafeEventType, payload: Record<string, unknown>, orderNumber?: string): void {
    for (const client of this.clients.values()) {
      if (client.channel === "staff") {
        this.sendToClient(client.res, event, payload);
      } else if (
        client.channel === "order" &&
        orderNumber &&
        client.orderNumber === orderNumber
      ) {
        this.sendToClient(client.res, event, payload);
      }
    }
  }

  private sendToClient(res: Response, event: CafeEventType, payload: Record<string, unknown>): void {
    res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
  }
}

export const eventHub = new EventHub();
