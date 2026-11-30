import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

const executable = process.env.BROWSER_PATH;
assert.ok(executable, 'Set BROWSER_PATH to a Chrome or Edge executable');
const profile = await mkdtemp(join(tmpdir(), 'order-browser-'));
const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
const mock = `<script>
window.requests = [];
window.catalogCalls = 0;
window.failPost = false;
const rows = (level, subject, grades) => grades.map(grade => ({level, subject, grade, academic_year: '2026/2027'}));
window.fetch = async (url, options) => {
  if (new URL(url).pathname !== '/functions/v1/submit-order') throw Error('Wrong endpoint');
  if (options.method === 'POST') {
    requests.push(JSON.parse(options.body));
    await new Promise(resolve => setTimeout(resolve, 150));
    if (failPost) throw new TypeError('Connection lost');
    return Response.json({success: true, order_id: 'MOCK-1'});
  }
  catalogCalls++;
  if (catalogCalls === 1) await new Promise(resolve => { window.releaseCatalog = resolve; });
  if (catalogCalls === 1) return Response.json({message:'Missing GET'}, {status:404});
  return Response.json({products:[
    ...['Bahasa Indonesia','Matematika','Pendidikan Pancasila','IPAS'].flatMap(subject => rows('SD', subject, [4])),
    ...rows('SMP','PJOK',[7,8,9]), ...rows('SMA','Biologi',[11,12])
  ]});
};
</script>`;
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  if (path === '/') {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(html.replace('</head>', mock + '</head>'));
  } else if (['/order-form.mjs', '/order-contract.mjs'].includes(path)) {
    response.setHeader('Content-Type', 'text/javascript');
    response.end(await readFile(new URL('.' + path, import.meta.url)));
  } else {
    response.writeHead(204).end();
  }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const chrome = spawn(executable, ['--headless=new', '--disable-gpu', '--no-first-run',
  '--no-default-browser-check', ...(process.env.BROWSER_NO_SANDBOX === '1' ? ['--no-sandbox'] : []), '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'],
{ stdio: 'ignore', windowsHide: true });

