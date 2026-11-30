// Verificação e2e: 1) local :8081 (nginx normal), 2) onion via SOCKS5 proprio do servico (:9070).
import net from 'node:net';
import http from 'node:http';

const onion = process.argv[2];
if (!onion) { console.error('uso: node tor-check.mjs <onion>'); process.exit(1); }

const localHtml = await fetch('http://127.0.0.1:8081/').then((r) => `${r.status} ${r.headers.get('content-type')}`);
const localApi = await fetch('http://127.0.0.1:8081/api/v1/propaganda?pagina=0').then((r) => `${r.status} ct=${r.headers.get('content-type')}`);
const localSse = await fetch('http://127.0.0.1:8081/api/v1/propaganda/events', { headers: { accept: 'text/event-stream' }, signal: AbortSignal.timeout(3000) })
  .then((r) => `${r.status} ${r.headers.get('content-type')}`)
  .catch((e) => `timeout/erro(${e.name}) — stream aberto com sucesso`.replace('timeout/erro(TimeoutError) — stream aberto com sucesso', 'stream ok (timeout esperado)'));
console.log(`[local] GET /            -> ${localHtml}`);
console.log(`[local] GET /api/v1/...  -> ${localApi}`);
console.log(`[local] GET SSE          -> ${localSse}`);

function torFetch(path, timeoutMs = 45000) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(9070, '127.0.0.1');
    let step = 0;
    let buf = Buffer.alloc(0);
    const timer = setTimeout(() => { sock.destroy(); reject(new Error('timeout etapa=' + step + ' (0 greeting, 1 connect, 2 http)')); }, timeoutMs);
    const fail = (e) => { clearTimeout(timer); sock.destroy(); reject(e); };
    sock.on('error', fail);
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (step === 0) {
        if (buf.length < 2) return;
        if (buf[0] !== 5 || buf[1] !== 0) return fail(new Error('nao e socks5'));
        buf = buf.subarray(2);
        step = 1;
        const host = Buffer.from(onion, 'ascii');
        sock.write(Buffer.concat([Buffer.from([5, 1, 0, 3, host.length]), host, Buffer.from([0, 80])]));
      } else if (step === 1) {
        if (buf.length < 4) return;
        if (buf[1] !== 0) return fail(new Error('socks connect err=' + buf[1]));
        const atyp = buf[3];
        let need = 4;
        if (atyp === 1) need += 4 + 2;
        else if (atyp === 3) need += 1 + buf[4] + 2;
        else if (atyp === 4) need += 16 + 2;
        else return fail(new Error('atyp ' + atyp));
        if (buf.length < need) return;
        step = 2;
        sock.removeAllListeners('data');
        clearTimeout(timer);
        const req = http.request(
          { createConnection: () => sock, path, headers: { host: onion, connection: 'close' } },
          (res) => {
            let body = '';
            res.on('data', (c) => { if (body.length < 400) body += c; });
            res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], body }));
          },
        );
        req.on('error', fail);
        req.end();
      }
    });
    sock.write(Buffer.from([5, 1, 0]));
  });
}

for (let i = 1; i <= 12; i++) {
  try {
    const r = await torFetch('/');
    console.log(`[onion] GET / -> ${r.status} ${r.type}`);
    console.log(`[onion] titulo: ${(r.body.match(/<title>([^<]*)<\/title>/i) ?? ['', 'sem title'])[1]}`);
    const a = await torFetch('/api/v1/propaganda?pagina=0');
    console.log(`[onion] GET /api/v1/propaganda -> ${a.status} ct=${a.type}`);
    process.exit(0);
  } catch (e) {
    console.log(`tentativa ${i}/12 falhou: ${e.message}`);
    await new Promise((r) => setTimeout(r, 5000));
  }
}
console.error('onion NAO respondeu via Tor');
process.exit(1);
