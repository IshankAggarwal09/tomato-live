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
    schemas: {
      StandardError: {
        type: 'object',
        required: ['error'],
        properties: {
          error: {
            type: 'object',
            required: ['code', 'message', 'request_id', 'details'],
            properties: {
              code: { type: 'string', example: 'VALIDATION_ERROR' },
              message: { type: 'string' },
              request_id: { type: 'string' },
              details: { type: 'array', items: { type: 'object' } },
            },
          },
        },
      },
      AuthProfile: {
        type: 'object',
        required: ['id', 'role'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          role: { type: 'string', enum: ['CUSTOMER', 'RESTAURANT', 'RIDER', 'ADMIN'] },
          rider_id: { type: 'string', format: 'uuid' },
          restaurant_id: { type: 'string', format: 'uuid' },
          capacity: { type: 'integer' },
        },
      },
      EvaluationActorsResponse: {
        type: 'object',
        required: ['riders', 'restaurants', 'customers'],
        properties: {
          riders: { type: 'array', items: { type: 'object' } },
          restaurants: { type: 'array', items: { type: 'object' } },
          customers: { type: 'array', items: { type: 'object' } },
        },
      },
      MenuItem: {
        type: 'object',
        required: ['id', 'sku', 'name', 'price_minor', 'is_available'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          sku: { type: 'string' },
          name: { type: 'string' },
          price_minor: { type: 'integer' },
          is_available: { type: 'boolean' },
        },
      },
      RestaurantMenu: {
        type: 'object',
        required: ['restaurant_id', 'currency', 'items'],
        properties: {
          restaurant_id: { type: 'string', format: 'uuid' },
          currency: { type: 'string', example: 'INR' },
          items: { type: 'array', items: { $ref: '#/components/schemas/MenuItem' } },
        },
      },
      OrderItem: {
        type: 'object',
        required: ['menu_item_id', 'item_name', 'quantity', 'unit_price_minor'],
        properties: {
          menu_item_id: { type: 'string', format: 'uuid' },
          item_name: { type: 'string' },
          quantity: { type: 'integer' },
          unit_price_minor: { type: 'integer' },
        },
      },
      Order: {
        type: 'object',
        required: [
          'id',
          'status',
          'payment_status',
          'total',
          'currency',
          'restaurant_id',
          'items',
          'delivery_location',
          'version',
          'created_at',
          'updated_at',
        ],
        properties: {
          id: { type: 'string', format: 'uuid' },
          status: {
            type: 'string',
            enum: ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'],
          },
          payment_status: { type: 'string', enum: ['PENDING', 'SUCCEEDED', 'FAILED', 'REFUNDED'] },
          total: { type: 'integer', example: 35000 },
          currency: { type: 'string', example: 'INR' },
          restaurant_id: { type: 'string', format: 'uuid' },
          items: { type: 'array', items: { $ref: '#/components/schemas/OrderItem' } },
          delivery_location: { $ref: '#/components/schemas/RiderLocation' },
          assigned_rider_id: { type: 'string', format: 'uuid' },
          version: { type: 'integer' },
          created_at: { type: 'string', format: 'date-time' },
          updated_at: { type: 'string', format: 'date-time' },
        },
      },
      PaymentWebhookResponse: {
        type: 'object',
        required: ['status', 'order_id'],
        properties: {
          status: { type: 'string', example: 'processed' },
          order_id: { type: 'string', format: 'uuid' },
        },
      },
      RiderLocation: {
        type: 'object',
        required: ['lat', 'lng'],
        properties: {
          lat: { type: 'number', example: 28.6139 },
          lng: { type: 'number', example: 77.209 },
        },
      },
      RiderLocationResponse: {
        type: 'object',
        required: ['rider_id', 'location', 'received_at', 'online'],
        properties: {
          rider_id: { type: 'string', format: 'uuid' },
          location: { $ref: '#/components/schemas/RiderLocation' },
          received_at: { type: 'string', format: 'date-time' },
          online: { type: 'boolean' },
        },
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
    '/api/restaurants/{id}/menu': {
      get: {
        summary: 'Get available menu items for a restaurant',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          '200': { description: 'Available menu items (prices in paise)' },
          '404': { description: 'Restaurant not found' },
        },
      },
    },
    '/api/admin/dispatch/pressure': {
      get: {
        tags: ['Admin'],
        operationId: 'getAdminDispatchPressure',
        summary: 'Get real-time local dispatch pressure and surge policy for a restaurant',
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: 'restaurant_id',
            in: 'query',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          '200': {
            description: 'Local demand, supply, and adaptive surge policy',
          },
          '401': { description: 'Unauthorized' },
          '403': { description: 'Forbidden (ADMIN role required)' },
          '404': { description: 'Restaurant not found' },
          '422': { description: 'Validation error' },
        },
      },
    },
    '/api/riders/{id}/route': {
      get: {
        tags: ['Riders'],
        operationId: 'getRiderRoute',
        summary: 'Get authenticated rider accepted pickup and delivery route',
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: 'id',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          '200': {
            description: 'Ordered pickup and delivery stops for accepted orders',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    rider_id: { type: 'string', format: 'uuid' },
                    batched: { type: 'boolean' },
                    active_orders: { type: 'integer' },
                    total_distance_meters: { type: 'integer', nullable: true },
                    total_eta_seconds: { type: 'integer', nullable: true },
                    stops: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: {
                          sequence: { type: 'integer' },
                          type: { type: 'string', enum: ['PICKUP', 'DELIVERY'] },
                          order_id: { type: 'string', format: 'uuid' },
                          location: {
                            type: 'object',
                            properties: {
                              lat: { type: 'number' },
                              lng: { type: 'number' },
                            },
                          },
                          cumulative_distance_meters: { type: 'integer', nullable: true },
                          eta_seconds: { type: 'integer', nullable: true },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          '401': { description: 'Unauthorized' },
          '403': { description: 'Forbidden' },
        },
      },
    },
    '/api/orders': {
      post: {
        tags: ['Orders'],
        operationId: 'createOrder',
        summary: 'Create a new order (CUSTOMER JWT + Idempotency-Key)',
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: 'Idempotency-Key',
            in: 'header',
            required: true,
            schema: { type: 'string', minLength: 1, maxLength: 128 },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['restaurant_id', 'items', 'delivery_location'],
                properties: {
                  restaurant_id: { type: 'string', format: 'uuid' },
                  items: {
                    type: 'array',
                    minItems: 1,
                    items: {
                      type: 'object',
                      required: ['quantity'],
                      properties: {
                        sku: { type: 'string', example: 'ITEM-1' },
                        menu_item_id: { type: 'string', format: 'uuid' },
                        quantity: { type: 'integer', minimum: 1, maximum: 50, example: 2 },
                      },
                    },
                  },
                  delivery_location: {
                    type: 'object',
                    required: ['lat', 'lng'],
                    properties: {
                      lat: { type: 'number', minimum: -90, maximum: 90, example: 28.6139 },
                      lng: { type: 'number', minimum: -180, maximum: 180, example: 77.209 },
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          '201': { description: 'Order created (totals in INR paise)' },
          '200': { description: 'Idempotent replay (X-Idempotent-Replay: true)' },
          '409': { description: 'Idempotency key reused with different payload' },
        },
      },
    },
    '/api/orders/{id}': {
      get: {
        tags: ['Orders'],
        operationId: 'getOrder',
        summary: 'Get order details',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          '200': { description: 'Order details' },
          '403': { description: 'Forbidden' },
          '404': { description: 'Order not found' },
        },
      },
    },
    '/api/orders/{id}/track': {
      get: {
        tags: ['Orders'],
        operationId: 'trackOrder',
        summary: 'Live order tracking and dynamic ETA via Server-Sent Events (CUSTOMER/ADMIN JWT)',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'Last-Event-ID', in: 'header', required: false, schema: { type: 'string' } },
        ],
        responses: {
          '200': {
            description:
              'SSE stream (snapshot, order_status, rider_assigned, rider_location, eta_updated, rider_offline, delivered, cancelled)',
            content: {
              'text/event-stream': {
                schema: { type: 'string' },
              },
            },
          },
          '401': { description: 'Unauthorized' },
          '403': { description: 'Forbidden' },
          '404': { description: 'Order not found' },
        },
      },
    },
    '/api/orders/{id}/status': {
      post: {
        tags: ['Orders'],
        operationId: 'updateOrderStatus',
        summary: 'Transition order status or cancel',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['status'],
                properties: {
                  status: {
                    type: 'string',
                    enum: ['ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'],
                    example: 'ACCEPTED',
                  },
                  reason: { type: 'string', maxLength: 500 },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Updated order' },
          '409': { description: 'Invalid state transition or unpaid acceptance' },
        },
      },
    },
    '/api/payments/webhook': {
      post: {
        tags: ['Payments'],
        operationId: 'processPaymentWebhook',
        summary: 'Signed payment webhook (X-Signature: t=<unix>,v1=<hex>)',
        parameters: [
          { name: 'X-Signature', in: 'header', required: true, schema: { type: 'string' } },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['id', 'type', 'data'],
                properties: {
                  id: { type: 'string', example: 'evt_unique_123' },
                  type: {
                    type: 'string',
                    enum: ['payment.succeeded'],
                    example: 'payment.succeeded',
                  },
                  data: {
                    type: 'object',
                    required: ['order_id', 'amount'],
                    properties: {
                      order_id: { type: 'string', format: 'uuid' },
                      amount: { type: 'integer', minimum: 1, example: 35000 },
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Payment processed' },
          '401': { description: 'Invalid or stale signature' },
          '409': { description: 'Duplicate event or already paid' },
        },
      },
    },
    '/api/riders/{id}/location': {
      post: {
        tags: ['Riders'],
        operationId: 'updateRiderLocation',
        summary: 'Update rider current location (RIDER JWT)',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/RiderLocation' },
            },
          },
        },
        responses: {
          '200': {
            description: 'Location updated',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/RiderLocationResponse' },
              },
            },
          },
          '401': { description: 'Unauthorized' },
          '403': { description: 'Forbidden' },
        },
      },
    },
    '/api/riders/{id}/offers': {
      get: {
        tags: ['Riders'],
        operationId: 'listRiderOffers',
        summary: 'List pending non-expired offers for the authenticated rider',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          '200': {
            description: 'Pending rider offers',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['offers'],
                  properties: {
                    offers: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['offer_id', 'order_id'],
                        properties: {
                          offer_id: { type: 'string', format: 'uuid' },
                          order_id: { type: 'string', format: 'uuid' },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          '401': { description: 'Unauthorized' },
          '403': { description: 'Forbidden' },
        },
      },
    },
    '/api/riders/{id}/offers/{offerId}/accept': {
      post: {
        tags: ['Riders'],
        operationId: 'acceptRiderOffer',
        summary: 'Accept a pending rider offer (RIDER JWT)',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          {
            name: 'offerId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          '200': {
            description: 'Offer accepted',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['offer_id', 'order_id', 'rider_id', 'status'],
                  properties: {
                    offer_id: { type: 'string', format: 'uuid' },
                    order_id: { type: 'string', format: 'uuid' },
                    rider_id: { type: 'string', format: 'uuid' },
                    status: { type: 'string', enum: ['ACCEPTED'] },
                  },
                },
              },
            },
          },
          '409': { description: 'Offer expired or not pending' },
        },
      },
    },
    '/api/support/ask': {
      post: {
        tags: ['Support'],
        operationId: 'askSupport',
        summary: 'Ask grounded AI support about an order',
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['order_id', 'question'],
                properties: {
                  order_id: { type: 'string', format: 'uuid' },
                  question: { type: 'string', minLength: 1, maxLength: 500 },
                },
              },
              example: {
                order_id: '00000000-0000-4000-8000-000000000001',
                question: 'Where is my order?',
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Grounded support response',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: [
                    'order_id',
                    'answer',
                    'status',
                    'eta_seconds',
                    'delay_reason',
                    'tools_used',
                    'mode',
                  ],
                  properties: {
                    order_id: { type: 'string', format: 'uuid' },
                    answer: { type: 'string' },
                    status: {
                      type: 'string',
                      enum: ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'],
                    },
                    eta_seconds: { type: 'integer', nullable: true },
                    delay_reason: {
                      type: 'string',
                      enum: [
                        'PAYMENT_PENDING',
                        'RESTAURANT_ACCEPTANCE_DELAY',
                        'RESTAURANT_PREPARATION_DELAY',
                        'RIDER_ASSIGNMENT_DELAY',
                        'OFFER_EXPIRED',
                        'RIDER_OFFLINE',
                        'PICKUP_DELAY',
                        'NO_DELAY',
                        'UNKNOWN',
                      ],
                    },
                    tools_used: {
                      type: 'array',
                      items: {
                        type: 'string',
                        enum: [
                          'get_order_status',
                          'get_rider_tracking',
                          'get_order_timeline',
                          'classify_delay_reason',
                        ],
                      },
                    },
                    mode: { type: 'string', enum: ['ai', 'fallback'] },
                    evidence: { type: 'object', additionalProperties: true },
                  },
                },
              },
            },
          },
          '401': { description: 'Unauthorized' },
          '403': { description: 'Forbidden' },
          '404': { description: 'Order not found' },
          '422': { description: 'Validation error' },
        },
      },
    },
  },
} as const;
