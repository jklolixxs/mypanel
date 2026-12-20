import {
  C,
  $,
  E,
  D,
  S,
  small,
  strong,
  code,
  row,
  stack,
  split,
  kv,
  stamp,
  time,
  duration,
  bytes,
  icon,
  b,
  ib,
  link,
  go,
  pane,
  status,
  tip,
  empty,
  onLeave,
  repeat,
  api,
  select,
  show,
  area,
  form,
  confirmAction,
  change,
  failed,
  csv,
  copy,
  actions,
  navTabs,
  chartNumber,
} from './common.js';

import { samplePoint, seriesValues, thin } from './statistics.js';
const ns = 'http://www.w3.org/2000/svg';
function svg(type, props, ...nodes) {
  const el = document.createElementNS(ns, type);
  for (const [k, v] of Object.entries(props)) el.setAttribute(k, String(v));
  el.append(...nodes);
  return el;
}
const pct = (pair) => (pair?.[1] ? (pair[0] * 100) / pair[1] : null);
const fmt = (n) => (!Number.isFinite(n) ? '—' : Number(n.toFixed(2)).toString());
function gauge(label, value, detail, cls, work) {
  const radius = 47,
    len = 2 * Math.PI * radius;
  const angle = Math.max(0, Math.min(1, (value || 0) / 100));
  const base = { cx: 56, cy: 56, r: radius, 'stroke-width': 6, fill: 'none' };
  const outer = svg(
    'svg',
    { viewBox: '0 0 112 112', 'aria-hidden': 'true', class: 'dial' },
    svg('circle', { ...base, class: 'rail' }),
    svg('circle', { ...base, r: 38, class: 'inner', 'stroke-width': 1 }),
    svg('circle', {
      ...base,
      class: 'arc',
      'stroke-linecap': 'round',
      'stroke-dasharray': angle * len + ' ' + len,
      transform: 'rotate(-90 56 56)',
    }),
  );
  const el = b('', work, 'gauge ' + (value >= 90 ? 'high' : cls));
  el.append(
    D(
      'dial-wrap',
      outer,
      D('readout', D('number', fmt(value), value != null && S('unit', ' %')), small(label)),
    ),
    small(detail),
  );
  return el;
}
function gaugeDetails(m, name) {
  let info;
  if (name === 'CPU') {
    info = stack(
      kv([
        ['处理器', m.model],
        ['逻辑核心', m.cores],
        ['当前使用率', fmt(m.cpu) + '%'],
      ]),
      D(
        'core-grid',
        (m.perCore || []).map((v, i) => S('core', 'CPU ' + i + '　' + fmt(v) + '%')),
      ),
      m.cpuDetail &&
        kv(
          ['用户', '低优先级', '系统', '空闲', 'I/O 等待', '中断', '软中断', '被占用'].map((k, i) => [
            k,
            fmt(m.cpuDetail[i]) + '%',
          ]),
        ),
    );
  } else if (name === '负载') {
    info = kv([
      ['1 分钟', fmt(m.loads?.[0])],
      ['5 分钟', fmt(m.loads?.[1])],
      ['15 分钟', fmt(m.loads?.[2])],
      ['逻辑核心', m.cores],
      ['计算方式', '1 分钟平均负载 ÷ 逻辑核心数'],
    ]);
  } else if (name === '内存') {
    info = kv([
      ['已用', bytes(m.memory?.[0])],
      ['总量', bytes(m.memory?.[1])],
      ['可用', m.memory ? bytes(m.memory[1] - m.memory[0]) : '—'],
      ['缓存', bytes(m.cached)],
      ['交换空间', m.swap ? bytes(m.swap[0]) + ' / ' + bytes(m.swap[1]) : '未启用'],
    ]);
  } else {
    go('disks');
    return;
  }
  show(name + '详情', info);
}
function dials(m) {
  const pair = (x) => (x ? bytes(x[0]) + ' / ' + bytes(x[1]) : '未提供读数');
  const load = pct(m.load),
    state = load == null ? '未提供读数' : load < 60 ? '运行流畅' : load < 90 ? '负载较高' : '负载繁忙';
  return D(
    'ring-row',
    gauge('负载', load, state, 'load', () => gaugeDetails(m, '负载')),
    gauge(
      'CPU',
      m.cpu,
      m.cpu == null ? '等待采样' : fmt((m.cpu * m.cores) / 100) + ' / ' + m.cores + ' 核',
      'processor',
      () => gaugeDetails(m, 'CPU'),
    ),
    gauge('内存', pct(m.memory), pair(m.memory), 'memory', () => gaugeDetails(m, '内存')),
    gauge('根分区 /', pct(m.rootDisk), pair(m.rootDisk), 'disk', () => go('disks')),
  );
}
const count = (label, n, route, symbol, extra) => {
  const el = b('', () => go(route, route === 'apps' && n ? { category: '已安装' } : {}), 'counter');
  el.append(
    S('count-head', icon(symbol, 16), label),
    D('count-number', n == null ? '—' : String(n), extra && small(extra)),
  );
  return el;
};
function counts(s) {
  return D(
    'counters',
    count('网站', s.sites, 'sites', 'globe'),
    count('数据库', s.databases, 'database', 'database'),
    count('容器', s.containers, 'docker', 'container', s.running != null ? s.running + ' 运行' : ''),
    count('已装应用', s.ready ? s.apps.length : null, 'apps', 'blocks'),
    count('计划任务', s.enabledTasks, 'tasks', 'calendar-clock'),
  );
}
function webSummary(data) {
  if (!data.sites) return null;
  const r = data.traffic,
    open = () => go('analytics');
  const metric = (label, value) => D('site-reading', small(label), strong(value));
  const output =
    r && !r.error
      ? stack(
          D(
            'site-totals',
            metric('已启用', data.active + ' / ' + data.sites),
            metric('请求', chartNumber(r.n)),
            metric('错误率', r.n ? fmt((100 * r.errors) / r.n) + '%' : '—'),
            metric('P95 耗时', r.p95 != null ? chartNumber(r.p95) + ' ms' : '—'),
            metric('已发送', bytes(r.bytes)),
          ),
          r.partial && small('部分站点的统计不完整，可在网站监控查看详情。'),
        )
      : tip('网站流量暂时不可用，请检查网站监控。', 'warn');
  return pane('网站 · 近 1 小时', output, link('网站监控', open), 'site-summary');
}
export function appIcon(key) {
  const k = /^[a-z0-9]+$/.test(key || '') ? key : '';
  return D('app-icon ' + k, icon('app-' + k, 24));
}
function appList(s) {
  const group = D('mini-apps');
  const managed = s.apps.slice(0, 5);
  for (const x of managed) {
    const running = x.state === 'running',
      paused = x.state === 'paused';
    const text =
      {
        running: '运行中',
        paused: '已暂停',
        restarting: '重启中',
        created: '待启动',
        dead: '已终止',
        exited: '已停止',
      }[x.state] || x.state;
    const view = () =>
      x.role === 'db'
        ? go('database', { engine: x.app, container: x.id })
        : go('docker', { tab: 'containers', id: x.id });
    const changeState = (action) =>
      confirmAction(
        (action === 'stop' ? '停止' : action === 'start' ? '启动' : action === 'unpause' ? '恢复' : '重启') +
          '应用',
        x.name + ' 的服务状态将发生变化。',
        () => change('docker.activity', { id: x.id, action }, '操作完成'),
      );
    group.append(
      D(
        'app-line',
        appIcon(x.app),
        D(
          'app-title',
          strong(x.name),
          small(x.image),
          actions(
            link(paused ? '恢复' : running ? '停止' : '启动', () =>
              changeState(paused ? 'unpause' : running ? 'stop' : 'start'),
            ),
            running && link('重启', () => changeState('restart')),
            link(x.role === 'db' ? '管理' : '详情', view),
          ),
        ),
        status(text, running ? 'ok' : paused ? 'warn' : ''),
      ),
    );
  }
  if (!s.ready) group.append(tip('Docker 尚未连接，授权后显示运行状态。'));
  for (const [key, label, desc] of [
    ['nginx', 'Nginx', 'Web 服务器'],
    ['mysql', 'MySQL', '关系型数据库'],
    ['redis', 'Redis', '内存键值存储'],
  ]) {
    if (managed.length >= 3 || s.apps.some((x) => x.app === key)) continue;
    group.append(
      D(
        'app-line',
        appIcon(key),
        D('app-title', strong(label), small(desc)),
        b(s.ready ? '安装' : '查看', () => go('apps', { app: key }), 'secondary compact'),
      ),
    );
  }
  return group;
}
function labels(mode) {
  return {
    web: ['请求', '错误'],
    net: ['上行', '下行', '总发送', '总接收'],
    io: ['读取', '写入', '总读取', '总写入'],
    iops: ['读操作', '写操作'],
    cpu: ['CPU', '内存'],
    load: ['负载 / 核心数', '根分区使用率'],
  }[mode];
}
const rate = (n, mode) =>
  !Number.isFinite(n)
    ? '—'
    : mode === 'cpu' || mode === 'load'
      ? fmt(n) + '%'
      : mode === 'iops'
        ? fmt(n) + ' 次/s'
        : mode === 'web'
          ? fmt(n) + ' 次'
          : bytes(n) + '/s';
