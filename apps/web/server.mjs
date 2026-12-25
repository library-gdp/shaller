import { readFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import { once } from 'node:events';
import next from 'next';
import { runJobs } from './src/server/jobs/index.ts';

export function schedule(job) {
  let running = false;
  async function tick() {
    if (running) return;
    running = true;
    try {
      await job();
    } catch {
      // Avoid leaking credentials and data from failed queries.
      console.error('Scheduled work failed');
    } finally {
      running = false;
    }
  }
  void tick();
  const timer = setInterval(tick, 60_000);
  return () => clearInterval(timer);
}

export function directHandler(handle) {
  return (req, res) => {
    for (const key of Object.keys(req.headers)) {
      if (key === 'forwarded' || key.startsWith('x-forwarded-') || key === 'x-real-ip') {
        delete req.headers[key];
      }
    }
    req.headers['x-shaller-ip'] = req.socket.remoteAddress;
    res.setHeader('Referrer-Policy', 'no-referrer');
    return handle(req, res);
  };
}

if (import.meta.main) {
  const { TLS_CERT_PATH, TLS_KEY_PATH, PORT = '443' } = process.env;
  if (!TLS_CERT_PATH || !TLS_KEY_PATH) {
    throw new Error('Set TLS_CERT_PATH and TLS_KEY_PATH');
  }
  const [cert, key] = await Promise.all([readFile(TLS_CERT_PATH), readFile(TLS_KEY_PATH)]);
  const app = next({ dev: false, dir: import.meta.dirname });
  await app.prepare();
  const server = createServer({ cert, key }, directHandler(app.getRequestHandler()));
  server.listen(Number(PORT));
  await once(server, 'listening');
  server.once('close', schedule(runJobs));
}
