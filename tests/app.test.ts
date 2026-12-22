import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';

const testEnv = parseEnv({ NODE_ENV: 'test', BODY_LIMIT: '1kb' });
const app = createApp(testEnv);

describe('Phase 1 Foundation Endpoints', () => {
  it('GET / returns service metadata', async () => {
    const res = await request(app).get('/');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      name: 'tomato-live',
      version: '0.1.0',
      status: 'ok',
      docs: '/docs',
      health: '/healthz',
    });
  });

  it('GET /healthz returns ok', async () => {
    const res = await request(app).get('/healthz');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('GET /readyz returns 503 when DATABASE_URL is not configured', async () => {
    const res = await request(app).get('/readyz').set('X-Request-Id', 'req-readyz-503');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      error: {
        code: 'SERVICE_UNAVAILABLE',
        message: 'Database is not configured.',
        request_id: 'req-readyz-503',
        details: [],
      },
    });
  });

  it('GET /openapi.json returns valid OpenAPI 3 specification', async () => {
    const res = await request(app).get('/openapi.json');
    expect(res.status).toBe(200);
    expect(res.body.openapi).toBe('3.0.3');
    expect(res.body.info.title).toBe('TOMATO LIVE API');
    expect(res.body.paths['/healthz']).toBeDefined();
    expect(res.body.paths['/']).toBeDefined();
  });

  it('GET /docs/ serves Swagger UI HTML and static assets', async () => {
    const res = await request(app).get('/docs/');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.text).toContain('Swagger UI');

    const cssRes = await request(app).get('/docs/swagger-ui.css');
    expect(cssRes.status).toBe(200);

    const initRes = await request(app).get('/docs/swagger-ui-init.js');
    expect(initRes.status).toBe(200);
  });

  it('generates X-Request-Id when absent and preserves it when provided', async () => {
    const generated = await request(app).get('/healthz');
    expect(generated.headers['x-request-id']).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );

    const customId = 'req-custom-123';
    const preserved = await request(app).get('/healthz').set('X-Request-Id', customId);
    expect(preserved.headers['x-request-id']).toBe(customId);
  });

  it('returns consistent 404 error format for unknown routes', async () => {
    const res = await request(app).get('/api/non-existent').set('X-Request-Id', 'req-404');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      error: {
        code: 'RESOURCE_NOT_FOUND',
        message: 'Route GET /api/non-existent was not found.',
        request_id: 'req-404',
        details: [],
      },
    });
  });

  it('returns 400 INVALID_JSON for malformed JSON bodies', async () => {
    const res = await request(app)
      .post('/healthz')
      .set('Content-Type', 'application/json')
      .set('X-Request-Id', 'req-bad-json')
      .send('{"broken":');

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: {
        code: 'INVALID_JSON',
        message: 'Malformed JSON request body.',
        request_id: 'req-bad-json',
        details: [],
      },
    });
  });

  it('returns 413 PAYLOAD_TOO_LARGE for oversized request bodies', async () => {
    const largePayload = { data: 'x'.repeat(2048) };
    const res = await request(app)
      .post('/healthz')
      .set('X-Request-Id', 'req-large')
      .send(largePayload);

    expect(res.status).toBe(413);
    expect(res.body).toEqual({
      error: {
        code: 'PAYLOAD_TOO_LARGE',
        message: 'Request payload exceeds the allowed size limit.',
        request_id: 'req-large',
        details: [],
      },
    });
  });
});
