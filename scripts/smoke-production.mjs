const baseUrl = (process.env.PROD_BASE_URL ?? 'https://tomato-live-ishank.vercel.app').replace(
  /\/+$/,
  '',
);
const withEval = process.argv.includes('--with-eval');

async function checkEndpoint(path, expectedStatus, expectedContentType, checkBody) {
  const start = performance.now();
  const res = await fetch(`${baseUrl}${path}`, { signal: AbortSignal.timeout(10000) });
  const ms = Math.round(performance.now() - start);
  const ct = res.headers.get('content-type') ?? '';
  const text = await res.text();

  if (res.status !== expectedStatus) {
    throw new Error(`${path}: expected ${expectedStatus}, got ${res.status}`);
  }
  if (expectedContentType && !ct.includes(expectedContentType)) {
    throw new Error(`${path}: expected content-type ${expectedContentType}, got ${ct}`);
  }
  if (checkBody) {
    checkBody(text);
  }
  console.log(`PASS ${path} -> ${res.status} (${ct.split(';')[0]}) [${ms}ms]`);
}

async function main() {
  await checkEndpoint('/', 200, 'application/json');
  await checkEndpoint('/healthz', 200, 'application/json');
  await checkEndpoint('/readyz', 200, 'application/json');
  await checkEndpoint('/openapi.json', 200, 'application/json', (t) => {
    const spec = JSON.parse(t);
    if (!spec.openapi || !spec.components?.securitySchemes?.bearerAuth) {
      throw new Error('OpenAPI spec missing bearerAuth');
    }
  });
  await checkEndpoint('/docs', 200, 'text/html');
  await checkEndpoint('/docs/', 200, 'text/html');
  await checkEndpoint('/swagger-assets/swagger-ui.css', 200, 'text/css', (t) => {
    if (t.includes('<!DOCTYPE html>')) throw new Error('HTML fallback detected for CSS');
  });
  await checkEndpoint('/swagger-assets/swagger-ui-bundle.js', 200, 'javascript', (t) => {
    if (t.includes('<!DOCTYPE html>')) throw new Error('HTML fallback detected for JS');
  });
  await checkEndpoint('/swagger-assets/swagger-ui-standalone-preset.js', 200, 'javascript');
  await checkEndpoint('/swagger-assets/swagger-init.js', 200, 'javascript');
  await checkEndpoint('/api/auth/me', 401, 'application/json');

  if (withEval) {
    const evalRes = await fetch(`${baseUrl}/api/eval/actors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        riders: 2,
        restaurants: 1,
        customers: 2,
        near: { lat: 28.6139, lng: 77.209 },
        rider_capacity: 2,
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (evalRes.status !== 200) {
      throw new Error(`POST /api/eval/actors failed with ${evalRes.status}`);
    }
    const data = await evalRes.json();
    if (
      data.riders?.length !== 2 ||
      data.restaurants?.length !== 1 ||
      data.customers?.length !== 2
    ) {
      throw new Error('Unexpected actor counts from /api/eval/actors');
    }
    for (const [role, token] of [
      ['RIDER', data.riders[0].token],
      ['RESTAURANT', data.restaurants[0].token],
      ['CUSTOMER', data.customers[0].token],
    ]) {
      const me = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10000),
      });
      if (me.status !== 200) {
        throw new Error(`GET /api/auth/me failed for ${role}: ${me.status}`);
      }
      const meJson = await me.json();
      if (meJson.role !== role) {
        throw new Error(`Expected role ${role}, got ${meJson.role}`);
      }
    }
    console.log('PASS POST /api/eval/actors + GET /api/auth/me (RIDER, RESTAURANT, CUSTOMER)');
  }
}

main().catch((err) => {
  console.error('FAIL:', err instanceof Error ? err.message : err);
  process.exit(1);
});
