// Interactive, loopback-only test. No browser automation, persistent DB or vault API.
const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { join } = require('node:path');
const { execFile } = require('node:child_process');
const { relyingParty } = require('./rp.cjs');

// Only A can confirm that its original cookie survived the write in B.
// A missing or blocked cookie must never appear as successful isolation.
function isolationResult({ sawA, savedB }, view, cookie) {
  if (sawA || (view === 'a' && cookie === 'b')) return 'shared';
  if (!savedB || !cookie) return 'unknown';
  if (view === 'b') return 'return-to-a';
  return view === 'a' && cookie === 'a' ? 'isolated' : 'unknown';
}

async function start({ paired = false } = {}) {
  const token = randomBytes(12).toString('hex');
  const name = 'porta_' + token;
  const files = {
    '/a': ['text/html', 'index.html'],
    '/b': ['text/html', 'index.html'],
    '/client.js': ['text/javascript', 'client.js'],
    '/style.css': ['text/css', 'style.css'],
  };
  let origin,
    rp,
    hint,
    verified,
    busy = false;
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const reject = (status) => res.writeHead(status).end();
    if ('http://' + req.headers.host !== origin) return reject(403);
    if (req.method === 'GET' && Object.hasOwn(files, req.url)) {
      const [type, file] = files[req.url];
      res.setHeader('Content-Type', type + '; charset=utf-8');
      return res.end(readFileSync(join(__dirname, file)));
    }
    if (
      req.method !== 'POST' ||
      req.headers.origin !== origin ||
      req.headers['content-type'] !== 'application/json' ||
      req.headers['x-porta'] !== 'lab'
    )
      return reject(403);
    let locked = false;
    try {
      let data = '';
      for await (const chunk of req) {
        data += chunk;
        if (data.length > 65536) return reject(413);
      }
      const body = JSON.parse(data);
      const send = (value) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(value));
      };
      const cookie = (req.headers.cookie || '')
        .split(/;\s*/)
        .find((c) => c.startsWith(name + '='))
        ?.split('=')[1];
      const mark = (id) =>
        res.setHeader(
          'Set-Cookie',
          name + '=' + id + '; Path=/; Max-Age=900; HttpOnly; SameSite=Strict',
        );
      if (req.url === '/status') {
        if (verified && body.view === 'b' && cookie === 'b') verified.savedB = true;
        return send({
          account: rp.account,
          registered: rp.registered,
          paired,
          cookie: cookie || null,
          hint,
          isolation: verified && isolationResult(verified, body.view, cookie),
        });
      }
      if (busy || verified) return reject(409);
      locked = busy = true;
      switch (req.url) {
        case '/register-options':
          return send(await rp.registration());
        case '/register': {
          const result = await rp.register(body);
          hint = result.hint;
          mark('a');
          return send(result);
        }
        case '/auth-options':
          return send(await rp.authentication());
        case '/authenticate': {
          const result = await rp.authenticate(body);
          verified = { sawA: cookie === 'a', savedB: false };
          mark('b');
          return send({ ...result, sawA: verified.sawA });
        }
        default:
          return reject(404);
      }
    } catch {
      return reject(400);
    } finally {
      if (locked) busy = false;
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = 'http://localhost:' + server.address().port;
  rp = relyingParty(origin);
  return { server, origin };
}

if (require.main === module)
  start().then(({ origin, server }) => {
    console.log('Porta | Test only • localhost\nA   ' + origin + '/a\nB   ' + origin + '/b');
    console.log(
      'Chromium lab: --porta-lab-port=' +
        server.address().port +
        ' ' +
        origin +
        '/a ' +
        origin +
        '/b',
    );
    console.log('Close this window or press Ctrl+C to end. Auto-stop in 15 minutes.');
    if (process.argv.includes('--open')) {
      const error = (err) => {
        if (err) console.log('Open the A URL above in your test browser.');
      };
      if (process.platform === 'win32')
        execFile('rundll32.exe', ['url.dll,FileProtocolHandler', origin + '/a'], error);
      if (process.platform === 'darwin') execFile('open', [origin + '/a'], error);
    }
    setTimeout(() => {
      server.close();
      server.closeAllConnections();
    }, 900000).unref();
  });
module.exports = { start, isolationResult };
