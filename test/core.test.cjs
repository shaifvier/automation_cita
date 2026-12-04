'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { classify, codeOf, intervalMs, retryAfterMs, backoffDelay, cooldownDelay, jitterMs, stepJitterMs, assertAction, safeRecord, redact } = require('../lib/core.cjs');
const { options, runMonitor, readIdentity, officeQueue, holdForUser } = require('../cita-regreso.cjs');
const { notification, notify } = require('../lib/notify.cjs');
const { certificateOptions, helperEnvironment, startCamofoxBridge } = require('../lib/browser.cjs');
const { readContact, contactPlan } = require('../lib/contact.cjs');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');

const fixtures = [
  ['available office', { text: 'Selecciona Oficina: Cita previa', selectionStage: true, choices: [{ label: 'Oficina', usable: true }] }, 'posible disponibilidad'],
  ['calendar', { text: 'Selecciona una fecha', selectionStage: true, choices: [{ label: 'Fecha de cita', usable: true }] }, 'posible disponibilidad'],
  ['warning beside choices', { text: 'Selecciona Oficina: En este momento no hay citas disponibles', selectionStage: true, choices: [{ label: 'Oficina', usable: true }] }, 'posible disponibilidad'],
  ['disabled choices', { text: 'Selecciona Oficina', selectionStage: true, choices: [{ label: 'Oficina', usable: false }] }, 'revisión'],
  ['entry screen is not availability', { text: 'Selecciona Oficina', selectionStage: false, choices: [{ label: 'Oficina', usable: true }] }, 'revisión'],
  ['applicant is not an appointment control', { text: 'Selecciona Oficina', selectionStage: true, choices: [{ label: 'solicitante', usable: true }] }, 'revisión'],
  ['generic controls', { text: 'Selecciona Oficina', selectionStage: true, choices: [{ label: 'Idioma', usable: true }] }, 'revisión'],
  ['unrelated radio with warning', { text: 'En este momento no hay citas disponibles 0017', selectionStage: true, choices: [{ label: 'Tipo de documento', usable: true }] }, 'sin citas'],
  ['unknown final page', { text: 'Servicio diferente', selectionStage: true }, 'revisión'],
  ['0501', { text: 'En este momento no hay citas disponibles. 0501' }, 'sin citas'],
  ['captcha precedes availability', { text: 'Selecciona Oficina', challenge: true, selectionStage: true, choices: [{ label: 'Oficina', usable: true }] }, 'captcha'],
  ['captcha text', { text: 'Verifica que eres humano' }, 'captcha'],
  ['expired', { text: 'Su sesión ha caducado' }, 'sesión caducada'],
  ['rejection text', { text: 'The requested URL was rejected' }, 'rechazo'],
  ['429', { text: 'En este momento no hay citas disponibles', httpStatus: 429 }, 'rechazo'],
  ['403', { httpStatus: 403 }, 'rechazo'],
  ['503', { httpStatus: 503 }, 'fallo temporal'],
  ['HTTP 200 portal system error', { text: 'Se ha producido un error en el sistema, por favor inténtelo de nuevo. En el caso de que el error persista...', httpStatus: 200, selectionStage: true, choices: [{ label: 'Oficina', usable: true }] }, 'fallo temporal'],
  ['unrecognized validation error still needs review', { text: 'Error: revisa los datos del formulario.', httpStatus: 200 }, 'revisión'],
  ['recognized contact form after availability request', { selectionStage: true, contactForm: true }, 'posible disponibilidad'],
  ['contact fields before availability are not a candidate', { contactForm: true }, 'revisión'],
  ['expired contact form is not a candidate', { text: 'Su sesión ha caducado', selectionStage: true, contactForm: true }, 'sesión caducada'],
  ['contact fields do not override no appointments', { text: 'En este momento no hay citas disponibles', selectionStage: true, contactForm: true }, 'sin citas'],
];
for (const [name, input, expected] of fixtures) test(name, () => assert.equal(classify(input), expected));

