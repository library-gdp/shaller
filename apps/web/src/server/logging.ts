import { diagnostic, SchemaError } from './diagnostics.ts';

type ServerEvent =
  | { event: 'server.listening' | 'audit.write_failed' }
  | { event: 'job.failed' | 'db.pool_error'; error: unknown }
  | {
    event: 'http.request' | 'health.ready_failed';
    requestId: string;
    method: string;
    path: string;
    status: number;
    started: number;
    error: unknown;
  };

// Only copy the approved fields. Never serialize the input object or an exception.
export function log(input: ServerEvent) {
  const { event } = input;
  const level = event === 'server.listening' ? 'info' : 'error';
  const error = 'error' in input ? input.error : undefined;
  const { time, app, schema, postgres } = diagnostic(error);
  const category = error instanceof SchemaError ? 'schema'
    : postgres || event === 'db.pool_error' ? 'postgres'
    : 'error' in input ? 'application' : undefined;
  const http = 'requestId' in input ? {
    requestId: input.requestId, method: input.method, path: input.path, status: input.status,
    durationMs: Math.round(performance.now() - input.started),
  } : undefined;
  const job = event === 'job.failed' ? { job: 'scheduled', result: 'failed' } : undefined;
  const line = JSON.stringify({ time, level, event, logType: 'app', app, schema, ...http, ...job, category, postgres });
  if (level === 'info') console.info(line);
  else console.error(line);
}
