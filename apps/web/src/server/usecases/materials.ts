import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import { meetingSchemas as schemas } from '../../../../../packages/contracts/meetings.ts';
import { isUtf8 } from 'node:buffer';
import { statfs } from 'node:fs/promises';
import { canAttach } from '../domain/meeting.ts';
import { fail, match, validate, type Context } from './context.ts';
import type { Row } from './meeting-queries.ts';
import { notifyMeeting } from './social.ts';

const maxBytes = 10 * 1024 * 1024;

async function validFormat(filename: string, data: Buffer) {
  if (/\.txt$/i.test(filename)) return !data.includes(0) && isUtf8(data);
  try {
    if (/\.pdf$/i.test(filename)) {
      if (!/^%PDF-\d\.\d/.test(data.toString('latin1', 0, 8))
          || !data.subarray(-1024).toString('latin1').trimEnd().endsWith('%%EOF')) return false;
      const document = await PDFDocument.load(data, { throwOnInvalidObject: true, updateMetadata: false });
      return document.getPageCount() > 0;
    }
    const png = /\.png$/i.test(filename) && data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
      && data.subarray(-12).toString('hex') === '0000000049454e44ae426082';
    const jpeg = /\.jpe?g$/i.test(filename) && data.subarray(0, 3).toString('hex') === 'ffd8ff'
      && data.subarray(-2).toString('hex') === 'ffd9';
    if (!png && !jpeg) return false;
    // Pixel statistics require decoding the raster, including the compressed image data.
    await sharp(data, { limitInputPixels: 24_000_000, failOn: 'warning' }).stats();
    return true;
  } catch {
    return false;
  }
}

async function parse({ body }: Context) {
  validate(body.file instanceof File ? schemas.file : schemas.link, body);
  const id = (body.id as string).toLowerCase();
  if (body.file instanceof File) {
    const { name, size } = body.file;
    if (size > maxBytes) fail(413);
    if (!size || !name.trim() || name.length > 255 || /[\p{Cc}/\\]/u.test(name)) fail(422);
    const content = Buffer.from(await body.file.arrayBuffer());
    return { id, filename: name, content, url: null };
  }
  const url = body.url as string;
  const parsed = URL.parse(url);
  if (!parsed || parsed.protocol !== 'https:' || parsed.username || parsed.password
      || !/^https:\/\//i.test(url) || /[\p{Cc}\\]/u.test(url)) fail(422);
  return { id, url, content: null, filename: null };
}

export async function attach(ctx: Context, meeting: Row) {
  const { db, me, now } = ctx;
  const { id, url, filename, content } = await parse(ctx);
  // Lost responses must be retryable even if another write has advanced the meeting version.
  const { rows: [existing] } = await db.query(
    'SELECT url,filename,content FROM material WHERE id=$1 AND meeting_id=$2 AND member_id=$3',
    [id, meeting.id, me.id]);
  if (existing) {
    if (existing.url !== url || existing.filename !== filename || (content && !content.equals(existing.content)))
      fail(409);
    return { data: { id } };
  }
  match(ctx, meeting.version);
  const { rows: [own] } = await db.query(
    'SELECT signed_up,presented FROM participation WHERE meeting_id=$1 AND member_id=$2', [meeting.id, me.id]);
  if (!own || !canAttach(meeting, own)) fail(409);
  if (content) {
    if (!await validFormat(filename, content)) fail(422);
    // Single-host deployments may mount the PostgreSQL volume at a separate path.
    const { bavail, bsize } = await statfs(process.env.MATERIAL_DISK_PATH || '.');
    if (bavail * bsize < content.length * 3 + 64 * 1024 * 1024) fail(413);
  }
  try {
    const result = await db.query(
      `INSERT INTO material (id,meeting_id,member_id,url,filename,content,created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
      [id, meeting.id, me.id, url, filename, content, now]);
    if (!result.rowCount) fail(409);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === '53100') fail(413);
    throw error;
  }
  await db.query('UPDATE meeting SET version=version+1 WHERE id=$1', [meeting.id]);
  await notifyMeeting(ctx, 'material', meeting.id, id);
  return { status: 201, data: { id } };
}

export async function download({ db, study }: Context, id: string) {
  const { rows: [row] } = await db.query(
    `SELECT a.url,a.filename,a.content FROM material a JOIN meeting m ON m.id=a.meeting_id
     WHERE a.id=$1 AND m.study_id=$2`, [id.toLowerCase(), study.id]);
  if (!row) fail(404);
  if (row.url) return { data: { url: row.url } };
  const filename = encodeURIComponent(row.filename).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16));
  return new Response(row.content, { headers: {
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': `attachment; filename="download"; filename*=UTF-8''${filename}`,
    'X-Content-Type-Options': 'nosniff',
  } });
}
