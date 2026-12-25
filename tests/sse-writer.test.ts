import { EventEmitter } from 'node:events';
import { describe, it, expect, vi } from 'vitest';
import { createSseWriter, reconstructHistoricalStatus } from '../src/modules/tracking/sseWriter.js';

class MockWritable extends EventEmitter {
  chunks: string[] = [];
  writableEnded = false;
  destroyed = false;
  nextWriteReturns = true;

  write = vi.fn((chunk: string) => {
    this.chunks.push(chunk);
    return this.nextWriteReturns;
  });

  end = vi.fn(() => {
    this.writableEnded = true;
  });
}

describe('sseWriter & historical status reconstruction', () => {
  it('waits for drain when res.write returns false without duplicating the buffered frame', async () => {
    const mockRes = new MockWritable();
    const writer = createSseWriter(mockRes as never);

    mockRes.nextWriteReturns = false;
    const p1 = writer.writeEvent('v1:r0:order_status', 'order_status', { status: 'READY' });
    expect(writer.isBackpressured()).toBe(true);
    expect(mockRes.write).toHaveBeenCalledTimes(1);

    mockRes.nextWriteReturns = true;
    mockRes.emit('drain');
    const ok1 = await p1;
    expect(ok1).toBe(true);
    expect(writer.isBackpressured()).toBe(false);

    const ok2 = await writer.writeEvent('v2:r0:order_status', 'order_status', {
      status: 'PICKED_UP',
    });
    expect(ok2).toBe(true);
    expect(mockRes.write).toHaveBeenCalledTimes(2);
  });

  it('cleans up and resolves false if client disconnects while waiting for drain', async () => {
    const mockRes = new MockWritable();
    const onClose = vi.fn();
    const writer = createSseWriter(mockRes as never, onClose);

    mockRes.nextWriteReturns = false;
    const p1 = writer.writeEvent('v1:r0:order_status', 'order_status', { status: 'READY' });
    mockRes.emit('close');

    const ok = await p1;
    expect(ok).toBe(false);
    expect(writer.isClosed()).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('reconstructs historical status without exposing PAYMENT_SUCCEEDED or RIDER_ASSIGNED', () => {
    const now = new Date();
    expect(
      reconstructHistoricalStatus(
        { event_type: 'PAYMENT_SUCCEEDED', order_version: 2, payload: {}, created_at: now },
        'PLACED',
      ),
    ).toBe('PLACED');

    expect(
      reconstructHistoricalStatus(
        {
          event_type: 'RIDER_ASSIGNED',
          order_version: 4,
          payload: { rider_id: 'r-1' },
          created_at: now,
        },
        'READY',
      ),
    ).toBe('READY');
  });
});
