'use strict';
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { ENTRY } = require('./portal.cjs');

const ARTIFACTS = path.join(__dirname, '..', 'artifacts');
const SNAPSHOT = path.join(__dirname, '..', 'scripts', 'observer_snapshot.js');

async function startObserver(activePage, { directory = ARTIFACTS, portalOrigin = new URL(ENTRY).origin } = {}) {
  const expression = await fs.readFile(SNAPSHOT, 'utf8');
  const token = randomBytes(32).toString('hex');
  const metadata = path.join(directory, `observer-${process.pid}.json`);
  let sampling = false;
  const server = http.createServer(async (req, res) => {
    const capture = req.url === '/snapshot?capture=1';
    if (req.method !== 'GET' || (!capture && req.url !== '/snapshot') || req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(404).end();
      return;
    }
    if (sampling) { res.writeHead(503).end(); return; }
    sampling = true;
    try {
      const sample = {};
      const page = activePage();
      const url = page.url();
      const { protocol, hostname, origin } = new URL(url);
      if (!page.isClosed() && (origin === portalOrigin || (protocol === 'https:' && (hostname === 'clave.gob.es' || hostname.endsWith('.clave.gob.es'))))) {
        // Check the origin inside the evaluation too, in case the tab has just navigated.
        const state = await page.evaluate(`location.origin === ${JSON.stringify(origin)} ? (${expression}) : null`);
        if (state && page.url() === url && activePage() === page) {
          sample.state = state;
          sample.host = hostname;
          const blocked = ['rejected', 'temporary', 'expired', 'captcha', 'applicantForm', 'requestButton', 'entry'];
          if (capture && origin === portalOrigin && state.candidate && !blocked.some(key => state[key])) {
            const image = await page.screenshot({ type: 'png', timeout: 5000 }).catch(() => null);
            if (image && page.url() === url && activePage() === page) sample.png = image.toString('base64');
          }
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(sample));
    } catch { res.writeHead(503).end(); }
    finally { sampling = false; }
  });
  async function closeServer() {
    if (!server.listening) return;
    await new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    });
  }
  try {
    await fs.mkdir(directory, { recursive: true });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    await fs.writeFile(metadata, JSON.stringify({ port: server.address().port, token }), { mode: 0o600 });
  } catch {
    await closeServer();
    throw new Error('No se pudo iniciar el observador local.');
  }
  return {
    async close() {
      await closeServer();
      await fs.unlink(metadata).catch(() => {});
    },
  };
}

module.exports = { startObserver };
