import { uuid } from './common.ts';

export function fields<T extends Record<string, object>>(properties: T) {
  return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false };
}

const text = { type: 'string', pattern: '\\S', maxLength: 100 };
const integer = (minimum: number, maximum = Number.MAX_SAFE_INTEGER) => ({ type: 'integer', minimum, maximum });
const day = { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' };
const secret = { type: 'string', pattern: '^[A-Za-z0-9_-]{43}$' };
const settings = {
  name: text, weekday: integer(1, 7), start_min: integer(0, 1439), end_min: integer(1, 1440),
  lead_min: integer(0, Math.floor(Number.MAX_SAFE_INTEGER / 60)), minimum: integer(1),
  enabled: { type: 'boolean' }, n: integer(1), m: integer(1),
};

export const accountSchemas = {
  settings: fields(settings),
  create: fields({ ...settings, zone: text, nickname: text, create_key: uuid }),
  nickname: fields({ nickname: text }),
  rest: fields({ first_day: day, last_day: day }),
  join: fields({ secret, nickname: text }),
  sessions: fields({ secret }),
  'links/preview': fields({ secret, kind: { enum: ['personal', 'invite'] } }),
  empty: fields({}),
};
