// ════════════════════════════════════════════════════════════════════
// O-AI Developer SDK — OpenAPI generator (the SDK-generation source)
// Spec: Volume 17 Ch3 (one shared specification), Ch12 (code generation), Ch14
// (documentation). Turns the ApiRegistry into a machine-readable OpenAPI 3.0
// document — the single source every language SDK (Python/TS/Java/C#/Rust) and
// the reference docs are generated from. Pure function: registry → spec object.
// ════════════════════════════════════════════════════════════════════
'use strict';

// Each method maps to POST /api/v1/<name> (resource-oriented, JSON body).
function generateOpenApi(registry, info = {}) {
  const methods = registry.list();
  const paths = {};
  for (const m of methods) {
    const path = '/api/v1/' + m.name;
    paths[path] = paths[path] || {};
    paths[path].post = {
      operationId: m.name + '_' + m.version.replace(/\./g, '_'),
      summary: m.description || m.name,
      'x-version': m.version,
      'x-scopes': m.scopes,
      deprecated: !!m.deprecated,
      security: (m.scopes && m.scopes.length) ? [{ apiKey: m.scopes }] : [],
      requestBody: m.request ? { required: true, content: { 'application/json': { schema: m.request } } } : undefined,
      responses: {
        '200': { description: 'OK', content: { 'application/json': { schema: envelopeSchema(m.response) } } },
        '400': { description: 'Predictable error', content: { 'application/json': { schema: errorEnvelopeSchema() } } },
      },
    };
  }
  return {
    openapi: '3.0.3',
    info: Object.assign({ title: 'O-AI Developer API', version: registry.apiVersion, description: 'Local-first, transport-agnostic API over the O-AI seams.' }, info),
    servers: [{ url: 'http://localhost:7421' }],
    components: {
      securitySchemes: { apiKey: { type: 'http', scheme: 'bearer', description: 'Local API key (Bearer)' } },
    },
    paths,
  };
}

function envelopeSchema(dataSchema) {
  return { type: 'object', properties: { ok: { type: 'boolean' }, data: dataSchema || { type: 'object' }, requestId: { type: 'string' }, apiVersion: { type: 'string' } } };
}
function errorEnvelopeSchema() {
  return { type: 'object', properties: { ok: { type: 'boolean' }, requestId: { type: 'string' }, error: { type: 'object', properties: { code: { type: 'string' }, message: { type: 'string' }, details: {} } } } };
}

module.exports = { generateOpenApi };
