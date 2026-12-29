import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { once } from 'node:events';
import next from 'next';
import { randomUUID } from 'node:crypto';
import { diagnostic } from './src/server/diagnostics.ts';
import { latest, status } from './src/server/db/migrate.ts';
import { runJobs } from './src/server/jobs/index.ts';

export function schedule(job) {
  let running = false;
  async function tick() {
    if (running) return;
    running = true;
    try {
      await job();
    } catch (error) {
      console.error(JSON.stringify({ ...diagnostic(error), job: 'scheduled', result: 'failed' }));
    } finally {
      running = false;
    }
  }
  void tick();
  const timer = setInterval(tick, 60_000);
  return () => clearInterval(timer);
}

async function checkReady() {
  await status('ready');
  process.env.SHALLER_SCHEMA_VERSION = latest;
}

async function health(path, res, probe) {
  const requestId = randomUUID();
  res.setHeader('X-Request-Id', requestId);
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  if (path === '/api/health/live') return res.end('{"status":"live"}');
  try {
    await probe();
    res.end('{"status":"ready"}');
  } catch (error) {
    console.error(JSON.stringify({ ...diagnostic(error), requestId, method: 'GET', path, status: 503 }));
    res.statusCode = 503;
    res.end('{"status":"unavailable"}');
  }
}

export function requestHandler(handle, trustedProxyIp, probe = checkReady) {
  return (req, res) => {
    const peer = req.socket.remoteAddress;
    const fromProxy = trustedProxyIp && (peer === trustedProxyIp || peer === '::ffff:' + trustedProxyIp);
    const realIp = req.headers['x-real-ip'];
    for (const key of Object.keys(req.headers)) {
      if (key === 'forwarded' || key.startsWith('x-forwarded-') || key === 'x-real-ip') {
        delete req.headers[key];
      }
    }
    req.headers['x-shaller-ip'] = fromProxy && isIP(realIp) ? realIp : peer;
    res.setHeader('Referrer-Policy', 'no-referrer');
    const path = req.url?.split('?', 1)[0];
    if (req.method === 'GET' && (path === '/api/health/live' || path === '/api/health/ready')) {
      return health(path, res, probe);
    }
    return handle(req, res);
  };
}

if (import.meta.main) {
  const { PORT = '31765', TRUSTED_PROXY_IP } = process.env;
  const app = next({ dev: false, dir: import.meta.dirname });
  await app.prepare();
  const server = createServer(requestHandler(app.getRequestHandler(), TRUSTED_PROXY_IP));
  server.listen(Number(PORT));
  await once(server, 'listening');
  server.once('close', schedule(async () => {
    await checkReady();
    await runJobs();
  }));
}
