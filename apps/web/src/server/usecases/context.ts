import { Ajv } from 'ajv';
import type { PoolClient } from 'pg';
import { errors } from '../../../../../packages/contracts/common.ts';
import type { Member, Study } from '../../../../../packages/contracts/responses.ts';

export { uuid } from '../../../../../packages/contracts/common.ts';
export type { Member, Study } from '../../../../../packages/contracts/responses.ts';

export type Context = {
  db: PoolClient; study: Study; me: Member; admin: boolean;
  now: number; tokenHash: Buffer; request: Request; path: string;
  body: Record<string, unknown>; query: URLSearchParams; limit: number; cursor: number;
};

export type Result = { status?: number; data?: unknown } | Response;

export class ApiError extends Error {
  status: number;
  constructor(status: number, code = errors[status]) {
    super(code);
    this.status = status;
  }
}

export function fail(status: number, code?: string): never {
  throw new ApiError(status, code);
}

export function match(ctx: Context, version: number): void {
  const tag = ctx.request.headers.get('if-match');
  if (tag !== String(version) && tag !== '"' + version + '"') fail(409, 'version_changed');
}

const ajv = new Ajv({ ownProperties: true });

export function validate(schema: object, value: unknown): void {
  if (!ajv.validate(schema, value)) fail(422);
}

export function responseJson(schema: object, data: unknown, init?: ResponseInit) {
  if (!ajv.validate(schema, data)) fail(500);
  return Response.json(data, init);
}
