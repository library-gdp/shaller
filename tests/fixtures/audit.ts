import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';

// Each test process must write to its own store, even when a real directory is configured.
const previous = process.env.SHALLER_AUDIT_DIR;
export const auditDir = mkdtempSync(join(tmpdir(), 'shaller-audit-'));
process.env.SHALLER_AUDIT_DIR = auditDir;
after(() => {
  if (previous === undefined) delete process.env.SHALLER_AUDIT_DIR;
  else process.env.SHALLER_AUDIT_DIR = previous;
  rmSync(auditDir, { recursive: true, force: true });
});
