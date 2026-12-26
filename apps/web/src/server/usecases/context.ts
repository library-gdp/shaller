import { Ajv, type ValidateFunction } from 'ajv';
import type { PoolClient } from 'pg';
import { errors } from '../../../../../packages/contracts/common.ts';

export { uuid } from '../../../../../packages/contracts/common.ts';

export type Study = {
  id: number; admin_id: number; version: number; name: string; zone: string;
  weekday: number; start_min: number; end_min: number; lead_min: number;
  minimum: number; enabled: boolean; n: number; m: number; rule_epoch: number;
};

export type Member = {
  id: number; study_id: number; nickname: string; version: number;
  joined_at: number; left_at: number | null; first_round: number;
  excluded_from: number | null; status: 'active' | 'expelled' | 'left';
};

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
const validators = new Map<string, ValidateFunction>();

export function validate(schema: object, value: unknown): void {
  const key = JSON.stringify(schema);
  let check = validators.get(key);
  if (!check) {
    check = ajv.compile(schema);
    validators.set(key, check);
  }
  if (!check(value)) fail(422);
}
