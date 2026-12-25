import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  computeTestPositions,
  generateIsolatedTestArea,
  pollOffersWithDeadline,
  requestJson,
} from '../scripts/smoke-helpers.mjs';

describe('smoke-helpers', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('generates valid, distinct geographic test areas for different slots', () => {
    const area0 = generateIsolatedTestArea(0);
    const area1 = generateIsolatedTestArea(1);
    const area2 = generateIsolatedTestArea(2);

    for (const a of [area0, area1, area2]) {
      expect(a.lat).toBeGreaterThanOrEqual(-80);
      expect(a.lat).toBeLessThanOrEqual(80);
      expect(a.lng).toBeGreaterThanOrEqual(-170);
      expect(a.lng).toBeLessThanOrEqual(170);
    }
    expect(area0).not.toEqual(area1);
    expect(area1).not.toEqual(area2);
  });

  it('positions Rider A closer to center than Rider B while keeping Rider B within 5km radius', () => {
    const center = { lat: 20.5, lng: 75.5 };
    const pos = computeTestPositions(center);
    const distA = Math.hypot(pos.riderA.lat - center.lat, pos.riderA.lng - center.lng);
    const distB = Math.hypot(pos.riderB.lat - center.lat, pos.riderB.lng - center.lng);

    expect(distA).toBeLessThan(distB);
    expect(distB).toBeLessThan(0.045); // ~5km in degrees
  });

  it('requestJson throws sanitized error with status, code, and request_id on non-matching status', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: { code: 'CONFLICT', message: 'Offer expired', request_id: 'req-123' },
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    await expect(
      requestJson('https://example.com/test', { method: 'POST' }, 'acceptOffer', 200),
    ).rejects.toThrow(
      /acceptOffer failed: status=409 code=CONFLICT message=Offer expired request_id=req-123/,
    );
  });

  it('pollOffersWithDeadline matches offer against exact orderId and classifies OFFER_CREATED_FOR_EXPECTED_RIDER', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ offers: [{ offer_id: 'off-1', order_id: 'ord-target' }] }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ offers: [] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await pollOffersWithDeadline({
      baseUrl: 'https://example.com',
      orderId: 'ord-target',
      riderA: { id: 'rA', token: 'tA' },
      riderB: { id: 'rB', token: 'tB' },
      deadlineMs: 2000,
      pollIntervalMs: 50,
    });

    expect(result.classification).toBe('OFFER_CREATED_FOR_EXPECTED_RIDER');
    expect(result.selectedRider).toBe('A');
    expect(result.offer?.offer_id).toBe('off-1');
  });

  it('pollOffersWithDeadline classifies OFFER_CREATED_FOR_WRONG_RIDER when Rider B receives the offer', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ offers: [] }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ offers: [{ offer_id: 'off-2', order_id: 'ord-target' }] }), {
          status: 200,
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const result = await pollOffersWithDeadline({
      baseUrl: 'https://example.com',
      orderId: 'ord-target',
      riderA: { id: 'rA', token: 'tA' },
      riderB: { id: 'rB', token: 'tB' },
      deadlineMs: 2000,
      pollIntervalMs: 50,
    });

    expect(result.classification).toBe('OFFER_CREATED_FOR_WRONG_RIDER');
    expect(result.selectedRider).toBe('B');
  });

  it('pollOffersWithDeadline classifies UNKNOWN_TIMEOUT when deadline expires', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockImplementation(() =>
          Promise.resolve(new Response(JSON.stringify({ offers: [] }), { status: 200 })),
        ),
    );

    const result = await pollOffersWithDeadline({
      baseUrl: 'https://example.com',
      orderId: 'ord-missing',
      riderA: { id: 'rA', token: 'tA' },
      riderB: { id: 'rB', token: 'tB' },
      deadlineMs: 120,
      pollIntervalMs: 30,
    });

    expect(result.classification).toBe('UNKNOWN_TIMEOUT');
    expect(result.selectedRider).toBeNull();
  });
});
