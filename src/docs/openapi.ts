export const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'TOMATO LIVE API',
    version: '0.1.0',
    description: 'Real-time food delivery dispatch and tracking backend.',
  },
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
      },
    },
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
    '/api/auth/me': {
      get: {
        summary: 'Get authenticated actor profile',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': { description: 'Authenticated actor context' },
          '401': { description: 'Missing, invalid, or expired JWT' },
          '403': { description: 'Inactive actor' },
        },
      },
    },
    '/api/eval/actors': {
      post: {
        summary: 'Create evaluation actors (when ENABLE_EVAL=true)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['riders', 'restaurants', 'customers', 'near', 'rider_capacity'],
                properties: {
                  riders: { type: 'integer', minimum: 0, example: 100 },
                  restaurants: { type: 'integer', minimum: 0, example: 10 },
                  customers: { type: 'integer', minimum: 0, example: 300 },
                  rider_capacity: { type: 'integer', minimum: 1, example: 2 },
                  near: {
                    type: 'object',
                    required: ['lat', 'lng'],
                    properties: {
                      lat: { type: 'number', example: 28.6139 },
                      lng: { type: 'number', example: 77.209 },
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Created evaluation actors and JWTs' },
          '404': { description: 'Evaluation endpoint disabled' },
          '422': { description: 'Validation error' },
        },
      },
    },
  },
} as const;
