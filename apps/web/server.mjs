import { createServer } from 'node:http';
import { isIP } from 'node:net';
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

export function requestHandler(handle, trustedProxyIp) {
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
  server.once('close', schedule(runJobs));
}
