// Servidor do serviço onion: serve o build Angular (dist/front/browser) com
// fallback SPA e faz proxy de /api para o backend Spring em 127.0.0.1:8080.
// Mesma origem => API_URL: '' do environment.tor.ts funciona sem CORS.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', 'tv-frontend', 'dist', 'front', 'browser');
const PORT = 8090;
const UP = { host: '127.0.0.1', port: 8080 };

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.ttf': 'font/ttf', '.otf': 'font/otf', '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4',
};

function proxy(req, res) {
  const upReq = http.request(
    {
      host: UP.host,
      port: UP.port,
      method: req.method,
      path: req.url,
      headers: { ...req.headers, host: `${UP.host}:${UP.port}` },
    },
    (upRes) => {
      res.writeHead(upRes.statusCode ?? 502, upRes.headers);
      upRes.pipe(res);
    },
  );
  upReq.on('error', (err) => {
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(`backend indisponivel: ${err.message}`);
  });
  req.pipe(upReq);
}

function serveStatic(pathname, req, res) {
  let file;
  try {
    file = path.normalize(path.join(ROOT, decodeURIComponent(pathname)));
  } catch {
    res.writeHead(400).end();
    return;
  }
  if (!file.startsWith(ROOT)) {
    res.writeHead(403).end();
    return;
  }
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!fs.existsSync(file)) {
    if (path.extname(file)) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('404');
      return;
    }
    file = path.join(ROOT, 'index.html'); // fallback SPA
  }
  const ext = path.extname(file).toLowerCase();
  const headers = {
    'content-type': MIME[ext] ?? 'application/octet-stream',
    'cache-control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
  };
  const stat = fs.statSync(file);
  headers['content-length'] = stat.size;
  if (req.method === 'HEAD') {
    res.writeHead(200, headers).end();
    return;
  }
  res.writeHead(200, headers);
  fs.createReadStream(file).pipe(res);
}

http
  .createServer((req, res) => {
    const pathname = (req.url ?? '/').split('?')[0];
    if (pathname === '/api' || pathname.startsWith('/api/')) return proxy(req, res);
    return serveStatic(pathname, req, res);
  })
  .listen(PORT, '127.0.0.1', () => {
    console.log(`servindo ${ROOT} em http://127.0.0.1:${PORT} (proxy /api -> ${UP.port})`);
  });
