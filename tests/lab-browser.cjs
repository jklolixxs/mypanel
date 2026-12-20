/* Test driver for the isolated mypanel-lab QEMU guest. No account values on argv or in output. */
const { execFileSync, spawn } = require('node:child_process');
const { join } = require('node:path');
const fs = require('node:fs');
const net = require('node:net');
const engines = require('playwright');
const { setTimeout: wait } = require('node:timers/promises');
const LAB = process.env.MP_LAB;
async function lab(fn) {
  if (!LAB) throw Error('MP_LAB must point at your local test fixture');
  const out = join(LAB, 'screens');
  fs.mkdirSync(out, { recursive: true });
  const args = [
    '-T',
    '-i',
    join(LAB, 'labkey'),
    '-o',
    'BatchMode=yes',
    '-o',
    'IdentitiesOnly=yes',
    '-o',
    'StrictHostKeyChecking=yes',
    '-o',
    'UserKnownHostsFile="' + join(LAB, 'lab_known') + '"',
    '-p',
    process.env.MP_LAB_SSH_PORT || '2222',
  ];
  function guest(command) {
    return execFileSync(
      'ssh.exe',
      [...args, 'root@127.0.0.1', 'test "$(hostname)" = mypanel-lab && ' + command],
      { windowsHide: true, encoding: 'utf8', timeout: 45000 }
    );
  }
  const auth = JSON.parse(guest('cat /run/mypanel-lab.json'));
  const port = auth.port;
  const url = 'https://127.0.0.1:' + port + '/' + auth.entry + '/';
  const tunnel = spawn(
    'ssh.exe',
    [
      ...args,
      '-o',
      'ExitOnForwardFailure=yes',
      '-N',
      '-L',
      '127.0.0.1:' + port + ':127.0.0.1:' + port,
      'root@127.0.0.1',
    ],
    { windowsHide: true, stdio: 'ignore' }
  );
  let browser;
  const clean = (str) =>
    String(str)
      .split(url)
      .join('lab/')
      .split(auth.password)
      .join('***')
      .split(auth.user)
      .join('***')
      .split(auth.entry)
      .join('***')
      .split(String(port))
      .join('port')
      .replace(/-----BEGIN[^]*?-----END[^\n]*/g, '[redacted]');
  const errors = [];
  try {
    const engine = process.env.MP_ENGINE || 'chromium';
    browser = await engines[engine].launch({
      headless: true,
      executablePath: engine === 'chromium' ? process.env.MYPANEL_BROWSER : undefined,
      timeout: 30000,
    });
    for (let i = 0; i < 100; i++) {
      if (tunnel.exitCode !== null) throw Error('Lab tunnel did not start');
      const ready = await new Promise((r) => {
        const s = net.connect({ host: '127.0.0.1', port }, () => {
          s.destroy();
          r(true);
        });
        s.on('error', () => r(false));
      });
      if (ready) break;
      await wait(200);
    }
    const context = await browser.newContext({
      viewport: { width: 1440, height: 970 },
      ignoreHTTPSErrors: true,
      locale: 'zh-CN',
    });
    const page = await context.newPage();
    page.setDefaultTimeout(35000);
    page.on('pageerror', (e) => {
      errors.push(clean(e.message));
      console.log('PAGE', clean(e.stack).slice(0, 420));
    });
    page.on('console', (m) => {
      if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) {
        errors.push(clean(m.text()));
        console.log('CONSOLE', clean(m.text()).slice(0, 320));
      }
    });
    const btn = (label, root = page) => root.getByRole('button', { name: label, exact: true }).first();
    const login = async () => {
      await page.goto(url);
      await page.fill('#account', auth.user);
      await page.fill('#password', auth.password);
      await page.click('#enter');
      await page.locator('.page-body[data-ready],.page-body[data-error]').waitFor();
    };
    const route = async (name) => {
      if ((await page.locator('.hamburger').isVisible()) && !(await page.locator('.workspace.open').count()))
        await page.locator('.hamburger').click();
      const item = page.locator('.side-scroll [data-route="' + name + '"]');
      if (!(await item.count())) {
        const key = ['files', 'monitor', 'firewall', 'process', 'ssh', 'disks', 'network'].includes(name)
          ? 'system'
          : ['sites', 'certs', 'dns', 'templates', 'runtime'].includes(name)
            ? 'web'
            : 'advanced';
        await page.locator('.side-scroll [data-route="' + key + '"]').click();
      }
      await item.click();
      await page
        .locator('.page-body[data-ready="' + name + '"],.page-body[data-error="' + name + '"]')
        .waitFor({ state: 'attached' });
    };
    const snap = async (name, mask = [], fullPage = false) => {
      // WebKit injects an inline style while capturing screenshots. Keep CSP active and
      // collect pixels with Chromium, using geometry and console checks in all engines.
      if (engine !== 'chromium') return;
      await page.waitForTimeout(320);
      await page.screenshot({
        path: join(out, name + '.png'),
        fullPage,
        mask: [page.locator('.sys-info dd').first(), ...mask],
        maskColor: '#b1c3d6',
        animations: 'disabled',
      });
    };
    async function call(op, input = {}) {
      return page.evaluate(
        async ({ op, input }) => {
          const headers = { 'X-Mypanel': '1', 'Content-Type': 'application/json' };
          const session = await (await fetch('./api/session', { headers })).json();
          headers['X-CSRF-Token'] = session.csrf;
          const res = await fetch('./api/action', {
            method: 'POST',
            headers,
            body: JSON.stringify({ op, input }),
          });
          const v = await res.json();
          if (!res.ok) throw Error(v.error || 'error');
          return v.result;
        },
        { op, input }
      );
    }
    await fn({ browser, page, context, auth, guest, url, btn, route, snap, login, out, errors, clean, call });
    if (errors.length) throw Error('Observed ' + errors.length + ' unexpected browser errors');
  } catch (e) {
    console.error(clean(e.stack || e.message).slice(0, 1300));
    process.exitCode = 1;
  } finally {
    await browser?.close();
    tunnel.kill();
  }
}
module.exports = { lab };
if (require.main === module)
  lab(async ({ page, btn, route, login, snap, clean, call }) => {
    await login();
    if (await btn('知道了').count()) await btn('知道了').click();
    await snap('lab-home');
    for (const name of [
      'sites',
      'certs',
      'dns',
      'templates',
      'runtime',
      'apps',
      'database',
      'docker',
      'vm',
      'files',
      'monitor',
      'firewall',
      'process',
      'ssh',
      'disks',
      'network',
      'terminal',
      'tasks',
      'tools',
      'waf',
      'nodes',
      'reports',
      'analytics',
      'sync',
      'integrity',
      'ha',
      'appearance',
      'logs',
      'settings',
    ]) {
      await route(name);
      const visible = await page.locator('.page-body').innerText();
      console.log(
        name,
        visible.includes('未能完成请求') || visible.includes('未就绪')
          ? clean(visible.trim().slice(0, 170))
          : 'OK ' + visible.length
      );
      if (['docker', 'vm', 'files', 'apps', 'monitor', 'database'].includes(name)) await snap('lab-' + name);
    }
    await btn('退出登录').click();
    await page.locator('#access').waitFor();
  }).catch((e) => {
    console.error('Lab browser could not be launched', e.code || e.name);
    process.exitCode = 1;
  });
