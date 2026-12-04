'use strict';
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const path = require('node:path');
const fs = require('node:fs');
const { chromium, firefox } = require('playwright');

const BROWSER_MODES = Object.freeze(['firefox', 'chrome', 'seleniumbase', 'firefox-bidi', 'camofox']);
const FIREFOX_PREFS = { 'security.enterprise_roots.enabled': true };

function certificateOptions(env = process.env) {
  const origin = 'https://pasarela-ident.clave.gob.es';
  const certPath = env.CITA_CERT_PEM || path.join(__dirname, '..', 'cert.pem');
  const keyPath = env.CITA_KEY_PEM || path.join(__dirname, '..', 'key.pem');
  const passFile = env.CITA_CERT_PASS_FILE || path.join(__dirname, '..', '.p12pass');
  try {
    const key = fs.readFileSync(keyPath, 'utf8');
    if (!/ENCRYPTED PRIVATE KEY|Proc-Type:\s*4,ENCRYPTED/.test(key)) throw new Error();
    const cert = fs.readFileSync(certPath, 'utf8');
    if (!/BEGIN CERTIFICATE/.test(cert)) throw new Error();
    const passphrase = fs.readFileSync(passFile, 'utf8').replace(/^\uFEFF/, '').replace(/[\r\n]+$/, '');
    if (!passphrase) throw new Error();
    return { clientCertificates: [{ origin, certPath, keyPath, passphrase }] };
  } catch { throw new Error('Certificado no disponible: revisa las tres rutas locales y la clave cifrada.'); }
}

function helperEnvironment(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !key.toUpperCase().startsWith('CITA_')));
}

function startBridge({ python, script, timeout = 60_000 } = {}) {
  const localPython = path.join(__dirname, '..', '.venv', 'Scripts', 'python.exe');
  const env = helperEnvironment();
  const child = spawn(python || process.env.CITA_PYTHON || (fs.existsSync(localPython) ? localPython : 'python'),
    ['-u', script || path.join(__dirname, '..', 'scripts', 'seleniumbase_bridge.py')],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], env: { ...env, PYTHONIOENCODING: 'utf-8' } });
  let nextId = 0;
  const pending = new Map();
  let resolveReady, rejectReady;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  const timer = setTimeout(() => rejectReady(new Error('Tiempo de inicio de SeleniumBase agotado.')), timeout);
  const lines = createInterface({ input: child.stdout });
  lines.on('line', line => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.event === 'ready') {
      try {
        const endpoint = new URL(message.endpoint);
        if (!['http:', 'ws:'].includes(endpoint.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname)) throw new Error();
        clearTimeout(timer); resolveReady(message.endpoint);
      } catch { rejectReady(new Error('Endpoint CDP local inválido.')); }
    } else if (message.event === 'error') {
      clearTimeout(timer); rejectReady(new Error('No se pudo iniciar SeleniumBase. Comprueba el entorno virtual.'));
    } else if (pending.has(message.id)) {
      const { resolve, reject, timer: requestTimer } = pending.get(message.id);
      pending.delete(message.id); clearTimeout(requestTimer);
      message.ok ? resolve() : reject(new Error('El manejador de CAPTCHA no pudo continuar.'));
    }
  });
  const fail = () => {
    clearTimeout(timer); rejectReady(new Error('El proceso SeleniumBase terminó.'));
    for (const p of pending.values()) { clearTimeout(p.timer); p.reject(new Error('El proceso SeleniumBase terminó.')); }
    pending.clear();
  };
  child.on('error', fail); child.on('exit', fail);
  child.stdin.on('error', () => {});
  return {
    ready,
    request(command, targetId, timeoutMs = 60_000) {
      return new Promise((resolve, reject) => {
        const id = ++nextId;
        const timer = setTimeout(() => { pending.delete(id); reject(new Error('CAPTCHA: tiempo agotado.')); }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        child.stdin.write(JSON.stringify({ id, command, targetId }) + '\n');
      });
    },
    async close() {
      clearTimeout(timer);
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.stdin.end(JSON.stringify({ command: 'quit' }) + '\n');
      await new Promise(resolve => {
        const timer = setTimeout(() => { child.kill(); resolve(); }, 5000);
        child.once('exit', () => { clearTimeout(timer); resolve(); });
      });
      lines.close();
    },
  };
}

