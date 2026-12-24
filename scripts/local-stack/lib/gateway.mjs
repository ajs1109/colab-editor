// The one address the app talks to. Plays the role of Supabase's API gateway: checks the
// API key, adds CORS headers and passes requests on to PostgREST, GoTrue, storage or realtime.
import http from 'node:http';
import { verify } from './jwt.mjs';
import { StorageError } from './storage.mjs';

// Opened from emails and OAuth redirects, so without an API key.
const OPEN_AUTH_PATHS = ['/verify', '/callback', '/authorize', '/.well-known/jwks.json'];
const HOP_BY_HOP = ['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'host'];

export function createGateway({ rest, auth, storage, realtime, mailbox, jwtSecret, reset, log }) {
  const json = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  const readBody = async (req) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    return Buffer.concat(chunks);
  };
  const readJson = async (req) => JSON.parse((await readBody(req)).toString('utf8') || '{}');

  const bearer = (req) => /^Bearer (.+)$/i.exec(req.headers.authorization ?? '')?.[1];

  function proxy(req, res, port, path) {
    const headers = { ...req.headers };
    for (const name of HOP_BY_HOP) delete headers[name];
    headers['x-forwarded-host'] = req.headers.host;
    headers['x-forwarded-proto'] = 'http';
    const upstream = http.request(
      { host: '127.0.0.1', port, path, method: req.method, headers },
      (answer) => {
        for (const [name, value] of Object.entries(answer.headers)) {
          if (!name.startsWith('access-control-') && !HOP_BY_HOP.includes(name)) res.setHeader(name, value);
        }
        res.writeHead(answer.statusCode);
        answer.pipe(res);
      }
    );
    upstream.on('error', (error) => {
      if (res.headersSent) return res.destroy();
      log(`gateway: ${req.method} ${path}: ${error.message}`);
      json(res, 502, { message: 'upstream service is not available' });
    });
    res.on('close', () => upstream.destroy());
    if (req.headers['content-length'] || req.headers['transfer-encoding']) req.pipe(upstream);
    else upstream.end();
  }

  async function handleStorage(req, res, path) {
    const segments = path.split('/').slice(1).map(decodeURIComponent);
    if (segments.shift() !== 'object') throw new StorageError(404, 'not_found', 'Route is not supported by the local stack');

    const send = ({ body, metadata }) => {
      res.writeHead(200, {
        'content-type': metadata.mimetype, 'content-length': body.length,
        'cache-control': metadata.cacheControl, etag: metadata.eTag,
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    const isRead = req.method === 'GET' || req.method === 'HEAD';
    if (isRead && segments[0] === 'public') {
      return send(await storage.download(segments[1], segments.slice(2).join('/'), null));
    }

    let claims;
    try {
      claims = verify(bearer(req), jwtSecret);
    } catch (error) {
      throw new StorageError(400, 'Unauthorized', error.message);
    }
    if (segments[0] === 'list' && req.method === 'POST') {
      return json(res, 200, await storage.list(segments[1], await readJson(req), claims));
    }
    const [bucketId, ...rest] = segments[0] === 'authenticated' ? segments.slice(1) : segments;
    const name = rest.join('/');
    if (req.method === 'DELETE') {
      const names = name ? [name] : (await readJson(req)).prefixes;
      const rows = await storage.remove(bucketId, names, claims);
      if (!name) return json(res, 200, rows);
      if (!rows.length) throw new StorageError(404, 'not_found', 'Object not found');
      return json(res, 200, { message: 'Successfully deleted' });
    }
    if (isRead) return send(await storage.download(bucketId, name, claims));
    if (req.method !== 'POST' && req.method !== 'PUT') throw new StorageError(405, 'Method not allowed', 'Method not allowed');

    let body = await readBody(req);
    let type = req.headers['content-type'] ?? 'application/octet-stream';
    let cacheControl = req.headers['cache-control'] ?? 'no-cache';
    if (type.startsWith('multipart/form-data')) {
      const form = await new Response(body, { headers: { 'content-type': type } }).formData();
      const file = [...form.values()].find((value) => typeof value !== 'string');
      if (!file) throw new StorageError(400, 'invalid_request', 'No file in the form');
      body = Buffer.from(await file.arrayBuffer());
      type = file.type || 'application/octet-stream';
      if (form.has('cacheControl')) cacheControl = `max-age=${form.get('cacheControl')}`;
    }
    const mode = req.method === 'PUT' ? 'update' : req.headers['x-upsert'] === 'true' ? 'upsert' : 'insert';
    json(res, 200, await storage.upload({ bucketId, name, body, type, cacheControl, claims, mode }));
  }

  async function handleRealtime(req, res, url, path) {
    const one = /^\/api\/broadcast\/([^/]+)\/events\/([^/]+)$/.exec(path);
    if (req.method !== 'POST' || (path !== '/api/broadcast' && !one)) return json(res, 404, { message: 'not found' });
    const claims = verify(bearer(req) ?? req.headers.apikey, jwtSecret);
    const messages = one
      ? [{
          topic: decodeURIComponent(one[1]),
          event: decodeURIComponent(one[2]),
          private: url.searchParams.get('private') === 'true',
          payload: req.headers['content-type'] === 'application/octet-stream' ? await readBody(req) : await readJson(req),
        }]
      : (await readJson(req)).messages;
    await realtime.broadcastOverHttp(messages, claims);
    res.writeHead(202).end();
  }

  /** Controls for tests; not part of Supabase. */
  async function handleLocal(req, res, url, path) {
    // Browsers can't send this header across origins without asking, and we never say yes.
    if (req.headers['x-local-stack'] !== '1') return json(res, 403, { message: 'send the header "x-local-stack: 1"' });
    const route = `${req.method} ${path}`;
    if (route === 'GET /health') return json(res, 200, { ok: true });
    if (route === 'GET /mail') {
      const { to, after, wait } = Object.fromEntries(url.searchParams);
      const mail = await mailbox.find(to ?? '', { after: Number(after) || 0, waitMs: Number(wait) || 0 });
      return mail ? json(res, 200, mail) : json(res, 404, { message: `no mail for ${to}` });
    }
    if (route === 'POST /reset') {
      await reset();
      return json(res, 200, { ok: true });
    }
    if (route === 'POST /realtime/faults') {
      const { accept, ...rule } = await readJson(req);
      if (accept !== undefined) realtime.accepting = !!accept;
      if (Object.keys(rule).length) realtime.faults.set(rule);
      return json(res, 200, { ok: true });
    }
    if (route === 'DELETE /realtime/faults') {
      const topic = url.searchParams.get('topic');
      realtime.faults.clear(topic);
      if (!topic) realtime.accepting = true;
      return json(res, 200, { ok: true });
    }
    if (route === 'POST /realtime/disconnect') {
      realtime.disconnect((await readJson(req)).topic);
      return json(res, 200, { ok: true });
    }
    json(res, 404, { message: 'not found' });
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://gateway');
    const [, service, rest1] = /^\/(rest\/v1|auth\/v1|storage\/v1|realtime\/v1|local)(\/.*|)$/.exec(url.pathname) ?? [];
    if (service === 'local') return handleLocal(req, res, url, rest1);

    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-expose-headers', '*, authorization, content-range, content-location, x-supabase-api-version');
    if (req.method === 'OPTIONS') {
      res.setHeader('access-control-allow-methods', 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS');
      res.setHeader('access-control-allow-headers', req.headers['access-control-request-headers'] ?? '*');
      return res.writeHead(200).end();
    }
    if (!service) return json(res, 404, { message: 'no Route matched with those values' });

    const isOpen =
      (service === 'auth/v1' && OPEN_AUTH_PATHS.includes(rest1)) ||
      (service === 'storage/v1' && rest1.startsWith('/object/public/'));
    if (!isOpen) {
      const key = req.headers.apikey ?? url.searchParams.get('apikey');
      try {
        verify(key, jwtSecret);
      } catch {
        return json(res, 401, { message: key ? 'Invalid API key' : 'No API key found in request' });
      }
      if (service !== 'auth/v1') req.headers.authorization ??= `Bearer ${key}`;
    }

    const target = (rest1 || '/') + url.search;
    if (service === 'rest/v1') return proxy(req, res, rest, target);
    if (service === 'auth/v1') return proxy(req, res, auth, target);
    if (service === 'storage/v1') return handleStorage(req, res, rest1);
    return handleRealtime(req, res, url, rest1);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      if (!(error instanceof StorageError)) log(`gateway: ${req.method} ${req.url}: ${error.stack}`);
      if (res.headersSent) return res.destroy();
      json(res, error.status ?? 400, error.body ?? { message: error.message });
    });
  });
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    const url = new URL(req.url, 'http://gateway');
    if (url.pathname === '/realtime/v1/websocket') realtime.handleUpgrade(req, socket, head, url);
    else socket.end('HTTP/1.1 404 Not Found\r\nconnection: close\r\n\r\n');
  });
  return server;
}
