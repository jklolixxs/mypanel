import { ensure, id, record } from './base.mjs';

// Alert records are collected by the service even when the console is closed.
// One open incident per rule. Acknowledgement silences it until the rule clears.
export class Alerts {
  constructor(store, collect) {
    this.store = store;
    this.collect = collect;
    this.rows = store.get('incidents');
    this.last = 0;
    this.error = false;
    this.active = true;
  }
  start() {
    const sample = () =>
      this.scan().catch(() => {
        this.error = true;
      });
    this.warmup = setTimeout(sample, 6000);
    this.timer = setInterval(sample, 60000);
    this.warmup.unref();
    this.timer.unref();
  }
  close() {
    this.active = false;
    clearTimeout(this.warmup);
    clearInterval(this.timer);
  }
  count() {
    return this.rows.filter((x) => !x.resolved && !x.ack).length;
  }
  save(rows) {
    // Keep every open incident, then the latest 300 resolved ones.
    const open = rows.filter((x) => !x.resolved),
      closed = rows.filter((x) => x.resolved).sort((a, b) => b.resolved - a.resolved);
    this.rows = this.store.set('incidents', open.concat(closed.slice(0, 300)));
    this.error = false;
  }
  observe(report) {
    const at = report.at;
    const next = new Map(report.alerts.map((x) => [x.key || x.topic, x]));
    const rows = this.rows.map((r) => ({ ...r }));
    let changed = false;
    for (const current of rows) {
      if (current.resolved) continue;
      const alert = next.get(current.key);
      if (!alert) {
        if (report.missing?.includes(current.key)) continue;
        current.resolved = at;
        changed = true;
        continue;
      }
      next.delete(current.key);
      if (current.detail !== alert.detail && at - current.at >= 60000) {
        current.detail = alert.detail;
        current.at = at;
        changed = true;
      }
    }
    for (const [key, alert] of next) {
      const { topic, detail, link } = alert;
      rows.unshift({ id: id(), key, topic, detail, link, started: at, at });
      changed = true;
    }
    if (changed) this.save(rows);
    this.error = false;
    this.last = at;
    return this.list();
  }
  list() {
    return { rows: this.rows, at: this.last, unread: this.count(), error: this.error };
  }
  scan() {
    if (!this.pending)
      this.pending = Promise.resolve()
        .then(this.collect)
        .then((report) => (this.active ? this.observe(report) : this.list()))
        .finally(() => {
          this.pending = null;
        });
    return this.pending;
  }
  async handle(op, p) {
    if (op === 'list') return p.refresh === true ? this.scan() : this.list();
    ensure(op === 'ack', '告警操作无效。');
    const r = record(this.rows, p.id);
    ensure(!r.resolved, '这条告警已经恢复，请刷新。', 409);
    this.save(this.rows.map((x) => (x === r ? { ...x, ack: Date.now() } : x)));
    return this.list();
  }
}
