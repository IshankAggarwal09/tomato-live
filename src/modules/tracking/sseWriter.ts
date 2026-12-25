import type { Response } from 'express';

export const VALID_ORDER_STATUSES = new Set([
  'PLACED',
  'ACCEPTED',
  'READY',
  'PICKED_UP',
  'DELIVERED',
  'CANCELLED',
]);

export interface HistoricalOrderEvent {
  event_type: string;
  order_version: number;
  payload: Record<string, unknown> | null;
  created_at: Date;
}

/**
 * Reconstructs a valid order lifecycle status from a durable order_events row
 * without ever exposing payment or assignment event names as order statuses.
 */
export function reconstructHistoricalStatus(
  ev: HistoricalOrderEvent,
  lastKnownStatus: string,
): string {
  const p = ev.payload ?? {};
  if (typeof p.to_status === 'string' && VALID_ORDER_STATUSES.has(p.to_status)) {
    return p.to_status;
  }
  if (typeof p.status === 'string' && VALID_ORDER_STATUSES.has(p.status)) {
    return p.status;
  }
  if (ev.event_type === 'ORDER_PLACED') return 'PLACED';
  if (ev.event_type === 'ORDER_ACCEPTED') return 'ACCEPTED';
  if (ev.event_type === 'ORDER_READY') return 'READY';
  if (ev.event_type === 'ORDER_PICKED_UP') return 'PICKED_UP';
  if (ev.event_type === 'ORDER_DELIVERED') return 'DELIVERED';
  if (ev.event_type === 'ORDER_CANCELLED') return 'CANCELLED';
  return VALID_ORDER_STATUSES.has(lastKnownStatus) ? lastKnownStatus : 'PLACED';
}

export interface SseWriter {
  isClosed(): boolean;
  isBackpressured(): boolean;
  writeEvent(id: string, event: string, data: unknown): Promise<boolean>;
  writeComment(comment: string): void;
  close(): void;
}

export function createSseWriter(
  res: Pick<Response, 'write' | 'end' | 'once' | 'removeListener' | 'writableEnded' | 'destroyed'>,
  onClose?: () => void,
): SseWriter {
  let closed = false;
  let backpressured = false;

  const close = () => {
    if (closed) return;
    closed = true;
    backpressured = false;
    onClose?.();
    if (!res.writableEnded && !res.destroyed) {
      res.end();
    }
  };

  const waitForDrain = (): Promise<boolean> => {
    if (closed || res.writableEnded || res.destroyed) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const onDrain = () => {
        backpressured = false;
        cleanupListeners();
        resolve(!closed);
      };
      const onEnd = () => {
        cleanupListeners();
        close();
        resolve(false);
      };
      const cleanupListeners = () => {
        res.removeListener('drain', onDrain);
        res.removeListener('close', onEnd);
      };
      res.once('drain', onDrain);
      res.once('close', onEnd);
    });
  };

  return {
    isClosed: () => closed || res.writableEnded || res.destroyed,
    isBackpressured: () => backpressured,
    async writeEvent(id: string, event: string, data: unknown): Promise<boolean> {
      if (closed || res.writableEnded || res.destroyed) return false;
      const frame = `id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
      const ok = res.write(frame);
      if (!ok) {
        backpressured = true;
        return waitForDrain();
      }
      return true;
    },
    writeComment(comment: string): void {
      if (closed || backpressured || res.writableEnded || res.destroyed) return;
      const ok = res.write(`: ${comment}\n\n`);
      if (!ok) {
        backpressured = true;
        void waitForDrain();
      }
    },
    close,
  };
}