test('codes are observations, not evidence of filtering', () => {
  assert.equal(codeOf('En este momento no hay citas disponibles 0017'), '0017');
  assert.equal(codeOf('10:31:590501 Cod. Oper'), '0501');
  assert.equal(codeOf('En breve, la Oficina'), null);
});
test('interval validation and Retry-After', () => {
  assert.equal(intervalMs(), 120000); assert.equal(intervalMs(25), 85000);
  assert.throws(() => intervalMs('no')); assert.throws(() => intervalMs(-1));
  assert.equal(retryAfterMs('600'), 600000);
  assert.equal(retryAfterMs('Wed, 25 Nov 2026 10:10:00 GMT', Date.parse('2026-11-25T10:00:00Z')), 600000);
  assert.equal(retryAfterMs('invalid'), 0);
  assert.equal(backoffDelay(0, 120000, 600000), 600000);
  assert.equal(backoffDelay(3, 120000), 300000);
});
test('pause jitter adds bounded positive spread for polling and symmetric spread for steps', () => {
  assert.equal(jitterMs(0, { random: () => 1 }), 0);
  assert.equal(jitterMs(120000, { random: () => 0 }), 120000);
  assert.equal(jitterMs(120000, { random: () => 0.5 }), 132000);
  assert.equal(jitterMs(120000, { random: () => 1 }), 144000);
  assert.equal(jitterMs(85000, { random: () => 0 }), 85000);
  assert.equal(jitterMs(85000, { random: () => 1 }), 102000);
  assert.equal(jitterMs(900000, { random: () => 1 }), 960000);
  assert.equal(jitterMs(3600000, { random: () => 1 }), 3660000);
  assert.equal(stepJitterMs(0, () => 1), 0);
  assert.equal(stepJitterMs(3000, () => 0), 2100);
  assert.equal(stepJitterMs(3000, () => 0.5), 3000);
  assert.equal(stepJitterMs(3000, () => 1), 3900);
  assert.equal(stepJitterMs(1500, () => 0), 1050);
  assert.equal(stepJitterMs(1500, () => 1), 1950);
});
test('booking and handoff stages allow no actions', () => {
  assert.doesNotThrow(() => assertAction('request', 'request-availability'));
  for (const stage of ['selection', 'hold', 'unknown']) for (const action of ['office', 'submit-identity', 'request-availability', 'book']) {
    assert.throws(() => assertAction(stage, action));
  }
});
test('metadata excludes bodies and secrets; redaction is case insensitive', () => {
  assert.deepEqual(safeRecord({ result: 'sin citas', body: 'PRIVATE', url: 'secret', passphrase: 'PRIVATE' }), { result: 'sin citas' });
  assert.equal(redact('x1234567a Name.A Name.A', ['X1234567A', 'NAME.A']), '[privado] [privado] [privado]');
});
test('CLI defaults and invalid options', () => {
  assert.equal(options([]).browser, 'firefox'); assert.equal(options([]).interval, 120000);
  const bidi = options(['--browser=firefox-bidi', '--cambio-navegador', '--observar']);
  assert.equal(bidi.browser, 'firefox-bidi'); assert.equal(bidi.switchBrowser, true); assert.equal(bidi.observe, true);
  const camofox = options(['--browser=camofox', '--cambio-navegador', '--observar']);
  assert.equal(camofox.browser, 'camofox'); assert.equal(camofox.switchBrowser, true); assert.equal(camofox.observe, true);
  assert.equal(options(['--una-consulta']).maxChecks, 1);
  assert.equal(options(['--probar-telegram']).testTelegram, true);
  assert.equal(options([]).telegram, false); assert.equal(options(['--telegram']).telegram, true);
  assert.equal(options(['--telegram', '--telegram-screenshot']).telegramScreenshot, true);
  assert.throws(() => options(['--telegram-screenshot']), /requiere --telegram/);
  assert.throws(() => options(['--browser=bad'])); assert.throws(() => options(['--max-consultas=0']));
  assert.throws(() => options(['--unknown'])); assert.throws(() => options(['--browser'])); assert.throws(() => options(['--pausa=']));
});
test('placeholders and certificate errors never echo input', async () => {
  await assert.rejects(readIdentity({ CITA_NIE: 'REEMPLAZAR_NIE', CITA_NOMBRE: 'REEMPLAZAR', CITA_NACIONALIDAD: 'REEMPLAZAR_PAIS_NACIONALIDAD' }), /marcadores/);
  await assert.rejects(readIdentity({ CITA_NIE: 'X0000000X', CITA_NOMBRE: 'SYNTHETIC NAME', CITA_NACIONALIDAD: 'REEMPLAZAR_PAIS_NACIONALIDAD' }), /marcadores/);
  assert.deepEqual(await readIdentity({ CITA_NIE: 'x0000000x', CITA_NOMBRE: 'Synthetic Name', CITA_NACIONALIDAD: 'méxico' }), {
    nie: 'X0000000X', name: 'SYNTHETIC NAME', nationality: 'MÉXICO',
  });
  assert.throws(() => certificateOptions({ CITA_KEY_PEM: 'PRIVATE-PATH' }), error => !error.message.includes('PRIVATE-PATH'));
});

