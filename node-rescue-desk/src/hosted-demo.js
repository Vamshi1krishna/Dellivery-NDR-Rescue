import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createDesk } from './server.js';
import { localRequestGuard } from './local-rate.js';

const MAX_STATE = 1024 * 1024;
const derive = (key, label) => createHmac('sha256', key).update(label).digest();

function seal(snapshot, key) {
  const compressed = gzipSync(snapshot);
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(compressed), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url');
}

function open(token, key) {
  if (typeof token !== 'string' || token.length > MAX_STATE) throw new Error('Invalid session');
  const bytes = Buffer.from(token, 'base64url');
  if (bytes.length < 29) throw new Error('Invalid session');
  const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  cipher.setAuthTag(bytes.subarray(12, 28));
  return gunzipSync(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]), { maxOutputLength: MAX_STATE });
}

async function readEnvelope(req) {
  if (req.body !== undefined) {
    const raw = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
    if (Buffer.byteLength(raw) > MAX_STATE) throw new Error('Invalid request');
    return JSON.parse(raw);
  }
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_STATE) throw new Error('Invalid request');
    chunks.push(Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function captureResponse() {
  return {
    status: 200, headersSent: false, chunks: [],
    setHeader() {},
    writeHead(status) { this.status = status; this.headersSent = true; },
    end(chunk) { if (chunk) this.chunks.push(Buffer.from(chunk)); this.headersSent = true; }
  };
}

// Each browser carries an authenticated, encrypted snapshot of synthetic state.
// No real TMS credentials, outbound messages, model calls or persistent customer data are used.
export function hostedDemoHandler(secret) {
  if (!/^[a-f\d]{64}$/i.test(secret || '')) throw new Error('A 32-byte demo key is required');
  const root = Buffer.from(secret, 'hex');
  const stateKey = derive(root, 'demo-state-v1'), dataKey = derive(root, 'demo-data-v1').toString('hex');
  const guard=localRequestGuard({limit:120,trustForwarded:process.env.VERCEL==='1'});
  return async function handler(req, res) {
    const reply = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff' });
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'POST') return reply(405, { error: 'POST required' });
    const limited=await guard(req);
    if (limited) return reply(limited.status,{error:'Too many requests. Please retry later.'});
    if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json'))
      return reply(415, { error: 'JSON required' });
    if (req.headers.origin) {
      try {
        if (new URL(req.headers.origin).host !== req.headers.host) return reply(403, { error: 'Invalid origin' });
      } catch { return reply(403, { error: 'Invalid origin' }); }
    }
    let desk;
    try {
      const envelope = await readEnvelope(req);
      const { path, method = 'GET', body, state } = envelope;
      if (typeof path !== 'string' || path.length > 1000 || !['GET', 'POST'].includes(method))
        return reply(400, { error: 'Invalid request' });
      const url = new URL(path, 'http://localhost');
      if (url.origin !== 'http://localhost' || !/^\/api\/(ops\/|chat\/)/.test(url.pathname))
        return reply(404, { error: 'Not found' });
      const snapshot = state ? open(state, stateKey) : null;
      desk = await createDesk({ memory: true, snapshot, dataKey, demoOnly: true });
      await desk.service.tick();
      const raw = body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body));
      const request = Readable.from(raw.length ? [raw] : []);
      request.url = url.pathname + url.search;
      request.method = method;
      request.headers = { host: 'localhost' };
      request.socket = { remoteAddress: '127.0.0.1' };
      const response = captureResponse();
      await desk.handle(request, response);
      const serialized = desk.store.db.serialize();
      if (serialized.length > MAX_STATE) return reply(413, { error: 'Demo session is full. Reset the demo.' });
      const result = Buffer.concat(response.chunks).toString('utf8');
      return reply(200, { status: response.status, result, state: seal(serialized, stateKey) });
    } catch {
      return reply(400, { error: 'Invalid or expired demo session. Reset the demo and try again.' });
    } finally {
      if (desk) desk.store.close();
    }
  };
}
