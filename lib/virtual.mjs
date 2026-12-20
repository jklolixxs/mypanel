import fs from 'node:fs';
import { join, basename } from 'node:path';
import { run, text, ensure, one, number, slug, id, record, match, Notice, atomic } from './base.mjs';

const vmName = (v) => match(v, /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,80}$/, '虚拟资源名称无效。');
const lines = (v) => v.split(/\n/).filter(Boolean);
const table = (v) =>
  v
    .split(/\n/)
    .slice(2)
    .map((x) => x.trim().split(/\s{2,}/))
    .filter((x) => x[0]);
const dir = '/var/lib/libvirt/images';
const fsName = (name) =>
  match(
    name,
    /^[A-Za-z0-9][A-Za-z0-9_.-]{0,97}\.(?:qcow2|iso|img|raw)$/,
    '镜像名应为 ISO、QCOW2、IMG 或 RAW 文件。'
  );
const schema = (p) => ({
  name: slug(p.name),
  memory: number(p.memory, 128, 262144, '内存'),
  cores: number(p.cores, 1, 128, 'CPU'),
  size: number(p.size, 1, 4096, '磁盘'),
  network: p.network ? vmName(p.network) : '',
});
export class Virtual {
  constructor(store, root) {
    this.store = store;
    this.root = root;
  }
  run(...args) {
    return run('virsh', ['-c', 'qemu:///system', ...args], {
      timeout: 35000,
      failure: (err) =>
        /failed to connect/.test(err)
          ? '请安装并启动 libvirt 的 QEMU 系统服务。'
          : 'libvirt 未接受操作，请检查虚拟化支持、资源、设备和当前状态。',
    });
  }
  async xml(action, str) {
    const f = join(this.root, 'vm-' + id() + '.xml');
    try {
      atomic(f, str);
      return await this.run(action, f);
    } finally {
      fs.rmSync(f, { force: true });
    }
  }
  images() {
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((f) => f.isFile() && /\.(iso|qcow2|img|raw)$/.test(f.name))
      .map((f) => {
        const stat = fs.statSync(join(dir, f.name));
        return { name: f.name, size: stat.size, actual: stat.blocks * 512, at: stat.mtimeMs };
      });
  }
  async network() {
    return table(await this.run('net-list', '--all')).map(([name, state, auto, persistent]) => ({
      name,
      state,
      auto,
      persistent,
    }));
  }
  async vms() {
    const list = table(await this.run('list', '--all')).map(([id, name, state]) => ({ id, name, state }));
    for (let i = 0; i < Math.min(list.length, 60); i += 5) {
      await Promise.all(
        list.slice(i, i + 5).map(async (row) => {
          const detail = await this.run('dominfo', vmName(row.name)).catch(() => '');
          row.memory = Number(detail.match(/Max memory:\s+(\d+)/)?.[1] || 0) * 1024;
          row.cores = Number(detail.match(/CPU\(s\):\s+(\d+)/)?.[1] || 0);
          row.auto = detail.match(/Autostart:\s+(\S+)/)?.[1];
        })
      );
    }
    return list;
  }
  async create(p) {
    const spec = schema(p),
      name = 'mp-' + spec.name,
      iso = fsName(p.iso);
    ensure(
      iso.endsWith('.iso') && this.images().some((v) => v.name === iso),
      '请先由管理员放置可信安装 ISO。'
    );
    const disk = join(dir, name + '.qcow2');
    ensure(
      !fs.lstatSync(disk, { throwIfNoEntry: false }) && !(await this.vms()).some((x) => x.name === name),
      '同名虚拟机或磁盘已存在。'
    );
    const driver = fs.existsSync('/dev/kvm') && p.software !== true ? 'kvm' : 'qemu';
    if (spec.network)
      ensure(
        (await this.network()).some((x) => x.name === spec.network && x.state === 'active'),
        '请选择已启用的网络。'
      );
    await run('qemu-img', ['create', '-f', 'qcow2', disk, spec.size + 'G']);
    const xml =
      '<domain type="' +
      driver +
      '"><name>' +
      name +
      '</name><memory unit="MiB">' +
      spec.memory +
      '</memory><vcpu>' +
      spec.cores +
      '</vcpu>' +
      '<os><type arch="x86_64">hvm</type><boot dev="hd"/><boot dev="cdrom"/></os><features><acpi/><apic/></features><devices>' +
      '<disk type="file" device="disk"><driver name="qemu" type="qcow2"/><source file="' +
      disk +
      '"/><target dev="vda" bus="virtio"/></disk>' +
      '<disk type="file" device="cdrom"><driver name="qemu" type="raw"/><source file="' +
      dir +
      '/' +
      iso +
      '"/><target dev="hda" bus="ide"/><readonly/></disk>' +
      (spec.network
        ? '<interface type="network"><source network="' +
          spec.network +
          '"/><model type="virtio"/></interface>'
        : '') +
      '<graphics type="vnc" port="-1" autoport="yes" listen="127.0.0.1"/><console type="pty"/></devices></domain>';
    try {
      await this.xml('define', xml);
    } catch (e) {
      if (!(await this.vms()).some((x) => x.name === name)) fs.rmSync(disk, { force: true });
      throw e;
    }
    return { name };
  }
  async handle(op, p) {
    if (op === 'overview') {
      const kvm = fs.existsSync('/dev/kvm'),
        present = fs.existsSync('/usr/bin/virsh');
      if (!present) return { ready: false, kvm, error: '未安装 virsh。请准备 libvirt 和 QEMU。' };
      try {
        const [rows, pools, networks] = await Promise.all([
          this.vms(),
          this.handle('pools', {}),
          this.network(),
        ]);
        return { ready: true, kvm, rows, pools, networks, images: this.images() };
      } catch (e) {
        return { ready: false, kvm, error: e.message };
      }
    }
    if (op === 'list') return this.vms();
    if (op === 'images') return this.images();
    if (op === 'networks') return this.network();
    if (op === 'pools')
      return table(await this.run('pool-list', '--all', '--details')).map(
        ([name, state, auto, persistent, capacity, allocation, available]) => ({
          name,
          state,
          auto,
          persistent,
          capacity,
          allocation,
          available,
        })
      );
    if (op === 'templates') return this.store.get('vm-templates');
    if (op === 'templateSave') {
      const rows = this.store.get('vm-templates'),
        item = { ...schema(p), id: id() };
      this.store.set('vm-templates', [item, ...rows]);
      return item;
    }
    if (op === 'templateDelete') {
      const rows = this.store.get('vm-templates'),
        item = record(rows, p.id);
      this.store.set(
        'vm-templates',
        rows.filter((v) => v !== item)
      );
      return {};
    }
    if (op === 'create') return this.create(p);
    if (op === 'networkCreate') {
      const name = 'mp-' + slug(p.name);
      ensure(!(await this.network()).some((x) => x.name === name), '该网络已存在。');
      const block = '192.168.' + number(p.block, 2, 250, '网段');
      await this.xml(
        'net-define',
        '<network><name>' +
          name +
          '</name><forward mode="nat"/><ip address="' +
          block +
          '.1" netmask="255.255.255.0"><dhcp><range start="' +
          block +
          '.20" end="' +
          block +
          '.220"/></dhcp></ip></network>'
      );
      return {};
    }
    if (op === 'poolCreate') {
      const name = 'mp-' + slug(p.name);
      ensure(!(await this.handle('pools', {})).some((x) => x.name === name), '存储池名称已存在。');
      const path = join('/var/lib/libvirt', name);
      ensure(
        fs.existsSync('/var/lib/libvirt') && !fs.lstatSync(path, { throwIfNoEntry: false }),
        '存储目录冲突或不可用。'
      );
      fs.mkdirSync(path, { mode: 0o750 });
      await this.run('pool-define-as', name, 'dir', '--target', path);
      return {};
    }
    if (op === 'manage') {
      const name = vmName(p.name),
        action = one(p.action, [
          'start',
          'shutdown',
          'reboot',
          'suspend',
          'resume',
          'autostart',
          'manual',
          'undefine',
          'info',
          'net-start',
          'net-destroy',
          'net-autostart',
          'net-undefine',
          'pool-start',
          'pool-destroy',
          'pool-refresh',
          'pool-autostart',
          'pool-undefine',
        ]);
      if (action === 'info') return this.run('dominfo', name);
      if (action.endsWith('undefine') || action.endsWith('destroy'))
        ensure(name.startsWith('mp-'), '只允许停用或取消定义 mypanel 新建的网络、池或虚拟机。');
      if (action === 'manual') await this.run('autostart', name, '--disable');
      else await this.run(action, name);
      return {};
    }
    throw new Notice('虚拟机操作不可用。');
  }
}
