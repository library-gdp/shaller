import { uuid } from './common.ts';

export const kinds = ['reminder', 'unanswered', 'changed', 'signup', 'material', 'warning', 'preview', 'joined'] as const;
export type Kind = typeof kinds[number];

const content = { type: 'string', pattern: '\\S', maxLength: 20000 };

export const socialSchemas = {
  create: {
    type: 'object', additionalProperties: false, required: ['id', 'body'],
    properties: { id: uuid, body: content, parent_id: { anyOf: [uuid, { type: 'null' }] } },
  },
  edit: {
    type: 'object', properties: { body: content }, required: ['body'], additionalProperties: false,
  },
  preference: {
    type: 'object', additionalProperties: false, required: ['kind', 'enabled'],
    properties: { kind: { enum: kinds }, enabled: { type: 'boolean' } },
  },
  device: {
    type: 'object', required: ['push_token'], additionalProperties: false,
    properties: { push_token: { type: ['string', 'null'], pattern: '^[^\\s\\u0000]+$', maxLength: 4096 } },
  },
};
