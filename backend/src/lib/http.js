import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

export class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
export const fail = (status, code, message, details) => { throw new HttpError(status, code, message, details); };
export const notFound = what => fail(404, 'not_found', `${what} no existe o no tienes acceso.`);

export const KEEP_OPEN = Symbol('keep-open');
export const raw = (body, contentType, filename) => ({ [RAW]: true, body, contentType, filename });
const RAW = Symbol('raw');

/** Router mínimo con parámetros (:id), opciones por ruta (auth, perm) y respuestas JSON. */
export class Router {
  constructor() { this.routes = []; this.middleware = []; }
  use(fn) { this.middleware.push(fn); }
  add(method, pattern, opts, handler) {
    if (typeof opts === 'function') { handler = opts; opts = {}; }
    const keys = [];
    const rx = new RegExp('^' + pattern.replace(/\/:([a-zA-Z]+)/g, (_, k) => { keys.push(k); return '/([^/]+)'; }) + '/?$');
    this.routes.push({ method, rx, keys, opts, handler, pattern });
  }
  get(p, o, h) { this.add('GET', p, o, h); }
  post(p, o, h) { this.add('POST', p, o, h); }
  put(p, o, h) { this.add('PUT', p, o, h); }
  patch(p, o, h) { this.add('PATCH', p, o, h); }
  delete(p, o, h) { this.add('DELETE', p, o, h); }
  match(method, pathname) {
    let pathMatch = false;
    for (const r of this.routes) {
      const m = r.rx.exec(pathname);
      if (!m) continue;
      pathMatch = true;
      if (r.method !== method) continue;
      const params = {};
      r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
      return { route: r, params };
    }
    return pathMatch ? 'method' : null;
  }
}

function readBody(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(new HttpError(413, 'payload_too_large', 'El cuerpo de la petición supera 1 MB.')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function setCors(req, res) {
  const origin = req.headers.origin;
  const allow = config.corsOrigins.includes('*') ? (origin || '*') : (config.corsOrigins.includes(origin) ? origin : null);
  if (allow) {
    res.setHeader('Access-Control-Allow-Origin', allow);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Idempotency-Key, X-Promoter-Token, X-Order-Token');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
  }
}

function send(res, status, body) {
  if (res.headersSent) return;
  res.statusCode = status;
  if (body === undefined || status === 204) { res.end(); return; }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.json': 'application/json', '.ico': 'image/x-icon', '.webp': 'image/webp' };
// Solo se publican index.html y la carpeta diseno/ (vendor y js); nada de backend/ ni de los datos.
function serveStatic(req, res, pathname) {
  const base = path.resolve(config.frontendDir);
  let rel;
  try { rel = pathname === '/' ? '/index.html' : decodeURIComponent(pathname); } catch { return false; }
  if (rel !== '/index.html' && !rel.startsWith('/diseno/')) return false;
  const file = path.resolve(base, '.' + rel);
  if (!file.startsWith(base + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return false;
  res.setHeader('Content-Type', MIME[path.extname(file)] || 'application/octet-stream');
  fs.createReadStream(file).pipe(res);
  return true;
}

export function createHandler(router, { prefix = '/api' } = {}) {
  return async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    setCors(req, res);
    if (req.method === 'OPTIONS') { res.statusCode = 204; res.end(); return; }
    const url = new URL(req.url, 'http://localhost');
    if (!url.pathname.startsWith(prefix)) {
      if (req.method === 'GET' && serveStatic(req, res, url.pathname)) return;
      return send(res, 404, { error: { code: 'not_found', message: 'Ruta no encontrada.' } });
    }
    const pathname = url.pathname.slice(prefix.length) || '/';
    const found = router.match(req.method, pathname);
    if (!found) return send(res, 404, { error: { code: 'not_found', message: 'Ruta no encontrada.' } });
    if (found === 'method') return send(res, 405, { error: { code: 'method_not_allowed', message: 'Método no permitido en esta ruta.' } });
    const ctx = {
      req, res, params: found.params, route: found.route, query: Object.fromEntries(url.searchParams),
      ip: (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress,
      body: {}, rawBody: Buffer.alloc(0),
    };
    try {
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
        ctx.rawBody = await readBody(req);
        if (ctx.rawBody.length) {
          try { ctx.body = JSON.parse(ctx.rawBody.toString('utf8')); }
          catch { throw new HttpError(400, 'invalid_json', 'El cuerpo no es JSON válido.'); }
        }
      }
      for (const mw of router.middleware) await mw(ctx);
      const out = await found.route.handler(ctx);
      if (out === KEEP_OPEN) return;
      if (out && out[RAW]) {
        res.statusCode = 200;
        res.setHeader('Content-Type', out.contentType);
        if (out.filename) res.setHeader('Content-Disposition', `attachment; filename="${out.filename}"`);
        res.end(out.body);
        return;
      }
      if (out && out.__status) return send(res, out.__status, out.body);
      send(res, out === undefined ? 204 : 200, out);
    } catch (e) {
      if (e instanceof HttpError) return send(res, e.status, { error: { code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) } });
      if (String(e.message).includes('CHECK constraint failed')) {
        return send(res, 409, { error: { code: 'conflict', message: 'La operación dejaría el inventario o los cupos en un estado inválido. Intenta de nuevo.' } });
      }
      console.error('[error]', req.method, req.url, e);
      send(res, 500, { error: { code: 'internal', message: 'Error interno. Ya quedó registrado.' } });
    }
  };
}

export const created = body => ({ __status: 201, body });
