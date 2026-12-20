// Standard six-digit, 30 second TOTP. All QR encoding is local.
// Enrollment data remains bound to the initiating session until a code is verified.
import { lstatSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import OTPAuth from '../vendor/otp.cjs';
import { atomic, ensure, Notice } from './base.mjs';
import { token } from '../security.mjs';

const { TOTP, Secret, qr } = OTPAuth;
const otp = (secret, host) => new TOTP({ issuer: 'mypanel', label: host, secret, digits: 6, period: 30 });
const problem = () => new Notice('无法验证动态码设置。请在可信服务器终端检查磁盘、权限和时间。', 503);

function matchCode(state, value, now) {
  if (typeof value !== 'string' || !/^[0-9]{6}$/.test(value)) return false;
  const verifier = otp(state.secret, 'mypanel');
  const delta = verifier.validate({ token: value, timestamp: now, window: 1 });
  if (delta === null) return false;
  const counter = verifier.counter({ timestamp: now }) + delta;
  // Never accept a previously used step, even after restarting the service.
  if (counter <= state.last) return false;
  state.last = counter;
  return true;
}
function symbol(uri) {
  const item = qr(0, 'M');
  item.addData(uri);
  item.make();
  const width = item.getModuleCount();
  return Array.from({ length: width }, (_, y) =>
    Array.from({ length: width }, (_, x) => (item.isDark(y, x) ? '1' : '0')).join(''),
  );
}
export class Authenticator {
  constructor(dir, host, now = Date.now) {
    this.file = join(dir, 'authenticator.json');
    this.host = host;
    this.now = now;
    this.challenges = new Map();
  }
  read() {
    try {
      const meta = lstatSync(this.file, { throwIfNoEntry: false });
      if (!meta) return null;
      if (
        !meta.isFile() ||
        meta.size > 2048 ||
        (process.platform === 'linux' && ((meta.mode & 0o077) !== 0 || meta.uid !== process.getuid()))
      )
        throw problem();
      const item = JSON.parse(readFileSync(this.file, 'utf8'));
      if (
        item?.version !== 1 ||
        typeof item.secret !== 'string' ||
        !/^[A-Z2-7]{32}$/.test(item.secret) ||
        !Number.isSafeInteger(item.last) ||
        item.last < 0
      )
        throw problem();
      return item;
    } catch {
      throw problem();
    }
  }
  save(item) {
    try {
      atomic(this.file, JSON.stringify(item) + '\n', 0o600);
    } catch {
      throw problem();
    }
  }
  get enabled() {
    return !!this.read();
  }
  begin(session) {
    ensure(!this.enabled, '动态码已启用，请刷新。', 409);
    const secret = new Secret({ size: 20 });
    const ref = token(18);
    const matrix = symbol(otp(secret, this.host).toString());
    session.enroll = { ref, secret: secret.base32, until: this.now() + 300000, tries: 0 };
    return { ref, secret: secret.base32, matrix };
  }
  cancel(session, ref) {
    if (session.enroll?.ref === ref) delete session.enroll;
  }
  activate(session, { ref, code }) {
    const temp = session.enroll;
    ensure(!this.enabled, '动态码已启用，请刷新。', 409);
    ensure(
      temp && ref === temp.ref && temp.until > this.now() && temp.tries < 5,
      '绑定已失效，请重新开始。',
      409,
    );
    temp.tries++;
    const row = { version: 1, secret: temp.secret, last: 0 };
    ensure(matchCode(row, code, this.now()), '动态码无效，请同步时间后再试。', 403);
    this.save(row);
    delete session.enroll;
    this.challenges.clear();
  }
  check(code) {
    const item = this.read();
    if (!item || !matchCode(item, code, this.now())) return false;
    this.save(item);
    return true;
  }
  disable(code) {
    ensure(this.check(code), '动态码无效或已使用，请输入下一组动态码。', 403);
    try {
      unlinkSync(this.file);
    } catch {
      throw problem();
    }
    this.challenges.clear();
  }
  issue(peer, host) {
    for (const [key, item] of this.challenges) if (item.until <= this.now()) this.challenges.delete(key);
    if (this.challenges.size >= 32) this.challenges.delete(this.challenges.keys().next().value);
    const ref = token(24);
    this.challenges.set(ref, { peer, host, until: this.now() + 90000, tries: 0 });
    return ref;
  }
  finish(peer, host, ref, code) {
    const value = this.challenges.get(ref);
    if (!value || value.peer !== peer || value.host !== host || value.until <= this.now()) return false;
    if (++value.tries >= 3) this.challenges.delete(ref);
    if (!this.check(code)) return false;
    this.challenges.delete(ref);
    return true;
  }
}
