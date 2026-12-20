import {
  C,
  E,
  D,
  small,
  code,
  row,
  stack,
  split,
  kv,
  stamp,
  duration,
  bytes,
  icon,
  b,
  ib,
  link,
  go,
  reload,
  pane,
  status,
  tip,
  empty,
  toast,
  onLeave,
  api,
  modal,
  show,
  field,
  opt,
  check,
  area,
  form,
  confirmAction,
  change,
  remove,
  failed,
  fileData,
  download,
  copy,
  actions,
  toolbar,
  navTabs,
  table,
  chartNumber,
  usePage,
  meter,
} from './common.js';
const host = (op, p = {}) => api('host.' + op, p);
const jump = (path = '') => go('files', { path });
export async function files() {
  const path = C.params.path || '',
    rel = (name) => (path ? path + '/' + name : name);
  const data = await api('files.list', { path });
  const parent = path.split('/').slice(0, -1).join('/');
  function newDir() {
    form('新建目录', [field('name', '目录名')], (p) => change('files.mkdir', { ...p, path }, '目录已创建'));
  }
  function edit(x, content = {}) {
    const spec = [
      field('name', '文件名', x?.name || '', 'text', { disabled: !!x }),
      area('data', 'UTF-8 内容', content.data || '', { required: false, rows: 19, mono: true }),
    ];
    form(
      x ? '编辑文件' : '新建文件',
      spec,
      (p) =>
        change(
          x ? 'files.write' : 'files.create',
          { ...p, path: x ? rel(x.name) : path, hash: content.hash },
          '文件已保存'
        ),
      { size: 'large' }
    );
  }
  async function transmit(name, dialog, progress, file = null, label = name) {
    const upload = !!file;
    if (upload && file.size > 134217728) throw Error('上传文件不可超过 128 MiB。');
    const task = await api('transfer.begin', { upload, path: rel(name), size: file?.size });
    const parts = [];
    let offset = 0,
      complete = false;
    const active = () => {
      if (!dialog.open || !C.session) throw new DOMException('已取消', 'AbortError');
    };
    try {
      progress(label, offset, task.size);
      while (offset < task.size) {
        active();
        const data = upload ? await fileData(file.slice(offset, offset + task.block)) : undefined;
        const result = await api('transfer.chunk', { ref: task.ref, offset, data });
        if (!upload) parts.push(Uint8Array.from(atob(result.data), (c) => c.charCodeAt(0)));
        offset = result.offset;
        progress(label, offset, task.size);
      }
      active();
      await api('transfer.finish', { ref: task.ref, offset });
      complete = true;
      if (!upload) download(name, new Blob(parts));
    } finally {
      if (!complete && C.session) await api('transfer.abort', { ref: task.ref }, true).catch(() => {});
    }
  }
  function upload() {
    const area = D('');
    form(
      '上传文件',
      [
        field('file', '选择文件', '', 'file', {
          multiple: true,
          hint: '支持多选，单文件上限 128 MiB。不会覆盖同名文件。',
        }),
        area,
      ],
      async (p, m) => {
        if (p.file.length > 60) throw Error('一次最多选择 60 个文件。');
        if (p.file.some((f) => f.size > 134217728)) throw Error('单文件大小超过 128 MiB。');
        const conflict = p.file.find((f) => data.rows.some((x) => x.name === f.name));
        if (conflict) throw Error('已存在同名项目 ' + conflict.name);
        area.replaceChildren();
        const progress = meter(area);
        for (const [i, file] of p.file.entries()) {
          if (!m.dialog.open) break;
          try {
            await transmit(
              file.name,
              m.dialog,
              progress,
              file,
              i + 1 + ' / ' + p.file.length + '　' + file.name
            );
          } catch (e) {
            if (i) toast('前 ' + i + ' 个文件已上传，重新打开目录可查看。');
            throw e;
          }
        }
        if (m.dialog.open) {
          toast('已上传 ' + p.file.length + ' 个文件');
          reload();
        }
      },
      {
        submit: '上传',
        pending: '正在上传…',
        onClose: () => {
          if (area.firstChild && C.route === 'files') refreshIfNeeded();
        },
      }
    );
    const serial = C.version;
    function refreshIfNeeded() {
      if (C.session && C.version === serial) reload();
    }
  }
  async function saveFile(x) {
    const area = D(''),
      m = modal('下载文件', area, { size: 'small' });
    m.foot.append(b('取消', m.close));
    try {
      await transmit(x.name, m.dialog, meter(area));
    } finally {
      m.close();
    }
  }
  const openUploads = () => jump('uploads');
  function extract(x) {
    const name = x.name
      .slice(0, -4)
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '-')
      .slice(0, 26);
    form(
      '解压 ZIP',
      [field('name', 'uploads 下的新目录', /^[a-z]/.test(name) ? name : 'site-files')],
      (p) => change('archive.extract', { path: rel(x.name), ...p }, '解压完成', (r) => jump(r.dest)),
      {
        submit: '解压到新目录',
        intro: '压缩包和解压后内容各不超过 32 MiB，单文件最大 4 MiB，最多 3000 项。解压后请核对文件再发布。',
      }
    );
  }
  function pack(folder) {
    form(
      '打包为 ZIP',
      [field('name', '压缩包名称（不含扩展名）', 'export-' + Date.now().toString().slice(-7))],
      (p) => change('archive.pack', { path: folder, ...p }, '已打包到 uploads', openUploads),
      {
        intro: '将所选目录下的文件打包到 uploads，保留原目录。大小限制 32 MiB，单文件上限 4 MiB。',
        submit: '打包',
      }
    );
  }
  async function publish() {
    const sites = (await api('sites.list')).rows.filter((x) => !x.locked && x.type === 'static');
    if (!sites.length) {
      toast('请先创建静态站点或解除站点写保护。', 'error');
      return;
    }
    form(
      '发布到静态网站',
      [
        opt('site', '发布到', [
          ['', '选择目标站点'],
          ...sites.map((x) => [x.id, x.name + ' · ' + x.domains[0]]),
        ]),
        check('approve', '确认将当前目录的内容发布到选定网站', false, { required: true }),
      ],
      async (p) => {
        const result = await api('archive.publish', { site: p.site, path });
        const modal = show(
          '已发布 ' + result.count + ' 个文件',
          stack(
            tip('上一版内容保留在独立目录中，可从该目录重新发布。', 'success'),
            code(result.prior),
            actions(
              b('查看上一版', () => jump(result.prior)),
              b('网站管理', () => go('sites'), 'primary')
            )
          )
        );
      },
      {
        submit: '确认发布',
        intro: tip(
          '将以 ' + path + ' 下的文件替换整个网站目录。原目录会保留在 uploads 中，便于回退。',
          'warn'
        ),
      }
    );
  }
  const trash = async () => {
    const body = D('stack');
    const m = show('回收站', body, 'large');
    const load = async () => {
      const items = await api('files.trash');
      body.replaceChildren(
        table(
          [
            ['原始路径', 'path'],
            ['删除时间', (v) => stamp(v.at, true), 'at'],
            [
              '操作',
              (v) =>
                actions(
                  link('恢复', () => change('files.restore', { id: v.id }, '已恢复文件')),
                  link(
                    '彻底删除',
                    () =>
                      remove(
                        '彻底删除',
                        '确认永久删除此项目和全部子文件。',
                        'files.purge',
                        { id: v.id },
                        v.path,
                        load
                      ),
                    'danger'
                  )
                ),
            ],
          ],
          items,
          { empty: '回收站是空的' }
        )
      );
    };
    await load();
  };
  const rename = (x) =>
    form('重命名', [field('name', '新名称', x.name)], (p) =>
      change('files.rename', { ...p, path: rel(x.name) }, '已重命名')
    );
  const move = (x, op) =>
    form(
      op === 'copy' ? '复制文件' : '移动项目',
      [
        field('to', '目标路径', rel(x.name), 'text', {
          hint: '相对于工作目录的完整路径。目标目录必须已存在。',
        }),
      ],
      (p) => change('files.' + op, { ...p, path: rel(x.name) }, '操作完成')
    );
  const open = async (x) =>
    x.dir ? jump(rel(x.name)) : edit(x, await api('files.read', { path: rel(x.name) }));
  const pathbar = D(
    'browser-path',
    b('工作目录', () => jump(), 'link', 'folder-open'),
    ...path
      .split('/')
      .filter(Boolean)
      .flatMap((name, i) => [
        icon('chevron-right', 14),
        link(name, () =>
          jump(
            path
              .split('/')
              .slice(0, i + 1)
              .join('/')
          )
        ),
      ])
  );
  return stack(
    pane(
      null,
      stack(
        pathbar,
        small('仅管理 /opt/mypanel/data/files。sites 存放网站文件，uploads 存放上传和恢复内容。')
      )
    ),
    table(
      [
        ['名称', (x) => b(x.name, () => open(x), 'link folder-link', x.dir ? 'folder' : 'file'), 'name'],
        ['大小', (x) => (x.dir ? '目录' : bytes(x.size)), 'size'],
        ['权限', 'mode'],
        ['修改时间', (x) => stamp(x.mtime), 'mtime'],
        [
          '操作',
          (x) => {
            const protectedPath =
              (!path && ['sites', 'uploads'].includes(x.name)) ||
              (path === 'sites' && data.managed.includes(x.name));
            return actions(
              link(x.dir ? '打开' : '编辑', () => open(x)),
              !x.dir && link('下载', () => saveFile(x)),
              !x.dir && x.name.toLowerCase().endsWith('.zip') && link('解压', () => extract(x)),
              x.dir && path && link('打包', () => pack(rel(x.name))),
              !protectedPath && [
                link('改名', () => rename(x)),
                link('移动', () => move(x, 'move')),
                !x.dir && link('复制', () => move(x, 'copy')),
                link(
                  '删除',
                  () =>
                    remove('移动到回收站', rel(x.name) + ' 将从当前目录移出。', 'files.delete', {
                      path: rel(x.name),
                    }),
                  'danger'
                ),
              ]
            );
          },
        ],
      ],
      data.rows,
      {
        tools: toolbar(
          !!path && ib('arrow-left', '上一级', () => jump(parent)),
          b('上传', upload, 'primary', 'upload'),
          b('新建文件', () => edit(), '', 'file-plus'),
          b('新建目录', newDir, '', 'folder-plus'),
          b('回收站', trash, '', 'trash-2'),
          path.startsWith('uploads/') &&
            data.rows.some((x) => !x.dir && x.name === 'index.html') &&
            b('发布到网站', publish, 'secondary', 'globe')
        ),
        empty: '此目录为空',
        hint: '可以新建或上传文件。',
      }
    )
  );
}
async function processes() {
  const rows = await api('system.process');
  async function detail(x) {
    const p = await host('process.detail', { pid: x.pid });
    const m = show(
      x.name + ' · PID ' + x.pid,
      stack(
        kv([
          ['用户', x.user],
          ['占用内存', bytes(x.rss)],
          ['平均 CPU', x.cpu + '%'],
          ['运行时间', duration(x.age)],
        ]),
        E('pre', 'output', p.status),
        p.protected
          ? tip('系统和管理进程受保护。')
          : b(
              '结束进程',
              () =>
                remove(
                  '向进程发送 SIGTERM',
                  '确认 PID 和启动标记后请求进程正常退出。',
                  'host.process.terminate',
                  { pid: x.pid, start: p.start, name: x.name },
                  String(x.pid)
                ),
              'danger'
            )
      )
    );
  }
  return table(
    [
      ['PID', 'pid'],
      ['进程名称', 'name'],
      ['用户', 'user'],
      ['CPU', (v) => v.cpu + '%', 'cpu'],
      ['内存', (v) => bytes(v.rss), 'rss'],
      ['状态', 'state'],
      ['运行时长', (v) => duration(v.age), 'age'],
      ['操作', (x) => link('详情', () => detail(x))],
    ],
    rows,
    {
      tools: toolbar(
        b('刷新', reload, 'primary', 'refresh-cw'),
        small('按平均 CPU 排序，最多显示 1500 条。')
      ),
      empty: '未读取到 Linux 进程。',
    }
  );
}
async function firewall() {
  const info = await host('firewall.status');
  const create = () =>
    form(
      '添加入站规则',
      [
        opt('decision', '策略', [
          ['allow', '允许'],
          ['deny', '拒绝'],
        ]),
        field('source', '来源地址', 'any', 'text', { hint: 'IP 或 CIDR，允许规则可用 any。' }),
        opt('proto', '协议', ['tcp', 'udp']),
        field('port', '端口', '', 'number', { min: 1, max: 65535 }),
      ],
      async (values, form) => {
        const result = await host('firewall.preview', values);
        confirmAction(
          '确认防火墙规则',
          stack(code('ufw ' + result.args.join(' ')), small('仅写入本机 UFW，不自动启用或清空防火墙。')),
          () => change('host.firewall.add', values, '规则已写入'),
          { submit: '应用规则' }
        );
        return false;
      },
      { submit: '预览规则', intro: 'SSH 和面板端口不能在这里修改。Docker 端口和云端规则需要另行核对。' }
    );
  return stack(
    pane('UFW 状态', E('pre', 'output', info.summary), b('添加规则', create, 'primary', 'plus')),
    pane(
      '面板创建的规则',
      table(
        [
          ['操作', (x) => (x.decision === 'allow' ? '允许' : '拒绝')],
          ['端口', 'port'],
          ['协议', 'proto'],
          ['来源', 'source'],
          [
            '移除',
            (x) =>
              link(
                '移除',
                () => remove('移除 UFW 规则', x.args.join(' '), 'host.firewall.remove', { id: x.id }),
                'danger'
              ),
          ],
        ],
        info.mine,
        { simple: true, empty: '没有由面板创建的规则' }
      )
    ),
    pane('已配置规则', E('pre', 'output', info.added))
  );
}
async function ssh() {
  const { settings: s, ports, sessions, managed } = await host('ssh.status');
  const tune = () =>
    form(
      '调整 SSH 会话参数',
      [
        field('tries', '认证重试次数', s.maxauthtries || 6, 'number', { min: 3, max: 10 }),
        field('grace', '等待登录（秒）', s.logingracetime || 120, 'number', { min: 30, max: 600 }),
        field('alive', '客户端保活间隔（秒）', +s.clientaliveinterval || 60, 'number', {
          min: 15,
          max: 3600,
        }),
        field('count', '保活次数上限', s.clientalivecountmax || 3, 'number', { min: 2, max: 20 }),
      ],
      (p) => change('host.ssh.tune', p, 'SSH 配置已更新'),
      {
        intro: tip(
          '只调整会话参数，不更改登录端口和认证方式。保留现有 SSH 连接，确认 sshd -t 通过后重载服务。',
          'warn'
        ),
        submit: '校验并应用',
      }
    );
  return stack(
    pane(
      'SSH 服务',
      kv([
        ['端口', ports.join('、')],
        ['公钥验证', s.pubkeyauthentication],
        ['密码认证', s.passwordauthentication],
        ['Root 登录', s.permitrootlogin],
        ['最大重试', s.maxauthtries],
        ['登录等待', s.logingracetime + ' 秒'],
        ['保活间隔', s.clientaliveinterval + ' 秒'],
        ['保活次数', s.clientalivecountmax],
        ['TCP 转发', s.allowtcpforwarding],
      ]),
      actions(
        b('调整会话', tune, 'primary', 'settings'),
        managed &&
          b('撤销调整', () =>
            confirmAction('还原 SSH 配置', '仅移除 mypanel 写入的保活和重试配置。', () =>
              change('host.ssh.reset', {}, '已撤销调整')
            )
          )
      )
    ),
    pane(
      '活跃会话',
      E('pre', 'output', sessions || '当前没有终端用户。'),
      actions(
        b('打开终端', () => go('terminal')),
        b('SSH 记录', async () => show('SSH 服务日志', await host('ssh.logs'), 'large'))
      )
    )
  );
}
const percent = (values) => (values?.[1] ? chartNumber((100 * values[0]) / values[1]) + '%' : '—');
const limitRow = (rule, edit) =>
  actions(
    link(rule ? '调整提醒' : '设置提醒', edit),
    rule &&
      link(
        '移除提醒',
        () =>
          remove(
            '移除用量提醒',
            '移除该提醒和累计用量。不会更改主机内的设备、文件或流量。',
            'usage.delete',
            { id: rule.id },
            rule.target
          ),
        'danger'
      )
  );