function startCamofoxBridge({ python, script, timeout = 120_000 } = {}) {
  const localPython = path.join(__dirname, '..', '.venv', 'Scripts', 'python.exe');
  const env = helperEnvironment();
  const child = spawn(python || process.env.CITA_PYTHON || (fs.existsSync(localPython) ? localPython : 'python'),
    ['-u', script || path.join(__dirname, '..', 'scripts', 'camofox_bridge.py')],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], env: { ...env, PYTHONIOENCODING: 'utf-8' } });
  let resolveReady, rejectReady;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  const timer = setTimeout(() => rejectReady(new Error('Tiempo de inicio de CamoFox agotado.')), timeout);
  const lines = createInterface({ input: child.stdout });
  lines.on('line', line => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.event === 'ready') {
      try {
        const endpoint = new URL(message.endpoint);
        if (endpoint.protocol !== 'ws:' || !['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname)) throw new Error();
        clearTimeout(timer); resolveReady({ endpoint: message.endpoint, noViewport: Boolean(message.noViewport) });
      } catch { rejectReady(new Error('Endpoint local de CamoFox inválido.')); }
    } else if (message.event === 'error') {
      clearTimeout(timer); rejectReady(new Error('No se pudo iniciar CamoFox. Comprueba el entorno virtual.'));
    }
  });
  const fail = () => {
    clearTimeout(timer); rejectReady(new Error('El proceso CamoFox terminó.'));
  };
  child.on('error', fail); child.on('exit', fail);
  child.stdin.on('error', () => {});
  return {
    ready,
    async close() {
      clearTimeout(timer);
      if (child.exitCode !== null || child.signalCode !== null) { lines.close(); return; }
      child.stdin.end(JSON.stringify({ command: 'quit' }) + '\n');
      await new Promise(resolve => {
        const stopTimer = setTimeout(() => { child.kill(); resolve(); }, 10_000);
        child.once('exit', () => { clearTimeout(stopTimer); resolve(); });
      });
      lines.close();
    },
  };
}

async function launchSession(mode, contextOptions = {}, { firefoxProfile } = {}) {
  if (!BROWSER_MODES.includes(mode)) throw new Error('Navegador inválido.');
  let bridge, browser, context;
  try {
    if (mode === 'seleniumbase') {
      bridge = startBridge();
      browser = await chromium.connectOverCDP(await bridge.ready, { timeout: 30_000 });
      context = contextOptions.clientCertificates ? await browser.newContext(contextOptions) : browser.contexts()[0];
      if (!context) throw new Error();
    } else if (mode === 'camofox') {
      const { firefox: camofoxFirefox } = require('playwright-core-camofox');
      bridge = startCamofoxBridge();
      const { endpoint, noViewport } = await bridge.ready;
      browser = await camofoxFirefox.connect(endpoint, { timeout: 30_000 });
      context = await browser.newContext({ ...contextOptions, ...(noViewport ? { viewport: null } : {}) });
    } else if (mode === 'chrome') {
      browser = await chromium.launch({ channel: 'chrome', headless: false });
      context = await browser.newContext(contextOptions);
    } else if (mode === 'firefox-bidi') {
      const profile = contextOptions.clientCertificates ? 'firefox-bidi-certificado' : 'firefox-bidi';
      context = await firefox.launchPersistentContext(firefoxProfile ?? path.join(__dirname, '..', 'profiles', profile), {
        ...contextOptions, channel: 'moz-firefox', executablePath: process.env.CITA_FIREFOX_EXE || undefined,
        args: ['--no-remote'], headless: false, viewport: null, env: helperEnvironment(), firefoxUserPrefs: FIREFOX_PREFS,
      });
      browser = context.browser();
    } else {
      browser = await firefox.launch({ headless: false, firefoxUserPrefs: FIREFOX_PREFS });
      context = await browser.newContext(contextOptions);
    }
    const reuseInitialPage = mode === 'firefox-bidi' || (mode === 'seleniumbase' && !contextOptions.clientCertificates);
    const page = reuseInitialPage
      ? context.pages()[0] || await context.newPage() : await context.newPage();
    const close = async () => {
      if (mode === 'firefox-bidi') await context.close().catch(() => {});
      else {
        if (mode === 'camofox') await context.close().catch(() => {});
        await browser.close().catch(() => {});
      }
      if (bridge) await bridge.close();
    };
    page.setDefaultTimeout(30_000);
    return {
      browser, context, page,
      async solveChallenge() {
        if (mode !== 'seleniumbase' || !bridge?.request) return false;
        let cdp;
        try {
          cdp = await context.newCDPSession(page);
          const { targetInfo } = await cdp.send('Target.getTargetInfo');
          await page.bringToFront();
          await bridge.request('challenge', targetInfo.targetId);
          return true; // Caller must verify the page, not trust this return value.
        } catch { return false; }
        finally { if (cdp) await cdp.detach().catch(() => {}); }
      },
      close,
    };
  } catch {
    if (mode === 'firefox-bidi' && context) await context.close().catch(() => {});
    else {
      if (mode === 'camofox' && context) await context.close().catch(() => {});
      if (browser) await browser.close().catch(() => {});
    }
    if (bridge) await bridge.close();
    throw new Error(`No se pudo crear la sesión ${mode}${contextOptions.clientCertificates ? ' con certificado' : ''}. No se ha cambiado de autenticación.`);
  }
}
module.exports = { BROWSER_MODES, certificateOptions, helperEnvironment, startBridge, startCamofoxBridge, launchSession };