test('optional contact configuration validates both fields without exposing values', () => {
  assert.equal(readContact({}), null);
  assert.deepEqual(readContact({ CITA_TELEFONO: ' 600 000 001 ', CITA_EMAIL: ' synthetic@example.invalid ' }), { phone: '600000001', email: 'synthetic@example.invalid' });
  for (const env of [{ CITA_TELEFONO: '600000001' }, { CITA_EMAIL: 'synthetic@example.invalid' }, { CITA_TELEFONO: 'private-input', CITA_EMAIL: 'private-input' }]) {
    assert.throws(() => readContact(env), error => /CITA_TELEFONO/.test(error.message) && !error.message.includes('private-input'));
  }
});

test('contact planning requires three unambiguous fields in the same form', () => {
  const fields = [{ form: 0, id: 'txtTelefono' }, { form: 0, id: 'emailUNO' }, { form: 0, id: 'emailDOS' }];
  assert.deepEqual(Object.keys(contactPlan(fields)), ['phone', 'email', 'confirmation']);
  assert.equal(contactPlan(fields.slice(0, 2)), null);
  assert.equal(contactPlan([...fields, { form: 0, label: 'Correo electrónico alternativo' }]), null);
  assert.equal(contactPlan(fields.map((field, index) => ({ ...field, form: index }))), null);
  assert.ok(contactPlan([{ form: 0, label: 'Teléfono móvil' }, { form: 0, label: 'Correo electrónico' }, { form: 0, label: 'Confirmación del correo electrónico' }]));
  assert.ok(contactPlan([{ form: 0, label: 'Teléfono' }, { form: 0, label: 'E-mail' }, { form: 0, label: 'Repita e-mail' }]));
});

