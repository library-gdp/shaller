export function fields<T extends Record<string, object>>(properties: T) {
  return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false };
}

const text = { type: 'string', pattern: '\\S', maxLength: 100 };
const integer = (minimum: number, maximum = Number.MAX_SAFE_INTEGER) => ({ type: 'integer', minimum, maximum });
const day = { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' };
const secret = { type: 'string', pattern: '^[A-Za-z0-9_-]{43}$' };
const schedule = { name: text, weekday: integer(1, 7), start_min: integer(0, 1439) };
const login_id = { type: 'string', pattern: '^\\S+$', maxLength: 100 };
const password = { ...text, minLength: 8, maxLength: 128 };
const credentials = { login_id, password };

export const accountSchemas = {
  settings: fields({ ...schedule, enabled: { type: 'boolean' }, n: integer(1), m: integer(1) }),
  studies: fields({ ...schedule, zone: text, nickname: text, ...credentials }),
  nickname: fields({ nickname: text }),
  rest: fields({ first_day: day, last_day: day }),
  join: fields({ secret, nickname: text, ...credentials }),
  sessions: fields(credentials),
  'invite/preview': fields({ secret }),
  'recovery/open': fields({ secret }),
  'recovery/finish': { ...fields({ reset_token: secret, password }), required: ['reset_token'] },
  empty: fields({}),
};
