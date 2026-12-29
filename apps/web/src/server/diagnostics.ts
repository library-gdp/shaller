export class SchemaError extends Error {}

// Never serialize caught exceptions. Driver errors can carry SQL, row contents,
// credentials and user-controlled input. Only emit known metadata and SQLSTATE.
export function diagnostic(error?: unknown) {
  const code = (error as { code?: unknown })?.code;
  const postgres = typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : undefined;
  const category = error instanceof SchemaError ? error.message
    : postgres ? 'postgres' : error ? 'application' : undefined;
  return { time: new Date().toISOString(), app: process.env.APP_VERSION || 'local',
    schema: process.env.SHALLER_SCHEMA_VERSION || 'unknown', category, postgres };
}