test('contact handoff fills before notification callback and stops after one attempt', async () => {
  const page = new EventEmitter(), browser = new EventEmitter(), controller = new AbortController();
  page.bringToFront = async () => {};
  let finishNotification, calls = 0, heldKind;
  const statuses = [];
  const pending = holdForUser({ page, browser }, {
    hold: kind => { heldKind = kind; }, alive: () => true,
    prefillContact: async () => { calls++; return 'filled'; },
  }, 'posible disponibilidad', 'Barcelona', {
    contact: { phone: '600000001', email: 'synthetic@example.invalid' }, signal: controller.signal,
    sendNotification: () => new Promise(resolve => { finishNotification = resolve; }),
    reportContact: status => statuses.push(status),
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(heldKind, 'posible disponibilidad'); assert.equal(calls, 1); assert.deepEqual(statuses, ['filled']);
  controller.abort(); finishNotification(true); await pending;
  assert.equal(page.listenerCount('close'), 0); assert.equal(browser.listenerCount('disconnected'), 0);
});

test('review, CAPTCHA and expired handoffs never prefill contact details', async () => {
  for (const kind of ['revisión', 'captcha', 'sesión caducada']) {
    const page = new EventEmitter(), browser = new EventEmitter(), controller = new AbortController();
    page.bringToFront = async () => {};
    let calls = 0;
    const pending = holdForUser({ page, browser }, { hold() {}, alive: () => true,
      prefillContact: async () => { calls++; return 'filled'; },
    }, kind, 'Barcelona', { contact: { phone: '600000001', email: 'synthetic@example.invalid' },
      sendNotification: async () => true, signal: controller.signal });
    await new Promise(resolve => setImmediate(resolve));
    controller.abort(); await pending; assert.equal(calls, 0);
  }
});
test('notifications distinguish availability, review, challenge and test', async () => {
  const titles = ['posible disponibilidad', 'revisión', 'captcha', 'prueba', 'enfriamiento', 'reanudado', 'sesion_caducada'].map(kind => notification(kind).title);
  assert.equal(new Set(titles).size, 7);
  assert.match(notification('enfriamiento', 'Barcelona', { waitSeconds: 3600 }).message, /60 min/);
  assert.equal(await notify('prueba', undefined, { notify: (_, callback) => callback(null) }), true);
  assert.equal(await notify('prueba', undefined, { notify: () => { throw new Error(); } }), false);
});
test('resume and office interleaving', () => {
  assert.deepEqual(officeQueue(['Cualquier oficina', 'A', 'B'], { once: true, onlyAny: true, resume: 'B' }, new Set(), 1), ['B']);
  assert.throws(() => officeQueue(['AB', 'AC'], { resume: 'A' }, new Set(), 1));
});

function harness(states, opts = {}) {
  let index = 0, closed = false, solved = 0, held = 0, reads = 0, launches = 0;
  let clock = Date.now();
  const waits = [], records = [], notifications = [];
  const page = new EventEmitter(), browser = new EventEmitter();
  const portal = { alive: () => !closed, open: async () => ({ result: 'ok' }), offices: async () => ['Cualquier oficina'],
    checkOffice: async () => ({ stage: 'selection', httpStatus: 200, ...states[index++] }),
    handleChallenge: async () => { solved++; return { result: 'captcha' }; } };
  return { waits, records, notifications, result: () => ({ closed, solved, held, reads, launches }),
    run: () => runMonitor({ ...options(['--solo-cualquiera', '--max-consultas=3']), ...opts }, {
      readIdentity: async () => { reads++; return { nie: 'X0000000X', name: 'PRIVATE NAME' }; },
      launchSession: async () => { launches++; return { page, browser, close: async () => { closed = true; } }; },
      readContact: () => null, createPortal: () => portal, now: () => clock, random: opts.random || (() => 0),
      sleep: async ms => { waits.push(ms); clock += ms; if (opts.interruptCooldown && ms >= 900000) process.emit('SIGINT'); if (opts.closeDuringCooldown && ms >= 900000) page.emit('close'); },
      notify: async (kind, office, details) => { notifications.push({ kind, office, ...details }); if (opts.failNotifications) throw new Error('synthetic failure'); },
      output: record => records.push(record),
      holdForUser: async () => { held++; },
    }) };
}
test('three recurring cycles respect interval and close browser', async () => {
  const h = harness(Array(3).fill({ result: 'sin citas', code: '0501' }));
  assert.deepEqual(await h.run(), { checks: 3, result: 'completado' });
  assert.deepEqual(h.waits, [120000, 120000]); assert.equal(h.result().closed, true);
  assert.equal(JSON.stringify(h.records).includes('PRIVATE'), false);
});
test('browser switching retains retry timing and checks, keeps the old session on failure, and stops at handoff', async () => {
  const input = new PassThrough();
  const waits = [], launches = [], closes = [], records = [];
  const checks = ['rechazo', 'rechazo', 'rechazo', 'rechazo', 'posible disponibilidad'];
  const certificate = { clientCertificates: [{}] };
  const result = await runMonitor(options(['--browser=chrome', '--cambio-navegador', '--certificado', '--solo-cualquiera', '--max-consultas=6']), {
    browserInput: input,
    readIdentity: async () => ({}), readContact: () => null, certificateOptions: () => certificate,
    launchSession: async (mode, contextOptions) => {
      assert.equal(contextOptions, certificate);
      launches.push(mode);
      if (mode === 'firefox') throw new Error('test launch failure');
      const page = new EventEmitter(), browser = new EventEmitter();
      return { mode, page, browser, async close() { closes.push(mode); page.emit('close'); browser.emit('disconnected'); } };
    },
    createPortal: () => ({ alive: () => true, open: async () => ({ result: 'ok' }), offices: async () => ['Cualquier oficina'],
      checkOffice: async () => ({ result: checks.shift(), httpStatus: 200 }) }),
    sleep: async ms => {
      waits.push(ms);
      if (waits.length === 2) input.write('browser firefox\n');
      if (waits.length === 3) input.write('browser firefox-bidi\n');
      await new Promise(resolve => setImmediate(resolve));
    },
    random: () => 0,
    notify: async () => {}, output: record => records.push(record),
    holdForUser: async session => {
      assert.equal(session.mode, 'firefox-bidi');
      input.write('browser chrome\n');
    },
  });
  assert.deepEqual(result, { checks: 5, result: 'posible disponibilidad' });
  assert.deepEqual(waits, [120000, 120000, 900000, 1800000]);
  assert.deepEqual(launches, ['chrome', 'firefox', 'firefox-bidi']);
  assert.deepEqual(closes, ['chrome', 'firefox-bidi']);
  assert.equal(records.find(record => record.reason === 'browser_switch_failed').browser, 'chrome');
  assert.equal(records.find(record => record.result === 'navegador cambiado').browser, 'firefox-bidi');
});
test('browser switching works between seleniumbase and camofox with certificate options preserved', async () => {
  const input = new PassThrough();
  const launches = [], closes = [], records = [];
  const checks = ['sin citas', 'sin citas', 'posible disponibilidad'];
  const certificate = { clientCertificates: [{}] };
  const result = await runMonitor(options(['--browser=seleniumbase', '--cambio-navegador', '--certificado', '--solo-cualquiera', '--max-consultas=4']), {
    browserInput: input,
    readIdentity: async () => ({}), readContact: () => null, certificateOptions: () => certificate,
    launchSession: async (mode, contextOptions) => {
      assert.equal(contextOptions, certificate);
      launches.push(mode);
      const page = new EventEmitter(), browser = new EventEmitter();
      return { mode, page, browser, async close() { closes.push(mode); page.emit('close'); browser.emit('disconnected'); } };
    },
    createPortal: () => ({ alive: () => true, open: async () => ({ result: 'ok' }), offices: async () => ['Cualquier oficina'],
      checkOffice: async () => ({ result: checks.shift(), httpStatus: 200 }) }),
    sleep: async () => {
      if (launches.length === 1) input.write('browser camofox\n');
      else if (launches.length === 2) input.write('browser seleniumbase\n');
      await new Promise(resolve => setImmediate(resolve));
    },
    notify: async () => {}, output: record => records.push(record),
    holdForUser: async session => { assert.equal(session.mode, 'seleniumbase'); },
  });
  assert.deepEqual(result, { checks: 3, result: 'posible disponibilidad' });
  assert.deepEqual(launches, ['seleniumbase', 'camofox', 'seleniumbase']);
  assert.deepEqual(closes, ['seleniumbase', 'camofox', 'seleniumbase']);
  assert.deepEqual(records.filter(r => r.result === 'navegador cambiado').map(r => r.browser), ['camofox', 'seleniumbase']);
});
test('camofox bridge rejects non-loopback or non-ws endpoints', async () => {
  const script = require('node:path').join(__dirname, '..', 'artifacts', 'test-bad-camofox-endpoint.py');
  const fs = require('node:fs');
  fs.mkdirSync(require('node:path').dirname(script), { recursive: true });
  fs.writeFileSync(script, 'import json\nprint(json.dumps({"event": "ready", "endpoint": "ws://192.0.2.1:9999/bad"}), flush=True)\n');
  const bridge = startCamofoxBridge({ script, timeout: 5000 });
  try {
    await assert.rejects(bridge.ready, /inválido/i);
  } finally {
    await bridge.close();
    fs.rmSync(script, { force: true });
  }
});
test('potential availability stops immediately and hands off once', async () => {
  const h = harness([{ result: 'posible disponibilidad' }]);
  await h.run(); assert.equal(h.records.length, 1); assert.equal(h.result().held, 1); assert.deepEqual(h.waits, []);
});

test('monitor passes the explicit Telegram switch through to its handoff notifier', async () => {
  for (const flags of [[], ['--telegram'], ['--telegram', '--telegram-screenshot']]) {
    const calls = [];
    await runMonitor(options(['--solo-cualquiera', ...flags]), {
      readIdentity: async () => ({ nie: 'X0000000X', name: 'SYNTHETIC FIXTURE' }), readContact: () => null,
      launchSession: async () => ({ page: new EventEmitter(), browser: new EventEmitter(), close: async () => {} }),
      createPortal: () => ({ alive: () => true, open: async () => ({ result: 'ok' }), offices: async () => ['Cualquier oficina'],
        checkOffice: async () => ({ result: 'posible disponibilidad' }) }),
      notifyAll: async (kind, office, details, settings) => { calls.push({ kind, settings }); return true; },
      holdForUser: async (session, portal, kind, office, settings) => settings.sendNotification(kind, office),
      output: () => {},
    });
    assert.equal(calls.length, 1); assert.equal(calls[0].kind, 'posible disponibilidad');
    assert.equal(calls[0].settings.enableTelegram, flags.includes('--telegram'));
    assert.equal(typeof calls[0].settings.screenshot, flags.includes('--telegram-screenshot') ? 'function' : 'undefined');
  }
});
test('unknown pages still stop for review', async () => {
  for (const result of ['revisión']) {
    const h = harness([{ result }]); await h.run(); assert.equal(h.records.length, 1); assert.equal(h.result().held, 1);
  }
});
test('unresolved challenge is handed off', async () => {
  const h = harness([{ result: 'captcha' }]); await h.run(); assert.equal(h.result().solved, 1); assert.equal(h.result().held, 1);
});
test('bounded runs still stop at max checks, with no cooldown notification or handoff', async () => {
  const h = harness(Array(3).fill({ result: 'rechazo', httpStatus: 429, retryAfter: '600' }));
  assert.equal((await h.run()).result, 'completado'); assert.deepEqual(h.waits, [600000, 600000]);
  assert.equal(h.result().held, 0); assert.deepEqual(h.notifications, []);
});

test('three failures enter cooldown and a successful single probe resumes the same session', async () => {
  const h = harness([...Array(3).fill({ result: 'rechazo', httpStatus: 429 }), { result: 'sin citas' }, { result: 'sin citas' }], { maxChecks: 5 });
  assert.equal((await h.run()).result, 'completado');
  assert.deepEqual(h.waits, [130000, 130000, 900000, 130000]);
  assert.deepEqual(h.notifications.map(n => n.kind), ['enfriamiento', 'reanudado']);
  const cooldown = h.records.find(r => r.result === 'enfriamiento');
  assert.equal(cooldown.waitSeconds, 900);
  assert.equal(Date.parse(cooldown.retryAt) - Date.parse(cooldown.time), 900000);
  assert.equal(h.result().launches, 1); assert.equal(h.result().held, 0);
});

test('failed cooldown probes double the delay up to an hour and honor longer Retry-After', async () => {
  const h = harness([...Array(6).fill({ result: 'rechazo', httpStatus: 429 }), { result: 'rechazo', httpStatus: 429, retryAfter: '7200' }, { result: 'sin citas' }], { maxChecks: 8 });
  await h.run();
  assert.deepEqual(h.waits, [130000, 130000, 900000, 1800000, 3600000, 3600000, 7200000]);
  assert.equal(h.result().launches, 1);
  assert.deepEqual(h.notifications.map(n => n.kind), [...Array(5).fill('enfriamiento'), 'reanudado']);
});

test('HTTP-date Retry-After is honored at the cooldown transition', async () => {
  const retryAfter = new Date(Date.now() + 3 * 60 * 60000).toUTCString();
  const h = harness([{ result: 'rechazo', httpStatus: 429 }, { result: 'rechazo', httpStatus: 429 }, { result: 'rechazo', httpStatus: 429, retryAfter }, { result: 'sin citas' }], { maxChecks: 4 });
  await h.run();
  assert.equal(h.waits[0], 130000); assert.ok(h.waits[2] > 10000000);
  assert.equal(h.notifications[0].waitSeconds, Math.ceil(h.waits[2] / 1000));
});

test('a new failure episode restarts at the initial cooldown after recovery', async () => {
  const failed = { result: 'fallo temporal', httpStatus: 503 };
  const h = harness([failed, failed, failed, { result: 'sin citas' }, failed, failed, failed, { result: 'sin citas' }], { maxChecks: 8 });
  await h.run();
  assert.deepEqual(h.waits, [120000, 120000, 900000, 120000, 120000, 120000, 900000]);
  assert.deepEqual(h.notifications.map(n => n.kind), ['enfriamiento', 'reanudado', 'enfriamiento', 'reanudado']);
});

test('CAPTCHA or unknown page after cooldown still hands off without announcing recovery', async () => {
  for (const result of ['captcha', 'revisión', 'posible disponibilidad']) {
    const h = harness([...Array(3).fill({ result: 'rechazo', httpStatus: 403 }), { result }], { maxChecks: 5 });
    await h.run(); assert.equal(h.result().held, 1);
    assert.deepEqual(h.waits, [120000, 120000, 900000]);
    assert.deepEqual(h.notifications.map(n => n.kind), ['enfriamiento']);
    assert.equal(h.result().launches, 1);
  }
});

test('cooldown is interruptible and notification failures do not stop recovery', async () => {
  const states = [...Array(3).fill({ result: 'rechazo', httpStatus: 429 }), { result: 'sin citas' }];
  const interrupted = harness(states, { maxChecks: 4, interruptCooldown: true });
  assert.equal((await interrupted.run()).result, 'detenido');
  assert.equal(interrupted.records.filter(r => r.stage === 'selection').length, 3);
  assert.equal(interrupted.result().closed, true);
  const failedNotice = harness(states, { maxChecks: 4, failNotifications: true });
  assert.equal((await failedNotice.run()).result, 'completado');
  assert.equal(failedNotice.records.filter(r => r.stage === 'selection').length, 4);
});

test('research deadline prevents entering a cooldown it cannot complete', async () => {
  const h = harness(Array(3).fill({ result: 'rechazo', httpStatus: 429 }), { maxChecks: 4, deadline: Date.now() + 600000 });
  assert.equal((await h.run()).result, 'limite de investigacion');
  assert.deepEqual(h.waits, [130000, 130000]); assert.deepEqual(h.notifications, []);
});

test('diagnostic never reads applicant details', async () => {
  const h = harness([{ result: 'formulario disponible' }], { diagnostic: true, maxChecks: 1 });
  await h.run(); assert.equal(h.result().reads, 0);
});
test('handoff preserves context until the user closes the page', async () => {
  const page = new EventEmitter(), browser = new EventEmitter();
  let alive = true, held = false, front = 0;
  page.bringToFront = async () => { front++; };
  const pending = holdForUser({ page, browser }, { hold: () => { held = true; }, alive: () => alive }, 'revisión', 'Barcelona', {
    sendNotification: async () => true,
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(held, true); assert.equal(front, 1);
  alive = false; page.emit('close'); await pending;
});

test('browser closes if portal setup fails; exception details are hidden', async () => {
  let closed = false;
  await assert.rejects(runMonitor(options(['--diagnostico']), {
    launchSession: async () => ({ close: async () => { closed = true; } }),
    createPortal: () => { throw new Error('PRIVATE CERTIFICATE PATH'); },
  }), error => !error.message.includes('PRIVATE'));
  assert.equal(closed, true);
});

test('helper environment excludes applicant variables case-insensitively', () => {
  assert.deepEqual(helperEnvironment({ PATH: 'synthetic-path', CITA_NIE: 'PRIVATE', cita_nombre: 'PRIVATE', CITA_NACIONALIDAD: 'PRIVATE', CiTa_CERT_PASS_FILE: 'PRIVATE', CITA_TELEFONO: 'PRIVATE', cita_email: 'PRIVATE', CITA_TELEGRAM_TOKEN: 'PRIVATE', CITA_TELEGRAM_CHAT_ID: 'PRIVATE' }), { PATH: 'synthetic-path' });
});

test('research deadline stops before a Retry-After exceeding the remaining budget', async () => {
  const h = harness([{ result: 'rechazo', httpStatus: 429, retryAfter: '7200' }], { deadline: Date.now() + 1000 });
  assert.equal((await h.run()).result, 'limite de investigacion');
  assert.deepEqual(h.waits, []); assert.equal(h.records.length, 1); assert.equal(h.result().closed, true);
});

test('closing the browser page interrupts cooldown without another probe', async () => {
  const h = harness([...Array(3).fill({ result: 'rechazo', httpStatus: 429 }), { result: 'sin citas' }], { maxChecks: 4, closeDuringCooldown: true });
  assert.equal((await h.run()).result, 'detenido');
  assert.equal(h.records.filter(r => r.stage === 'selection').length, 3);
  assert.equal(h.result().closed, true);
});

test('screenshot inactivity message is expired even with stale appointment controls', () => {
  assert.equal(classify({ text: 'Su sesión ha caducado por permanecer demasiado tiempo inactiva. Deberás iniciar de nuevo la solicitud de la cita previa.', httpStatus: 200, selectionStage: true, choices: [{ label: 'Oficina', usable: true }] }), 'sesión caducada');
});

test('an expired request restarts at the normal interval in the same browser', async () => {
  const h = harness([{ result: 'sesión caducada' }, { result: 'sin citas' }, { result: 'sin citas' }]);
  await h.run();
  assert.deepEqual(h.waits, [120000, 120000]);
  assert.deepEqual(h.notifications.map(n => n.kind), ['sesion_caducada', 'reanudado']);
  assert.equal(h.records[0].reason, 'session_restart_scheduled');
  assert.equal(h.records.find(r => r.result === 'reanudado').reason, 'session_recovered');
  assert.equal(h.result().launches, 1); assert.equal(h.result().held, 0);
});

test('a third expiry hands off after at most two request restarts', async () => {
  const h = harness(Array(3).fill({ result: 'sesión caducada' }), { maxChecks: 5 });
  assert.equal((await h.run()).result, 'sesión caducada');
  assert.deepEqual(h.waits, [120000, 120000]);
  assert.equal(h.records.at(-1).reason, 'session_restart_limit');
  assert.equal(h.result().held, 1); assert.equal(h.result().launches, 1);
});

test('expiry during rate-limit recovery does not reset the block cooldown progression', async () => {
  const failure = { result: 'rechazo', httpStatus: 429 };
  const h = harness([failure, failure, failure, { result: 'sesión caducada' }, failure, { result: 'sin citas' }], { maxChecks: 6 });
  await h.run();
  assert.deepEqual(h.waits, [130000, 130000, 900000, 130000, 1800000]);
  assert.deepEqual(h.notifications.map(n => n.kind), ['enfriamiento', 'sesion_caducada', 'enfriamiento', 'reanudado']);
  assert.equal(h.result().held, 0); assert.equal(h.result().launches, 1);
});

test('successful queries reset the request-restart allowance', async () => {
  const expired = { result: 'sesión caducada' }, success = { result: 'sin citas' };
  const h = harness([expired, success, expired, success, expired, success], { maxChecks: 6 });
  await h.run();
  assert.equal(h.result().held, 0);
  assert.equal(h.notifications.filter(n => n.kind === 'sesion_caducada').length, 3);
});

test('expiry restart respects Retry-After and bounded-run limits', async () => {
  const h = harness([{ result: 'sesión caducada', retryAfter: '600' }, { result: 'sin citas' }], { maxChecks: 2 });
  await h.run(); assert.deepEqual(h.waits, [600000]);
  const single = harness([{ result: 'sesión caducada' }], { maxChecks: 1, once: true });
  await single.run(); assert.deepEqual(single.waits, []); assert.equal(single.result().held, 1);
  assert.equal(single.records[0].reason, 'session_restart_bound');
});

test('monitor applies jitter to polling, cooldown and expired-session waits and reports matching retryAt', async () => {
  const rolls = [0.5, 0.25, 1, 0.5, 0.75];
  const h = harness([
    { result: 'sin citas' },
    { result: 'rechazo', httpStatus: 429 },
    { result: 'rechazo', httpStatus: 429 },
    { result: 'rechazo', httpStatus: 429 },
    { result: 'sesión caducada' },
    { result: 'sin citas' },
  ], { maxChecks: 6, random: () => rolls.shift() ?? 0 });
  assert.equal((await h.run()).result, 'completado');
  // 120000 + 0.5*24000 = 132000; 130000 + 0.25*26000 = 136500; 130000 + 1*26000 = 156000;
  // cooldown 900000 + 0.5*60000 = 930000; expired 130000 + 0.75*26000 = 149500
  assert.deepEqual(h.waits, [132000, 136500, 156000, 930000, 149500]);
  const cooldown = h.records.find(r => r.result === 'enfriamiento');
  assert.equal(cooldown.waitSeconds, 930);
  assert.equal(Date.parse(cooldown.retryAt) - Date.parse(cooldown.time), 930000);
  const expired = h.records.find(r => r.result === 'sesión caducada');
  assert.equal(expired.waitSeconds, 150);
  assert.equal(Date.parse(expired.retryAt) - Date.parse(expired.time), 149500);
});