function graph(mode, device, range, cores, windowRange) {
  const chart = D('plot'),
    description = labels(mode).slice(0, 2).join('、') + '趋势';
  const canvas = E('canvas', {
      'aria-label': description + '，方向键浏览各时间点',
      role: 'img',
      tabIndex: 0,
    }),
    tipEl = D('hover-data');
  const placeholder = empty(
    range === 'live' ? '等待下一次采样' : '暂无历史记录',
    range === 'live' ? '采集到第二个读数后即可计算速率。' : '每分钟保留一条主机汇总。',
    null,
    'chart-spline',
  );
  const from = E('input', {
      type: 'range',
      min: 0,
      max: 99,
      step: 1,
      value: windowRange[0],
      'aria-label': '图表起点',
    }),
    to = E('input', {
      type: 'range',
      min: 1,
      max: 100,
      step: 1,
      value: windowRange[1],
      'aria-label': '图表终点',
    });
  const start = S(''),
    end = S(''),
    selection = D('range-highlight'),
    track = D('range-track', selection, from, to);
  const reset = link('全部', () => {
    from.value = 0;
    to.value = 100;
    setBounds();
  });
  const brush = D('time-brush', start, track, end, reset);
  const container = D('graph-area', chart, placeholder, brush);
  tipEl.hidden = true;
  chart.append(canvas, tipEl);
  let pixels = [],
    visible = [],
    all = [],
    cursor,
    hover = null,
    live = true;
  function setBounds(e) {
    if (+from.value >= +to.value) {
      if (e?.target === from) from.value = +to.value - 1;
      else to.value = +from.value + 1;
    }
    windowRange[0] = +from.value;
    windowRange[1] = +to.value;
    selection.style.left = windowRange[0] + '%';
    selection.style.right = 100 - windowRange[1] + '%';
    from.setAttribute('aria-valuemax', String(windowRange[1] - 1));
    to.setAttribute('aria-valuemin', String(windowRange[0] + 1));
    from.style.zIndex = windowRange[1] <= 2 ? '1' : '2';
    to.style.zIndex = windowRange[1] <= 2 ? '2' : '1';
    update();
  }
  function update() {
    brush.hidden = all.length < 3;
    const first = Math.floor(((all.length - 1) * windowRange[0]) / 100),
      last = Math.ceil(((all.length - 1) * windowRange[1]) / 100);
    visible = thin(all.slice(first, last + 1));
    const any = visible.some((r) => r[1] != null || r[2] != null);
    chart.hidden = !any;
    placeholder.hidden = any;
    if (!all.length) return;
    const short = (t) => (range === 'week' ? stamp(t).slice(5, 16) : time(t));
    start.textContent = short(all[first][0]);
    end.textContent = short(all[last][0]);
    from.setAttribute('aria-valuetext', stamp(all[first][0], true));
    to.setAttribute('aria-valuetext', stamp(all[last][0], true));
    if (any) draw();
  }
  from.oninput = to.oninput = setBounds;
  function draw() {
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (!visible.length || w < 5 || h < 5) return;
    const ratio = Math.min(2, devicePixelRatio || 1);
    canvas.width = w * ratio;
    canvas.height = h * ratio;
    const g = canvas.getContext('2d');
    g.scale(ratio, ratio);
    const style = getComputedStyle(chart),
      muted = style.getPropertyValue('--muted'),
      border = style.getPropertyValue('--line');
    const colors = [style.getPropertyValue('--blue').trim(), style.getPropertyValue('--teal').trim()];
    const isBytes = ['net', 'io'].includes(mode),
      percent = mode === 'cpu' || mode === 'load';
    const top = 13,
      bottom = h - 27,
      left = isBytes ? 68 : 50,
      right = w - 9;
    const maxVal = Math.max(1, ...visible.flatMap((r) => r.slice(1)).filter(Number.isFinite));
    const unit = isBytes
      ? maxVal >= 1073741824
        ? 1073741824
        : maxVal >= 1048576
          ? 1048576
          : maxVal >= 1024
            ? 1024
            : 1
      : 1;
    const unitName = isBytes
      ? { 1: 'B/s', 1024: 'KiB/s', 1048576: 'MiB/s', 1073741824: 'GiB/s' }[unit]
      : percent
        ? '%'
        : mode === 'web'
          ? '次'
          : '次/s';
    const ceiling = percent
      ? Math.ceil(maxVal / 100) * 100
      : Math.max(4, Math.ceil(((maxVal / unit) * 1.1) / 4) * 4) * unit;
    const span = visible.at(-1)[0] - visible[0][0];
    pixels = visible.map((r) => left + (right - left) * (span > 0 ? (r[0] - visible[0][0]) / span : 0.5));
    const x = (i) => pixels[i],
      y = (v) => bottom - (v / ceiling) * (bottom - top);
    g.font = '11px "Segoe UI",sans-serif';
    g.textAlign = 'right';
    g.textBaseline = 'middle';
    for (let i = 0; i < 5; i++) {
      const v = (i * ceiling) / 4,
        yy = y(v);
      g.strokeStyle = border;
      g.setLineDash(i ? [3, 4] : []);
      g.beginPath();
      g.moveTo(left, yy);
      g.lineTo(right, yy);
      g.stroke();
      g.fillStyle = muted;
      g.fillText(fmt(v / unit) + (i === 4 ? ' ' + unitName : ''), left - 8, yy, left - 10);
    }
    g.setLineDash([]);
    const ticks = Math.min(
      visible.length,
      Math.max(2, Math.min(6, Math.floor((right - left) / (range === 'week' ? 104 : 73)))),
    );
    for (let i = 0; i < ticks; i++) {
      const frac = ticks < 2 ? 0.5 : i / (ticks - 1),
        at = visible[0][0] + span * frac;
      const label = range === 'week' ? stamp(at).slice(5, 16) : time(at);
      g.textAlign = ticks === 1 ? 'center' : i === 0 ? 'left' : i === ticks - 1 ? 'right' : 'center';
      g.fillText(label, left + (right - left) * frac, h - 9);
    }
    for (let c = 0; c < 2; c++) {
      const grad = g.createLinearGradient(0, top, 0, bottom);
      grad.addColorStop(0, colors[c] + '29');
      grad.addColorStop(1, colors[c] + '03');
      let start = -1,
        end = -1;
      const finish = () => {
        if (start === -1) return;
        g.strokeStyle = colors[c];
        g.lineWidth = 1.9;
        g.stroke();
        if (end === start) {
          g.beginPath();
          g.arc(x(end), y(visible[end][1 + c]), 3, 0, 2 * Math.PI);
          g.fillStyle = colors[c];
          g.fill();
        } else {
          g.lineTo(x(end), bottom);
          g.lineTo(x(start), bottom);
          g.closePath();
          g.fillStyle = grad;
          g.fill();
        }
        start = -1;
      };
      visible.forEach((r, i) => {
        const v = r[1 + c];
        if (!Number.isFinite(v)) {
          finish();
          return;
        }
        if (i && r[0] - visible[i - 1][0] > (range === 'live' ? 60000 : Math.max(180000, span / 40)))
          finish();
        if (start === -1) {
          g.beginPath();
          g.moveTo(x(i), y(v));
          start = i;
        } else g.lineTo(x(i), y(v));
        end = i;
      });
      finish();
    }
    tipEl.hidden = hover === null;
    if (hover !== null) {
      cursor = Math.max(0, Math.min(hover, visible.length - 1));
      const values = visible[cursor],
        px = x(cursor),
        line = labels(mode)
          .slice(0, 2)
          .map((k, i) => k + '　' + rate(values[i + 1], mode));
      g.setLineDash([3, 4]);
      g.strokeStyle = muted;
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(px, top);
      g.lineTo(px, bottom);
      g.stroke();
      for (let c = 0; c < 2; c++)
        if (Number.isFinite(values[c + 1])) {
          g.beginPath();
          g.arc(px, y(values[c + 1]), 3.2, 0, 2 * Math.PI);
          g.fillStyle = colors[c];
          g.fill();
        }
      const date = stamp(values[0], true);
      tipEl.replaceChildren(
        small(date),
        ...line.map((v, i) => D('row', S('dot ' + (i ? 'teal' : 'blue')), v)),
      );
      canvas.setAttribute('aria-label', [description, date, ...line].join('，'));
      tipEl.style.left =
        Math.max(0, Math.min(w - tipEl.offsetWidth, px > w * 0.55 ? px - tipEl.offsetWidth - 10 : px + 10)) +
        'px';
    }
  }
  const observer = new ResizeObserver(() => {
    if (live) draw();
  });
  observer.observe(canvas);
  window.addEventListener('mypanel-theme', draw);
  const point = (e) => {
    if (!pixels.length) return;
    hover = pixels.reduce(
      (a, v, j) => (Math.abs(e.offsetX - v) < Math.abs(e.offsetX - pixels[a]) ? j : a),
      0,
    );
    draw();
  };
  canvas.onpointermove = canvas.onpointerdown = point;
  canvas.onpointerleave = canvas.onblur = () => {
    hover = null;
    draw();
  };
  canvas.onkeydown = (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Escape'].includes(e.key)) return;
    e.preventDefault();
    hover =
      e.key === 'Escape'
        ? null
        : e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? visible.length - 1
            : Math.max(
                0,
                Math.min(
                  visible.length - 1,
                  (hover ?? visible.length - 1) + (e.key === 'ArrowRight' ? 1 : -1),
                ),
              );
    draw();
  };
  setBounds();
  return {
    container,
    release() {
      live = false;
      window.removeEventListener('mypanel-theme', draw);
      observer.disconnect();
    },
    set(points) {
      all = points.map((pt) => [pt.at, ...seriesValues(pt, mode, device, cores)]);
      update();
    },
  };
}
export function sitePlot(data) {
  const chart = graph('web', '*', 'history', 1, [0, 100]);
  onLeave(() => chart.release());
  chart.set(data.points);
  return chart.container;
}
function monitor(m, history, full) {
  let data = history,
    current = m,
    mode = full && C.params.mode === 'io' ? 'io' : 'net',
    device = (full && C.params.device) || '*',
    range = 'live',
    serial = 0,
    plot,
    deviceNames = '',
    loadedAt = Date.now();
  const content = D('monitor-chart'),
    tools = actions(),
    box = pane('监控', content, tools, 'monitor-pane' + (full ? ' expanded-chart' : ''));
  const stats = D('stat-line'),
    windowRange = [0, 100],
    note = D('chart-note');
  const itemNames = () => Object.keys(current[mode === 'iops' ? 'io' : mode] || {}).filter((v) => v !== '*');
  const values = () => {
    const currentRates = seriesValues(samplePoint(current), mode, device),
      totals = current[mode + 'Totals']?.[device],
      titles = labels(mode);
    stats.replaceChildren(
      ...titles.map((label, i) =>
        S(
          'stat-item',
          i < 2 && S('dot ' + (i === 0 ? 'blue' : 'teal')),
          label + ' ',
          strong(i < 2 ? rate(currentRates[i], mode) : bytes(totals?.[i - 2])),
        ),
      ),
    );
    plot.set(data);
    const aggregate =
      mode === 'net' && device === '*' && current.aggregate.length
        ? '汇总网卡　' + current.aggregate.join('、')
        : mode === 'load'
          ? '负载按 1 分钟平均值除以逻辑核心数计算。'
          : '';
    const line = range !== 'live' ? '图表按分钟采样，顶部数字为当前读数。' : full ? '每 3 秒采样。' : '';
    note.replaceChildren(small([line, aggregate].filter(Boolean).join('　')));
    if (full)
      note.append(
        link('导出 CSV', () => {
          const unit = mode === 'cpu' || mode === 'load' ? '%' : mode === 'iops' ? '次/s' : 'B/s';
          csv('mypanel-monitor', [
            ['时间', ...titles.slice(0, 2).map((v) => v + ' (' + unit + ')')],
            ...data.map((x) => [stamp(x.at, true), ...seriesValues(x, mode, device, current.cores)]),
          ]);
        }),
      );
  };
  const refresh = () => {
    const options = itemNames();
    deviceNames = options.join(',');
    if (device !== '*' && !options.includes(device)) device = '*';
    const selector = ['net', 'io', 'iops'].includes(mode)
      ? select(
          [['*', '全部' + (mode === 'net' ? '网卡' : '磁盘')], ...options],
          device,
          (key) => {
            device = key;
            refresh();
          },
          '设备',
        )
      : null;
    if (selector) selector.disabled = range !== 'live';
    const periods = select(
      [
        ['live', '实时'],
        ['hour', '近 1 小时'],
        ['day', '近 24 小时'],
        ['week', '近 7 天'],
      ],
      range,
      async (key) => {
        const seq = ++serial;
        periods.disabled = true;
        try {
          const points = await api('monitor.series', { range: key });
          if (seq === serial) {
            // Refreshes started while the range picker was loading still requested the old range.
            serial++;
            range = key;
            data = points;
            device = '*';
            loadedAt = Date.now();
            windowRange.splice(0, 2, 0, 100);
            refresh();
          }
        } catch (e) {
          periods.value = range;
          throw e;
        } finally {
          periods.disabled = false;
        }
      },
      '时间范围',
    );
    const sections = [
      ['net', '流量'],
      ['io', '磁盘 IO'],
      ...(full
        ? [
            ['iops', 'IOPS'],
            ['cpu', 'CPU 与内存'],
            ['load', '负载与磁盘'],
          ]
        : []),
    ];
    const tabs = navTabs(sections, mode, (k) => {
      mode = k;
      device = '*';
      refresh();
    });
    tabs.classList.add('segmented');
    tools.replaceChildren(tabs, ...(selector ? [selector] : []), periods);
    plot?.release();
    plot = graph(mode, device, range, current.cores, windowRange);
    content.replaceChildren(stats, plot.container, note);
    values();
  };
  refresh();
  onLeave(() => {
    serial++;
    plot?.release();
  });
  return {
    box,
    async update(next, manual = false) {
      current = next;
      if (range === 'live' && !manual) {
        if (data.at(-1)?.at !== next.at) data = [...data, samplePoint(next)].slice(-180);
      } else if (manual || Date.now() - loadedAt > 60000) {
        const seq = serial,
          points = await api('monitor.series', { range }, true);
        if (seq !== serial) return;
        data = points;
        loadedAt = Date.now();
      }
      if (deviceNames !== itemNames().join(',') && !tools.contains(document.activeElement)) refresh();
      else values();
    },
  };
}
function sysInfo(m) {
  let hidden = C.session.settings.hideAddress;
  const holder = D('sys-info'),
    values = () => [
      ['主机名称', m.name],
      ['发行版本', m.distro],
      ['内核版本', m.kernel],
      ['系统类型', m.arch],
      [
        '主机地址',
        hidden
          ? '••••••••'
          : m.interfaces
              .filter((x) => !x.internal)
              .map((x) => x.address)
              .join(' · ') || '—',
      ],
      ['启动时间', stamp(m.boot, true)],
      ['运行时间', duration(m.uptime)],
    ];
  const tools = actions();
  const draw = () => {
    holder.replaceChildren(kv(values()));
    tools.replaceChildren(
      ib(hidden ? 'eye' : 'eye-off', hidden ? '显示主机地址' : '隐藏主机地址', () => {
        hidden = !hidden;
        draw();
      }),
      ib('copy', '复制系统信息', () =>
        copy(
          values()
            .map((x) => x.join('　'))
            .join('\n'),
        ),
      ),
    );
  };
  draw();
  const box = pane('系统信息', holder, tools, 'sys-pane');
  return {
    box,
    update(next) {
      m = next;
      holder.replaceChildren(kv(values()));
    },
  };
}
export async function render(route, page) {
  const full = route === 'monitor',
    serial = C.version;
  // Retry only the failed initial read once. Mutations never go through this path.
  const load = async (op, input = {}) => {
    try {
      return await api(op, input);
    } catch (e) {
      if (e.name === 'AbortError' || (e.code && ![502, 503, 504].includes(e.code))) throw e;
      await new Promise((done) => setTimeout(done, 350));
      if (!C.session || C.version !== serial) throw new DOMException('已离开页面', 'AbortError');
      return api(op, input, true);
    }
  };
  let [m, points, s, alerts] = await Promise.all([
    load('home.metrics'),
    load('monitor.series', { range: 'live' }),
    load('home.summary'),
    load('monitor.alerts'),
  ]);
  if (serial !== C.version) return;
  const info = sysInfo(m),
    chart = monitor(m, points, full),
    holder = D('status-content', dials(m)),
    counters = D('', counts(s)),
    list = D('', appList(s));
  const statusPane = pane('状态', holder, actions(link('详细监控', () => go('monitor'))), 'status-pane');
  if (full)
    statusPane.querySelector('.actions').replaceChildren(b('CPU 详情', () => gaugeDetails(m, 'CPU'), 'link'));
  const issue = D('sample-error'),
    report = D('report-alerts');
  const flag = (a) => {
    $('.alerts')?.classList.toggle(
      'has-alert',
      a.some((x) => !x.ack),
    );
    report.replaceChildren(
      ...a.slice(0, 2).map((x) =>
        tip(
          split(
            x.detail,
            link('查看', () => (x.link === 'security' ? go('settings', { tab: 'security' }) : go(x.link))),
          ),
          'warn',
        ),
      ),
    );
  };
  flag(alerts.alerts);
  const memo = D('memo', s.notes || '暂无备忘');
  const note = pane(
    '备忘录',
    memo,
    ib('pencil', '编辑备忘录', () =>
      form('编辑备忘录', [area('content', '维护记录', s.notes, { required: false, maxLength: 2000 })], (v) =>
        change('memo.save', v),
      ),
    ),
  );
  const refreshText = () =>
    C.session.settings.refresh ? C.session.settings.refresh + ' 秒刷新' : '手动刷新';
  const side = stack(
    info.box,
    pane(
      '应用',
      list,
      link('应用商店', () => go('apps')),
    ),
    note,
  );
  const traffic = D('', webSummary(s));
  const main = stack(
    pane(
      '概览',
      counters,
      ib('settings', '概览设置', () => go('settings')),
      'summary-pane',
    ),
    statusPane,
    chart.box,
    traffic,
  );
  const layout = full ? stack(statusPane, chart.box, info.box) : D('overview', main, side);
  const mobileTime = S('sample-time');
  statusPane.querySelector('.heading').insertAdjacentElement('afterend', mobileTime);
  const stampLabel = (at) => {
    const el = $('.time-note');
    mobileTime.textContent = time(at) + ' 更新 · ' + refreshText();
    if (el) el.textContent = mobileTime.textContent;
  };
  stampLabel(m.at);
  let tick = 0,
    pending,
    refreshingManually = false;
  async function refresh(manual = false) {
    if (pending) {
      if (!manual || refreshingManually) return pending;
      await pending;
      if (serial === C.version) return refresh(true);
      return;
    }
    refreshingManually = manual;
    const run = async () => {
      try {
        const latest = await api('home.metrics', {}, !manual);
        if (serial !== C.version) return;
        m = latest;
        const focused = [...holder.querySelectorAll('.gauge')].indexOf(document.activeElement);
        holder.replaceChildren(dials(m));
        if (focused >= 0) holder.querySelectorAll('.gauge')[focused]?.focus({ preventScroll: true });
        info.update(m);
        stampLabel(m.at);
        await chart.update(m, manual);
        if (manual || ++tick % 5 === 0) {
          const [next, r] = await Promise.all([
            api('home.summary', { force: manual }, !manual),
            api('monitor.alerts', {}, !manual),
          ]);
          if (serial !== C.version) return;
          if (!counters.contains(document.activeElement)) counters.replaceChildren(counts(next));
          if (!list.contains(document.activeElement)) list.replaceChildren(appList(next));
          flag(r.alerts);
          if (!full && !traffic.contains(document.activeElement)) {
            const item = webSummary(next);
            traffic.replaceChildren(...(item ? [item] : []));
          }
          s = next;
          memo.textContent = s.notes || '暂无备忘';
        }
        issue.replaceChildren();
      } catch (e) {
        if (C.session && serial === C.version)
          issue.replaceChildren(
            tip(
              split(
                '刷新失败，保留上次采样。',
                b('重试刷新', () => refresh(true)),
              ),
              'warn',
            ),
          );
      }
    };
    pending = run().finally(() => {
      pending = null;
    });
    return pending;
  }
  C.refresh = refresh;
  repeat(() => refresh(false), C.session.settings.refresh * 1000);
  return stack(issue, report, layout);
}
