import { accountSchemas, fields } from './accounts.ts';
import { uuid } from './common.ts';
import { kinds } from './social.ts';

export type Schedule = {
  name: string;
  weekday: number;
  start_min: number;
  end_min: number;
  lead_min: number;
  minimum: number;
  enabled: boolean;
  n: number;
  m: number;
};
export type Study = Schedule & { id: number; admin_id: number; zone: string; version: number; rule_epoch: number };
export type Member = {
  id: number; study_id: number; nickname: string; version: number;
  joined_at: number; left_at: number | null; first_round: number;
  excluded_from: number | null; status: 'active' | 'expelled' | 'left';
};

export type Account = { study: Study; me: Member; admin: boolean };

const text = { type: 'string' };
const integer = { type: 'integer' };
const flag = { type: 'boolean' };
const nullable = (schema: object) => ({ anyOf: [schema, { type: 'null' }] });
const array = (items: object) => ({ type: 'array', items });
const page = (items: object) => fields({ items: array(items), next: nullable(integer) });
const versioned = { id: integer, version: integer };
const status = { enum: ['active', 'expelled', 'left'] };
const study = fields({
  ...accountSchemas.settings.properties, ...versioned, admin_id: integer, zone: text, rule_epoch: integer,
} satisfies Record<keyof Study, object>);
const member = fields({
  ...versioned, study_id: integer, nickname: text, status, joined_at: integer, left_at: nullable(integer),
  first_round: integer, excluded_from: nullable(integer),
} satisfies Record<keyof Member, object>);
const roster = fields({ ...member.properties, resting: flag });
const personal_link = { type: 'string', pattern: '^https://[^/]+/#personal=[\\w-]{43}$' };
const token = accountSchemas.sessions.properties.secret;
const session = { me: member, expires_at: integer };

export const sessionSchemas = {
  csrf: fields({ csrf: token }),
  preview: fields({ valid: flag, same: flag }),
  web: { sessions: fields(session), join: fields({ ...session, personal_link }) },
  android: { sessions: fields({ ...session, token }), join: fields({ ...session, personal_link, token }) },
};
export const errorSchema = fields({ error: text });

const timing = { round_no: integer, starts: integer, ends: integer, closed_at: nullable(integer) };
const meeting = fields({
  ...versioned, ...timing, study_id: integer, deadline: integer, weekday: integer, start_min: integer,
  end_min: integer, lead_min: integer, minimum: integer, deadline_count: nullable(integer),
  decision: { enum: ['pending', 'sufficient', 'required', 'proceed'] }, revision: integer,
  enabled: nullable(flag), n: nullable(integer), m: nullable(integer), rule_epoch: nullable(integer),
});
const person = { member_id: integer, nickname: text };
const activity = { ...person, signed_up: flag, title: nullable(text), attended: flag, presented: flag };
const detail = fields({
  ...meeting.properties, current_count: integer,
  participants: array(fields({
    ...activity, status, enrolled: flag, response: { enum: ['yes', 'no', null] }, version: nullable(integer),
  })),
  materials: array(fields({
    id: uuid, meeting_id: integer, member_id: integer, url: nullable(text), filename: nullable(text), created_at: integer,
  })),
});
const stats = fields({
  ...person, status, attendances: integer, presentations: integer, warnings: integer,
  days_since_presentation: nullable(integer), preview: flag,
});
const talks = page(fields({ ...timing, ...activity, meeting_id: integer }));
const post = fields({
  id: uuid, study_id: integer, author_id: integer, parent_id: nullable(uuid), body: text, nickname: text,
  created_at: integer, deleted_at: nullable(integer), version: integer,
});
const kind = { enum: kinds };
const preference = fields({ kind, enabled: flag, version: integer });

export const responseSchemas: Partial<Record<string, object>> = {
  'GET study': fields({ study, me: member, admin: flag } satisfies Record<keyof Account, object>),
  'POST studies': fields({ study, meeting, personal_link }),
  'PUT study': study,
  'POST study/invite': fields({ invite_link: { type: 'string', pattern: '^https://[^/]+/#invite=[\\w-]{43}$' }, version: integer }),
  'GET members': page({
    ...roster, properties: { ...roster.properties, rests: array(accountSchemas.rest) },
  }),
  'PATCH me': member,
  'POST me/rest': fields({ ...versioned, member_id: integer, ...accountSchemas.rest.properties }),
  'POST members/:id/reissue': fields({ personal_link }),
  'GET members/:id/history': talks,
  'GET meetings': page(meeting),
  'GET meetings/current': detail,
  'GET meetings/:id': detail,
  'PUT meetings/:id/response': detail,
  'PUT meetings/:id/signup': detail,
  'PUT meetings/:id/records/:id': detail,
  'POST meetings/:id/decision': detail,
  'POST meetings/:id/close': fields({ closed: meeting, next: meeting, evaluation: array(stats) }),
  'POST meetings/:id/materials': fields({ id: uuid }),
  'GET materials/:id': fields({ url: text }),
  'GET stats': page(stats),
  'GET talks': talks,
  'GET posts': page(post),
  'GET posts/:id': fields({ ...post.properties, comments: page(post) }),
  'POST posts': post,
  'PATCH posts/:id': post,
  'GET inbox': page(fields({ ...versioned, kind, target: text, created_at: integer, invalid: flag })),
  'GET preferences': fields({ items: array(preference) }),
  'PUT preferences': preference,
};
