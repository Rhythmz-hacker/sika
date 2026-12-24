export const SIKA_OPENAPI_SPEC = {
  openapi: '3.1.0',
  info: {
    title: 'Sika Payment Aggregation API',
    version: '1.0.0',
    description:
      'Ghana-first payment aggregation API for MTN MoMo, Telecel Cash, AT Money, and tokenized cards. All monetary amounts are integer pesewas (BIGINT).',
  },
  servers: [
    {
      url: (
        process.env.PROVIDER_CALLBACK_BASE_URL ??
        process.env.NEXT_PUBLIC_API_URL ??
        'http://localhost:4000'
      ).replace(/\/+$/, ''),
      description: 'API Server',
    },
  ],
  paths: {
    '/v1/payments': {
      post: {
        summary: 'Create a payment collection',
        description:
          'Requires Bearer sk_test_ or sk_live_ and an Idempotency-Key header. Resolves account holder name before initiating USSD/card prompt.',
        parameters: [
          { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string' } },
        ],
        responses: {
          '201': { description: 'Payment created in pending (or failed) state' },
          '409': { description: 'Idempotency key currently in flight' },
          '422': { description: 'Idempotency key reused with different payload' },
        },
      },
    },
    '/v1/payments/{reference}': {
      get: {
        summary: 'Retrieve a payment by reference',
        parameters: [
          { name: 'reference', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: {
          '200': { description: 'Payment details and status' },
          '404': { description: 'Payment not found' },
        },
      },
    },
    '/v1/payments/{reference}/refunds': {
      post: {
        summary: 'Refund a succeeded payment (full or partial)',
        parameters: [
          { name: 'reference', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string' } },
        ],
        responses: {
          '201': { description: 'Refund created and fund hold placed' },
          '400': { description: 'Insufficient merchant balance or invalid state' },
        },
      },
    },
    '/v1/callbacks/{provider}': {
      post: {
        summary: 'Signed provider callback ingestion',
        parameters: [
          { name: 'provider', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: {
          '200': { description: 'Raw callback stored and queued for processing' },
        },
      },
    },
    '/health': {
      get: {
        summary: 'API health check (Postgres & Redis)',
        responses: {
          '200': { description: 'Healthy' },
          '503': { description: 'Database or Redis unavailable' },
        },
      },
    },
  },
} as const;
