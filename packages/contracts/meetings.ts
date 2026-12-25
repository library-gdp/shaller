import { uuid } from './common.ts';

function fields(properties: Record<string, object>, required = Object.keys(properties)) {
  return { type: 'object', additionalProperties: false, properties, required };
}

const seconds = { type: 'integer', minimum: 0, maximum: 253402300799 };
const flag = { type: 'boolean' };

export const meetingSchemas = {
  close: fields({}),
  change: fields({ kind: { const: 'change' }, starts: seconds, ends: seconds }),
  decision: fields({ kind: { enum: ['proceed', 'carry'] } }),
  response: fields({ response: { enum: ['yes', 'no'] } }),
  signup: fields({ title: { type: ['string','null'], maxLength: 500 } }, []),
  records: { ...fields({ attended: flag, presented: flag }, []), minProperties: 1 },
  file: fields({ id: uuid, file: {} }),
  link: fields({ id: uuid, url: { type: 'string', maxLength: 4096 } }),
};
