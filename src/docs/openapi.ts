export const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'TOMATO LIVE API',
    version: '0.1.0',
    description:
      'Real-time food delivery dispatch and tracking backend. Phase 1: Project foundation.',
  },
  paths: {
    '/': {
      get: {
        summary: 'Service metadata',
        description: 'Returns application name, API version, service status, and key links.',
        responses: {
          '200': {
            description: 'Service metadata',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    name: { type: 'string', example: 'tomato-live' },
                    version: { type: 'string', example: '0.1.0' },
                    status: { type: 'string', example: 'ok' },
                    docs: { type: 'string', example: '/docs' },
                    health: { type: 'string', example: '/healthz' },
                  },
                  required: ['name', 'version', 'status', 'docs', 'health'],
                },
              },
            },
          },
        },
      },
    },
    '/healthz': {
      get: {
        summary: 'Health check',
        description: 'Returns HTTP 200 when the service process is alive.',
        responses: {
          '200': {
            description: 'Service is alive',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    status: { type: 'string', example: 'ok' },
                  },
                  required: ['status'],
                },
              },
            },
          },
        },
      },
    },
    '/readyz': {
      get: {
        summary: 'Readiness check',
        description: 'Verifies PostgreSQL connectivity and returns HTTP 200 or 503.',
        responses: {
          '200': {
            description: 'Database is reachable',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    status: { type: 'string', example: 'ok' },
                  },
                  required: ['status'],
                },
              },
            },
          },
          '503': {
            description: 'Database is unavailable',
          },
        },
      },
    },
    '/openapi.json': {
      get: {
        summary: 'OpenAPI specification',
        description: 'Returns the OpenAPI 3.0.3 JSON specification for implemented endpoints.',
        responses: {
          '200': {
            description: 'OpenAPI JSON document',
          },
        },
      },
    },
  },
} as const;