async function disks() {
  const [mounts, rules] = await Promise.all([api('system.disks'), api('usage.list')]);
  const root = stack(),
    defined = rules.rows.filter((r) => r.type === 'disk');
  const edit = (x, rule = {}) =>
    form(
      '分区用量提醒 · ' + x.path,
      [
        field('threshold', '空间使用率阈值（%）', rule.threshold || 85, 'number', { min: 1, max: 100 }),
        field('inode', 'inode 使用率阈值（%）', rule.inode || 90, 'number', { min: 1, max: 100 }),
      ],
      (p) => change('usage.save', { ...p, type: 'disk', target: x.path }, '已更新分区提醒'),
      { intro: '在概览与巡检报告中提示空间不足、inode 不足或挂载点消失。' }
    );
  const orphaned = defined.filter((v) => !mounts.some((x) => x.path === v.target && x.source === v.device));
  root.append(
    pane(
      '已挂载分区',
      stack(
        table(
          [
            ['设备', 'source'],
            ['挂载点', 'path'],
            ['文件系统', 'type'],
            ['容量', (x) => bytes(x.usage?.[1])],
            ['已使用', (x) => bytes(x.usage?.[0])],
            ['剩余可用', (x) => bytes(x.usage?.[2])],
            ['空间占比', (x) => percent(x.usage)],
            ['inode', (x) => percent(x.inodes)],
            [
              '操作',
              (x) => {
                const rule = defined.find((v) => v.target === x.path);
                return stack(
                  rule && small('空间 ' + rule.threshold + '% · inode ' + rule.inode + '%'),
                  limitRow(rule, () => edit(x, rule))
                );
              },
            ],
          ],
          mounts,
          { simple: true }
        ),
        ...orphaned.map((x) =>
          tip(
            split(
              x.target + ' 挂载点或设备已变化。',
              link('移除提醒', () => remove('移除提醒', x.target, 'usage.delete', { id: x.id }), 'danger')
            ),
            'warn'
          )
        )
      ),
      toolbar(
        b('监测磁盘 IO', () => go('monitor', { mode: 'io' }), '', 'activity'),
        b('刷新', reload, '', 'refresh-cw')
      )
    )
  );
  try {
    const devices = await host('system.disks');
    const flatten = (items) => items.flatMap((x) => [x, ...flatten(x.children || [])]);
    root.append(
      pane(
        '块设备',
        table(
          [
            ['名称', 'name'],
            ['类型', 'type'],
            ['容量', (x) => bytes(x.size), 'size'],
            ['挂载点', 'mountpoint'],
            ['文件系统', 'fstype'],
            ['型号', 'model'],
            [
              '操作',
              (x) =>
                x.type === 'disk'
                  ? actions(
                      link('健康检测', async () =>
                        show('SMART 健康状态', await host('system.diskHealth', { name: x.name }), 'large')
                      ),
                      link('监控', () => go('monitor', { mode: 'io', device: x.name }))
                    )
                  : '—',
            ],
          ],
          flatten(devices),
          { simple: true }
        )
      )
    );
  } catch (e) {
    root.append(failed(e));
  }
  return root;
}
async function network() {
  const [{ interfaces, routes, dns }, rules, m] = await Promise.all([
    api('system.network'),
    api('usage.list'),
    api('home.metrics'),
  ]);
  const defined = rules.rows.filter((v) => v.type === 'network');
  const edit = (target, x = {}) =>
    form(
      '流量提醒 · ' + target,
      [
        opt(
          'cycle',
          '统计周期',
          [
            ['month', '每月'],
            ['day', '每日'],
          ],
          x.cycle || 'month'
        ),
        opt(
          'direction',
          '统计方向',
          [
            ['both', '上行与下行合计'],
            ['tx', '仅上行'],
            ['rx', '仅下行'],
          ],
          x.direction || 'both'
        ),
        field('gib', '流量额度（GiB）', x.limit ? x.limit / 2 ** 30 : 100, 'number', {
          min: 1,
          max: 1000000,
        }),
        field('threshold', '触发告警的比例（%）', x.threshold || 80, 'number', { min: 1, max: 100 }),
      ],
      (p) => change('usage.save', { type: 'network', target, ...p }, '流量提醒已更新'),
      {
        intro:
          '从启用时开始累计。按服务器日历重置，切换周期会重新计数。仅用于用量提醒，不限速。重启和采样间隔可能产生误差。',
      }
    );
  const speed = (value) => (Number.isFinite(value) ? bytes(value) + '/s' : '—');
  const targets = interfaces.filter(
    (x) => !x.name.startsWith('veth') && x.name !== 'lo' && !/^(br-|docker|virbr)/.test(x.name)
  );
  const main = stack(
    pane(
      '网卡',
      table(
        [
          ['设备', 'name'],
          ['状态', (x) => status(x.state || '—', x.state === 'up' ? 'ok' : '')],
          ['地址', (x) => x.ips.join(' · ')],
          ['MTU', 'mtu'],
          ['上行', (x) => speed(m.net?.[x.name]?.[0])],
          ['下行', (x) => speed(m.net?.[x.name]?.[1])],
          [
            '操作',
            (x) =>
              actions(
                link('详情', () =>
                  show(
                    x.name,
                    kv([
                      ['地址', x.ips.join('、')],
                      ['MAC', x.mac],
                      ['已发送', bytes(x.tx)],
                      ['已接收', bytes(x.rx)],
                    ])
                  )
                ),
                link('监测', () => go('monitor', { mode: 'net', device: x.name })),
                x.name !== 'lo' &&
                  link('流量提醒', () =>
                    edit(
                      x.name,
                      defined.find((v) => v.target === x.name)
                    )
                  )
              ),
          ],
        ],
        interfaces,
        { simple: true, size: 10 }
      ),
      toolbar(
        b('连接统计', async () => show('连接统计', await host('system.connections'))),
        b('监听端口', async () => show('TCP / UDP 监听', await host('system.ports'), 'large')),
        ib('refresh-cw', '刷新网卡', reload)
      )
    ),
    pane(
      '流量额度',
      table(
        [
          ['设备', 'target'],
          ['周期', 'period'],
          ['累计上行', (x) => bytes(x.totals[0])],
          ['累计下行', (x) => bytes(x.totals[1])],
          ['额度', (x) => bytes(x.limit)],
          ['占比', (x) => status(x.percent + '%', x.percent >= x.threshold ? 'warn' : 'ok')],
          [
            '操作',
            (x) =>
              actions(
                limitRow(x, () => edit(x.target, x)),
                link('归零', () =>
                  confirmAction(
                    '重新计数',
                    x.target + ' 的当前用量将清零。',
                    () => change('usage.reset', { id: x.id }, '已归零'),
                    { danger: true, submit: '重置计数' }
                  )
                )
              ),
          ],
        ],
        defined,
        { simple: true, empty: '尚未设置流量提醒', hint: '在上方网卡操作中添加每日或每月额度。' }
      )
    ),
    pane(
      '路由表',
      table(
        [
          ['目标', 'dst'],
          ['网关', 'gateway'],
          ['接口', 'dev'],
          ['协议', 'protocol'],
          ['优先级', 'metric'],
        ],
        routes,
        { simple: true }
      )
    )
  );
  const resolveBox = stack(
    row(
      dns.length ? dns.map((v) => code(v)) : small('未读取到 DNS 设置。'),
      link('DNS 查询', () => go('dns', { lookup: true }))
    )
  );
  main.append(pane('解析服务器', resolveBox));
  try {
    const { item, raw } = await host('resolver.list');
    const changeDns = () =>
      form(
        '临时设置网卡 DNS',
        [
          opt(
            'target',
            '接口',
            targets.map((x) => x.name)
          ),
          area('addresses', 'DNS 地址（每行一个）', '', {
            rows: 4,
            hint: '仅接受 1 到 4 个 IPv4 或 IPv6 地址。',
          }),
          check('confirm', '已核对接口及地址，并保留独立的 SSH 连接', false, { required: true }),
        ],
        (v) => change('host.resolver.set', v, 'DNS 已临时应用。请检查解析情况并确认。'),
        {
          intro: tip(
            '变更 systemd-resolved 的运行配置。2 分钟内未确认时尝试还原，网络服务重启或 DHCP 续租时也可能被重设。',
            'warn'
          ),
          submit: '临时应用',
        }
      );
    const undo = () =>
      confirmAction('恢复 DNS', '将恢复 ' + item.target + ' 的原 DNS 地址。', () =>
        change('host.resolver.restore', { id: item.id }, '已恢复 DNS')
      );
    if (item) {
      const desc =
        item.target +
        '　' +
        item.servers.join(' · ') +
        '　' +
        (item.pending ? '请在 ' + stamp(item.until, true) + ' 前确认' : '已确认');
      resolveBox.append(
        tip(
          split(
            desc,
            actions(
              item.pending &&
                b(
                  '确认保留',
                  () => change('host.resolver.confirm', { id: item.id }, '已确认本次配置'),
                  'primary'
                ),
              b('还原 DNS', undo)
            )
          ),
          item.pending ? 'warn' : 'info'
        )
      );
      if (item.pending) {
        const timer = setTimeout(
          usePage(() => {
            if (!document.querySelector('dialog[open]')) reload();
          }),
          Math.max(4000, item.until - Date.now() + 2500)
        );
        onLeave(() => clearTimeout(timer));
      }
    }
    resolveBox.append(
      E('pre', 'output', raw),
      toolbar(
        !item && targets.length > 0 && b('设置网卡 DNS', changeDns),
        b('刷新状态', reload, '', 'refresh-cw')
      )
    );
  } catch (e) {
    resolveBox.append(small(e.message));
  }
  return main;
}
const vmTabs = [
  ['overview', '概览'],
  ['list', '虚拟机'],
  ['images', '镜像'],
  ['templates', '模板'],
  ['networks', '网络'],
  ['pools', '存储池'],
];
async function virtual() {
  const active = C.params.tab || 'overview';
  const root = stack(navTabs(vmTabs, active, (tab) => go('vm', { tab })));
  try {
    const data = await host('vm.overview');
    if (!data.ready) {
      root.append(tip(data.error, 'warn'));
      return root;
    }
    const manage = (v, action, title) =>
      confirmAction(
        title + ' ' + v.name,
        '确认对该 libvirt 资源执行操作。取消定义时保留磁盘文件。',
        () => change('host.vm.manage', { name: v.name, action }, '已完成' + title),
        { danger: action.includes('destroy') || action.includes('undefine'), submit: title }
      );
    const create = (template = false, v = {}) =>
      form(
        template ? '保存虚拟机模板' : '创建虚拟机',
        [
          field('name', '名称', template ? '' : v.name || '', 'text', {
            hint: '虚拟机名称会加上 mp- 前缀。',
          }),
          field('cores', '虚拟 CPU', v.cores || 1, 'number', { min: 1, max: 128 }),
          field('memory', '内存（MiB）', v.memory || 1024, 'number', { min: 128 }),
          field('size', '磁盘（GiB）', v.size || 16, 'number', { min: 1 }),
          opt(
            'network',
            '网络',
            [['', '不连接'], ...data.networks.filter((x) => x.state === 'active').map((x) => x.name)],
            v.network || '',
            { required: false }
          ),
          ...(!template
            ? [
                opt(
                  'iso',
                  '安装介质',
                  [
                    ['', '请选择可信的 ISO'],
                    ...data.images.filter((x) => x.name.endsWith('.iso')).map((x) => x.name),
                  ],
                  '',
                  { hint: '由服务器管理员预先放入 /var/lib/libvirt/images。' }
                ),
                check('software', '使用软件虚拟化', !data.kvm),
              ]
            : []),
        ],
        (p) =>
          change(
            template ? 'host.vm.templateSave' : 'host.vm.create',
            p,
            template ? '模板已保存' : '虚拟机已定义，可从列表启动。'
          ),
        {
          submit: template ? '保存模板' : '创建',
          intro: template ? null : '新建 QCOW2 磁盘和本机 VNC 控制台。请检查主机的可用容量。',
        }
      );
    if (active === 'overview') {
      const running = data.rows.filter((r) => r.state === 'running');
      root.append(
        pane(
          '虚拟化服务',
          kv([
            ['连接', 'qemu:///system'],
            ['KVM', data.kvm ? '检测到设备' : '使用 QEMU 软件虚拟化'],
            ['虚拟机', data.rows.length],
            ['运行中', running.length],
            ['总 CPU 配额', data.rows.reduce((s, x) => s + x.cores, 0) + ' 核'],
            ['运行中内存配额', bytes(running.reduce((s, x) => s + x.memory, 0))],
            ['镜像', data.images.length],
            ['网络', data.networks.length],
            ['存储池', data.pools.length],
          ]),
          b('创建虚拟机', () => create(), 'primary', 'plus')
        )
      );
    } else if (active === 'list') {
      root.append(
        table(
          [
            ['名称', 'name'],
            ['状态', 'state'],
            ['CPU', 'cores'],
            ['内存', (v) => bytes(v.memory)],
            ['自动启动', 'auto'],
            [
              '操作',
              (v) =>
                actions(
                  link('详情', async () =>
                    show('虚拟机详情', await host('vm.manage', { action: 'info', name: v.name }))
                  ),
                  ...(v.state === 'running'
                    ? [
                        ['shutdown', '关机'],
                        ['reboot', '重启'],
                        ['suspend', '暂停'],
                      ]
                    : v.state === 'paused'
                      ? [['resume', '恢复']]
                      : [
                          ['start', '启动'],
                          ['undefine', '取消定义'],
                        ]
                  ).map(([a, t]) => link(t, () => manage(v, a, t))),
                  link('切换自启', () => manage(v, v.auto === 'enable' ? 'manual' : 'autostart', '切换自启'))
                ),
            ],
          ],
          data.rows,
          { tools: b('创建虚拟机', () => create(), 'primary', 'plus') }
        )
      );
    } else if (active === 'images') {
      root.append(
        tip('列出 /var/lib/libvirt/images 中的 ISO、IMG、RAW 与 QCOW2 文件。'),
        table(
          [
            ['名称', 'name'],
            ['文件大小', (v) => bytes(v.size)],
            ['实际占用', (v) => bytes(v.actual)],
            ['更新时间', (v) => stamp(v.at)],
          ],
          data.images
        )
      );
    } else if (active === 'templates') {
      root.append(
        table(
          [
            ['名称', 'name'],
            ['CPU', 'cores'],
            ['内存（MiB）', 'memory'],
            ['磁盘（GiB）', 'size'],
            [
              '操作',
              (v) =>
                actions(
                  link('创建虚拟机', () => create(false, v)),
                  link(
                    '删除',
                    () => remove('移除模板', v.name, 'host.vm.templateDelete', { id: v.id }),
                    'danger'
                  )
                ),
            ],
          ],
          await host('vm.templates'),
          { tools: b('新建模板', () => create(true), 'primary', 'plus') }
        )
      );
    } else {
      const net = active === 'networks',
        pre = net ? 'net-' : 'pool-';
      const createResource = () =>
        form(
          net ? '创建 NAT 网络' : '新建目录存储池',
          [
            field('name', '名称'),
            ...(net ? [field('block', '192.168.X.0/24 中的 X', 100, 'number', { min: 2, max: 250 })] : []),
          ],
          (p) => change(net ? 'host.vm.networkCreate' : 'host.vm.poolCreate', p, '已创建，请手动启用')
        );
      root.append(
        table(
          [
            ['名称', 'name'],
            ['状态', 'state'],
            ['自动启动', 'auto'],
            ...(!net
              ? [
                  ['容量', 'capacity'],
                  ['可用', 'available'],
                ]
              : []),
            [
              '操作',
              (x) =>
                actions(
                  ...(['active', 'running'].includes(x.state)
                    ? [['destroy', '停用'], ['autostart', '启用自启'], ...(!net ? [['refresh', '刷新']] : [])]
                    : [
                        ['start', '启动'],
                        ['undefine', '取消定义'],
                      ]
                  ).map(([k, t]) => link(t, () => manage(x, pre + k, t)))
                ),
            ],
          ],
          data[active],
          { tools: b(net ? '创建网络' : '新建存储池', createResource, 'primary', 'plus') }
        )
      );
    }
  } catch (e) {
    root.append(failed(e));
  }
  return root;
}
export async function render(route) {
  return { files, process: processes, network, disks, firewall, ssh, vm: virtual }[route]();
}
