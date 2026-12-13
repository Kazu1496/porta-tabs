// Only a loopback test page; use two new profiles and no personal browser data.
const { launch, candidates } = require('../desktop/profiles');
const { mkdtempSync, existsSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const exe = candidates('chrome').find(existsSync) || candidates('edge').find(existsSync);
const root = mkdtempSync(join(tmpdir(), 'porta-browser-'));
const active = [];
const results = new Map();
const server = http.createServer((req, res) => {
  const key = req.url.slice(1);
  if (['alice', 'bob', 'again'].includes(key)) {
    results.set(key, req.headers.cookie || '');
    if (key !== 'again') res.setHeader('Set-Cookie', 'account=' + key + '; SameSite=Lax; Path=/');
  }
  res.end('Porta test');
});
async function visit(profile, key) {
  const child = await launch(
    exe,
    join(root, profile),
    'http://127.0.0.1:' + server.address().port + '/' + key,
  );
  active.push(child);
  // A cold browser profile on hosted Windows can take more than 15 seconds.
  const deadline = Date.now() + 30_000;
  while (!results.has(key) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(results.has(key), `No response for ${key} within 30s (exit: ${child.exitCode ?? 'running'})`);
}
(async () => {
  try {
    assert.ok(exe, 'Chrome or Edge required');
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    await visit('A', 'alice');
    await visit('B', 'bob');
    await visit('A', 'again');
    assert.equal(results.get('alice'), '');
    assert.equal(results.get('bob'), '');
    assert.equal(results.get('again'), 'account=alice');
    console.log('Browser cookie isolation and reuse passed');
  } finally {
    server.close();
    server.closeAllConnections();
    for (const child of active) if (child.exitCode === null && !child.signalCode) child.kill();
    await new Promise((r) => setTimeout(r, 1200));
    rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