let socket;
try {
  let port;
  for (let i = 0; i < 100 && !port; i++) {
    try { [port] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n'); }
    catch { await delay(100); }
  }
  assert.ok(port, 'Browser did not start');
  const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  const page = pages.find(target => target.type === 'page' && target.url === 'about:blank');
  assert.ok(page, 'Browser tab did not start');
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Browser WebSocket timed out')), 5000);
    socket.addEventListener('open', () => { clearTimeout(timeout); resolve(); }, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let id = 0;
  const pending = new Map();
  const errors = [];
  socket.addEventListener('message', ({ data }) => {
    const frame = JSON.parse(data);
    if (frame.method === 'Runtime.exceptionThrown') errors.push(frame.params.exceptionDetails);
    if (frame.method === 'Runtime.consoleAPICalled' && frame.params.type === 'error') errors.push(frame.params);
    const callback = pending.get(frame.id);
    if (callback) {
      pending.delete(frame.id);
      callback(frame);
    }
  });
  async function cdp(method, params = {}) {
    const requestId = ++id;
    const frame = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Browser command timed out: ' + method)), 5000);
      pending.set(requestId, frame => { clearTimeout(timeout); resolve(frame); });
      socket.send(JSON.stringify({ id: requestId, method, params }));
    });
    assert.ok(!frame.error, JSON.stringify(frame.error));
    return frame.result;
  }
  async function js(expression) {
    const result = await cdp('Runtime.evaluate', { expression, returnByValue: true });
    assert.ok(!result.exceptionDetails, JSON.stringify(result.exceptionDetails));
    return result.result.value;
  }
  async function wait(expression) {
    for (let i = 0; i < 80; i++) {
      if (await js(expression)) return;
      await delay(35);
    }
    assert.fail(expression + " | " + await js("location.href + JSON.stringify(document.body?.innerText.slice(0,500))") + JSON.stringify(errors));
  }
  const selector = value => 'document.querySelector(' + JSON.stringify(value) + ')';
  const click = value => js(selector(value) + '.click()');
  const fill = (value, text) => js(`(() => {
    const field = ${selector(value)};
    field.value = ${JSON.stringify(text)};
    field.dispatchEvent(new Event('input', {bubbles:true}));
    field.dispatchEvent(new Event('change', {bubbles:true}));
  })()`);
  async function hit(value, touch) {
    const { x, y } = await js(`(() => {
      const el = ${selector(value)};
      el.scrollIntoView({block:'center'});
      const r = el.getBoundingClientRect();
      return {x:Math.floor(r.right - 8), y:Math.floor(r.top + r.height/2)};
    })()`);
    if (touch) {
      await cdp('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      await cdp('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } else {
      await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
      await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    }
  }
  const tokenize = 'AG-123456789ABC';
  const address = 'http://127.0.0.1:' + server.address().port + '/?token=' + tokenize;
  const current = step => "document.querySelector('section:not([hidden]) h2').textContent.includes(" + JSON.stringify(step) + ')';
  const card = sku => '.choice:has(input[value="' + sku + '"])';
  const noOverflow = () => wait('document.documentElement.scrollWidth <= document.documentElement.clientWidth');
  await cdp('Runtime.enable');
  for (const width of [320, 360, 375, 390, 430, 768, 1280]) {
    const mobile = width <= 430;
    await cdp('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile });
    await cdp('Emulation.setTouchEmulationEnabled', { enabled: mobile });
    await cdp('Page.navigate', { url: address });
    await wait("window.catalogCalls === 1 && document.querySelector('#catalogStatus').textContent.includes('Memuat')");
    assert.equal(await js("document.querySelector('#next').disabled"), true);
    await js('releaseCatalog()');
    await wait("!document.querySelector('#reloadCatalog').hidden");
    await hit('#reloadCatalog', mobile);
    await wait("!document.querySelector('#next').disabled");
    await noOverflow();
    for (const sku of ['ADM-SD-CLASS', 'ADM-SINGLE', 'ADM-SUBJECT-MULTI']) {
      await hit(card(sku), mobile);
      await wait(`document.querySelector('input[name=package_code]:checked').value === '${sku}'`);
    }
    const sku = width === 320 ? 'ADM-SINGLE' : width === 360 ? 'ADM-SD-CLASS' : 'ADM-SUBJECT-MULTI';
    await hit(card(sku), mobile);
    const multi = sku === 'ADM-SUBJECT-MULTI';
    if (multi) {
      await fill('#level', 'SMP');
    } else if (sku === 'ADM-SINGLE') {
      await fill('#level', 'SD');
      await fill('#subject', 'Matematika');
    }
    assert.equal(await js("document.querySelector('header .brand').innerText.includes('Aladzan Corpora')"), true);
    assert.equal(await js("document.querySelector('footer').innerText.includes('Solusi Administrasi Guru Siap Cetak.')"), true);
    if (multi) {
      await hit('#gradeList .choice:first-child', mobile);
      await hit('#gradeList .choice:nth-child(2)', mobile);
      await wait("document.querySelectorAll('#gradeList input:checked').length === 2");
    }
    await hit('#next', mobile);
    await wait(current('Sekolah'));
    await noOverflow();
    await click('#next');
    await wait("document.activeElement.id === 'school_name' && document.querySelector('#school_name-error')");
    await hit('#back', mobile);
    await wait(current('Produk'));
    if (multi) await wait("document.querySelectorAll('#gradeList input:checked').length === 2");
    await click('#next');
    for (const [key, value] of Object.entries({
      school_name:'Sekolah Uji', school_npsn:'12345678', school_address:'Jalan Uji',
      school_village:'Desa Uji', school_district:'Kecamatan Uji', school_city:'Kota Uji', school_province:'Provinsi Uji',
      school_email:'sekolah@example.com',
    })) await fill('#' + key, value);
    await click('#next');
    await wait(current('Guru'));
    await noOverflow();
    for (const [key, value] of Object.entries({
      teacher_name:'Guru Uji', principal_name:'Kepala Uji', principal_nip:'123456789012345678', sign_city:'Kota Uji',
    })) await fill('#' + key, value);
    await click('#next');
    await wait(current('Tinjau'));
    await noOverflow();
    await hit('.check', mobile);
    await wait("document.querySelector('#accuracy').checked");
    await click('#submitButton');
    await wait("document.activeElement.id === 'buyer_name' && document.querySelector('#buyer_name-error')");
    assert.equal(await js('requests.length'), 0);
    await fill('#buyer_name', '  Pemesan Uji  ');
    await click('#submitButton');
    await wait("document.activeElement.id === 'buyer_email' && document.querySelector('#buyer_email-error')");
    assert.equal(await js('requests.length'), 0);
    await fill('#buyer_email', 'guru@example.com');
    await fill('#buyer_phone', '081234567890');
    assert.equal(await js("document.querySelector('#token').value"), tokenize);
    assert.equal(await js("document.querySelector('#review').innerText.includes('Pemesan Uji')"), true);
    assert.equal(await js("location.search"), '');
    if (mobile) await hit('#submitButton', true);
    else {
      await js("document.querySelector('#submitButton').focus(); window.failPost = true");
      for (const type of ['keyDown','keyUp']) await cdp('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    }
    await js("document.querySelector('#orderForm').requestSubmit()");
    await wait(mobile ? "document.querySelector('#summary').textContent.includes('MOCK-1')" :
      "document.querySelector('#summary').textContent.includes('belum dapat dikonfirmasi')");
    assert.equal(await js('requests.length'), 1);
    const [body] = await js('requests');
    assert.equal(body.token, tokenize);
    const { form_data } = body;
    assert.equal(form_data.package_code, sku);
    assert.equal(form_data.academic_year, '2026/2027');
    assert.equal(form_data.buyer_name, 'Pemesan Uji');
    assert.equal(form_data.buyer_phone, '081234567890');
    assert.equal(Object.hasOwn(form_data, 'semester'), false);
    assert.equal(form_data.level, multi ? 'SMP' : 'SD');
    assert.equal(form_data.grade, multi ? undefined : 4);
    assert.equal(form_data.subject, multi ? 'PJOK' : sku === 'ADM-SINGLE' ? 'Matematika' : undefined);
    assert.deepEqual(form_data.grades, multi ? [7, 8] : undefined);
    for (const field of ['buyer_email', 'email', 'customer_email']) assert.equal(body.form_data[field], 'guru@example.com');
    assert.equal(await js("document.querySelector('#submitButton').disabled"), true);
    console.log(width + 'px passed');
  }
  assert.deepEqual(errors, []);
} finally {
  socket?.close();
  server.close();
  if (chrome.exitCode === null) {
    chrome.kill();
    await Promise.race([once(chrome, 'exit'), delay(2000)]);
  }
  await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 }).catch(() => {});
}
