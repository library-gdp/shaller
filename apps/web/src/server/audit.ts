import { constants } from 'node:fs';
import { lstat, mkdir, open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { log } from './logging.ts';

export type Audit = { time: number; study: number; actor: number; action: string; target: string };

// Both Docker streams are public to the collector. Keep the original audit record
// outside them, including for rejected or rolled-back requests.
export async function writeAudit(entry: Audit, status: number) {
  try {
    const dir = process.env.SHALLER_AUDIT_DIR || join(homedir(), '.local', 'state', 'shaller', 'audit');
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const directory = await lstat(dir);
    if (!directory.isDirectory() || (directory.mode & 0o077)) throw new Error('Invalid audit directory');

    const day = new Date(entry.time * 1000).toISOString().slice(0, 10);
    const flags = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK;
    const file = await open(join(dir, day + '.jsonl'), flags, 0o600);
    try {
      const info = await file.stat();
      if (!info.isFile() || (info.mode & 0o077)) throw new Error('Invalid audit file');
      await file.appendFile(JSON.stringify({ ...entry, status }) + '\n');
    } finally {
      await file.close();
    }
  } catch {
    // The transaction has already finished. Do not change its response or leak the entry.
    log({ event: 'audit.write_failed' });
  }
}
