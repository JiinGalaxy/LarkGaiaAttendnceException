import { $, download, h, toast } from './dom.mjs';
import { barChart, dailyChart } from './charts.mjs';
import { renderRulesView } from './rules-view.mjs';
import { createSource, SourceError } from '../bridge/source.mjs';
import {
  analyze, cachePeriod, cachedPeriods, createStore, fetchPeriod, loadOverrides, loadRules, saveOverride, saveRules, STORAGE_KEYS,
} from '../core/attendance-service.mjs';
import { STATUS_LABELS } from '../core/overtime-engine.mjs';
import { DAY_TYPES } from '../core/workday-calendar.mjs';
import { toCsv } from '../core/export.mjs';
import {
  WEEKDAY_NAMES, addDays, formatClock, formatDuration, parseClock, today, toHours, weekStart, weekday,
} from '../core/time.mjs';
import { getTenantSettings, saveTenantSettings } from '../../tenant-settings.mjs';
import { mountVersionChip, renderUpdaterPanel } from '../updater/ui.mjs';

const store = createStore();
const source = createSource({ log: message => setBanner(message) });
const state = {
  data: null,
  view: null,
  rules: null,
  overrides: {},
  cache: {},
  filter: 'all',
  loading: false,
  activeView: 'overview',
};

const VIEWS = ['overview', 'calendar', 'details', 'rules', 'settings'];

// ---------- Shell ----------

function setupTheme() {
  const key = 'aeoms-theme';
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  const apply = () => {
    const saved = localStorage.getItem(key) ?? 'auto';
    document.body.dataset.theme = saved;
    document.body.classList.toggle('prefers-dark', saved === 'auto' && media.matches);
  };
  media.addEventListener('change', apply);
  $('theme-toggle').addEventListener('click', () => {
    const order = ['auto', 'light', 'dark'];
    const next = order[(order.indexOf(localStorage.getItem(key) ?? 'auto') + 1) % order.length];
    localStorage.setItem(key, next);
    apply();
    toast({ auto: '外观：跟随系统', light: '外观：浅色', dark: '外观：深色' }[next]);
  });
  apply();
}

function route() {
  const requested = location.hash.slice(1);
  const view = VIEWS.includes(requested) ? requested : 'overview';
  state.activeView = view;
  for (const name of VIEWS) $('view-' + name).hidden = name !== view;
  for (const link of document.querySelectorAll('#nav a[data-view]')) {
    if (link.dataset.view === view) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  $('view-title').textContent = $('view-' + view).dataset.title;
  document.title = `${$('view-' + view).dataset.title} · AEOMS`;
}

function setBanner(message, tone = '', details = []) {
  const banner = $('banner');
  banner.replaceChildren();
  if (!message) {
    banner.hidden = true;
    return;
  }
  banner.append(h('span', {}, message));
  if (details.length) banner.append(h('ul', {}, details.map(item => h('li', {}, item))));
  banner.dataset.tone = tone;
  banner.hidden = false;
}

function setProgress(ratio) {
  const strip = $('progress-strip');
  strip.hidden = ratio === null;
  $('progress-bar').style.width = `${Math.round((ratio ?? 0) * 100)}%`;
}

function setConnection(kind, text) {
  const badge = $('connection');
  badge.dataset.state = kind;
  badge.textContent = text;
}

// ---------- Data ----------

async function refresh({ interactive = false, periodNumber } = {}) {
  if (state.loading) {
    // A click during a background read runs again right after it, now allowed to open the login.
    if (interactive) state.queuedInteractive = true;
    return;
  }
  state.loading = true;
  $('refresh').classList.add('spinning');
  $('refresh').disabled = true;
  setConnection('busy', '读取中');
  setProgress(0.02);
  try {
    const data = await fetchPeriod(source, {
      periodNumber: periodNumber ?? state.data?.period.number,
      interactive: Boolean(interactive),
      onProgress: (message, ratio) => { setBanner(message); setProgress(ratio); },
    });
    state.data = data;
    await cachePeriod(store, data);
    state.cache = await cachedPeriods(store);
    recompute();
    setConnection('online', '已连接');
    $('connect').hidden = true;
    $('refresh').hidden = false;
    setBanner(data.warnings.length ? '数据已更新，但有部分内容未读到：' : '', 'warning', data.warnings);
    if (!data.warnings.length) toast(`已读取 ${data.period.label}`);
  } catch (error) {
    handleError(error);
  } finally {
    state.loading = false;
    setProgress(null);
    $('refresh').classList.remove('spinning');
    $('refresh').disabled = false;
    if (state.queuedInteractive) {
      state.queuedInteractive = false;
      void refresh({ interactive: true });
    }
  }
}

function handleError(error) {
  const code = error instanceof SourceError ? error.code : 'UNKNOWN';
  const message = error?.message || '读取 WE-Time 失败。';
  const tips = {
    PERMISSION_REQUIRED: ['点右上角「连接 WE-Time」，在浏览器弹窗中选择「允许」。'],
    NO_SOURCE: ['点「连接 WE-Time」会自动打开飞书登录页；登录后返回本页。'],
    LOGIN_REQUIRED: ['点「连接 WE-Time」会打开飞书登录页，登录后自动返回。'],
    LOGIN_TIMEOUT: ['在飞书页面完成登录后点「刷新」。'],
    API_DENIED: ['登录有效，但这个接口拒绝了请求。请到「连接与更新」运行诊断并截图反馈。'],
    CLIENT_UNAVAILABLE: ['刷新 WE-Time 标签页，等首页完全显示后再点「刷新」。', '若仍失败，请到「连接与更新」运行诊断。'],
    TENANT_MISMATCH: ['到「连接与更新」核对企业代码。'],
    CONFIGURATION_REQUIRED: ['到「连接与更新」填写企业代码和飞书应用 ID。'],
  }[code] ?? ['可到「连接与更新」运行诊断，查看具体卡在哪一步。'];
  setConnection('error', code === 'LOGIN_REQUIRED' ? '需要登录' : '未连接');
  $('connect').hidden = false;
  setBanner(message, 'error', tips);
}

function recompute() {
  if (!state.data) return;
  state.view = analyze(state.data, { rules: state.rules, overrides: state.overrides });
  renderAll();
}

// ---------- Rendering ----------

function renderAll() {
  const { view, data } = state;
  $('empty-state').hidden = Boolean(view);
  $('overview-content').hidden = !view;
  if (!view) return;
  renderProfile(data);
  renderPeriodSelect();
  renderKpis(view);
  renderToday(view);
  $('week-chart').replaceChildren(barChart(view.weeks.map(week => ({
    label: `${week.week.slice(5).replace('-', '/')}`, value: toHours(week.overtime), title: `${week.week} 起一周：${toHours(week.overtime)} 小时`,
  }))));
  $('trend-chart').replaceChildren(dailyChart(view.days, item => openDay(item.date)));
  renderHabits(view);
  renderOfficial(data);
  renderCalendar(view);
  renderDetails(view);
}

function renderProfile(data) {
  const profile = data.profile ?? {};
  const name = [profile.name, profile.employeeId].filter(Boolean).join(' · ');
  const fetched = new Date(data.fetchedAt);
  $('profile-line').textContent = `${name ? name + ' · ' : ''}${data.period.start} 至 ${data.period.end} · 更新于 ${fetched.toLocaleString('zh-CN', { hour12: false })}`;
}

function renderPeriodSelect() {
  const select = $('period-select');
  const periods = state.data?.periods ?? [];
  select.replaceChildren(...periods.map(period => h('option', {
    value: String(period.number), selected: period.start === state.data.period.start,
  }, `${period.label}${state.cache[period.start] ? '' : ''}`)));
  select.disabled = periods.length < 2;
}

function kpi(label, value, unit, hint, extra = {}) {
  return h('div', { class: 'kpi ' + (extra.class ?? '') },
    h('div', { class: 'kpi-label' }, label),
    h('div', { class: 'kpi-value' }, value, unit ? h('small', {}, unit) : null),
    hint ? h('div', { class: 'kpi-hint' }, hint) : null,
    extra.children ?? null);
}

function renderKpis(view) {
  const s = view.summary;
  const total = s.overtime || 1;
  const parts = [
    ['workday', '工作日', '#ffffff'], ['restday', '休息日', '#a5f3fc'], ['holiday', '节假日', '#fde68a'],
  ];
  const target = view.rules.monthlyTargetHours;
  const hero = kpi('本期加班合计', String(toHours(s.overtime)), '小时', `${s.overtimeDays} 天有加班 · ${formatDuration(s.overtime)}`, {
    class: 'kpi-hero',
    children: [
      h('div', { class: 'split-bar' }, parts.map(([key, , color]) => h('span', { style: { width: `${(s.overtimeByType[key] / total) * 100}%`, background: color } }))),
      h('div', { class: 'split-legend' }, parts.map(([key, label]) => h('span', {}, `${label} ${toHours(s.overtimeByType[key])}h`))),
      target ? h('div', { class: 'target-bar' }, h('progress', { max: target, value: Math.min(target, toHours(s.overtime)) }),
        h('div', { class: 'kpi-hint' }, `目标 ${target} 小时，完成 ${Math.round((toHours(s.overtime) / target) * 100)}%`)) : null,
    ],
  });
  $('kpis').replaceChildren(
    hero,
    kpi('平均下班', Number.isFinite(s.averageDeparture) ? formatClock(s.averageDeparture) : '--:--', '', `平均到岗 ${Number.isFinite(s.averageArrival) ? formatClock(s.averageArrival) : '--:--'}`),
    kpi('单日最长加班', s.peak ? String(toHours(s.peak.overtime)) : '0', '小时', s.peak ? `${s.peak.date.slice(5)} · 共 ${s.overtimeDays} 天有加班` : '暂无加班'),
    kpi('在岗工时', String(toHours(s.workMinutes)), '小时', `出勤 ${s.attendanceDays} 天，休息日加班 ${s.restDaysWorked} 天`),
    kpi('考勤提醒', String(s.lateCount + s.missingCount + s.absentCount), '项', `迟到 ${s.lateCount} · 缺卡 ${s.missingCount} · 无打卡 ${s.absentCount}`),
  );
}

function renderToday(view) {
  const date = today();
  const day = view.days.find(item => item.date === date);
  const card = $('today-card');
  const badge = $('today-badge');
  if (!day) {
    badge.textContent = '';
    card.replaceChildren(h('p', { class: 'muted' }, '今天不在当前考勤周期内。'));
    return;
  }
  badge.textContent = day.calendar.label;
  badge.className = 'badge ' + (day.restDay ? 'badge-warning' : 'badge-success');
  if (!Number.isFinite(day.first)) {
    card.replaceChildren(h('p', { class: 'muted' }, day.restDay ? '今天休息，如有打卡会按实际工作时长计算加班。' : '今天还没有打卡记录。打卡后点「刷新」即可开始计时。'));
    return;
  }
  const lines = [`${formatClock(day.first)} 到岗${day.tier ? ` · ${day.tier.label}` : ''}`];
  if (day.tier) lines.push(`${day.tier.normalEnd} 正常下班 · ${day.tier.overtimeFrom} 起算加班`);
  if (day.lateMinutes) lines.push(`迟到 ${formatDuration(day.lateMinutes)}`);
  const nowMinutes = new Date().getHours() * 60 + new Date().getMinutes();
  let countdown = null;
  if (!day.restDay && day.tier && nowMinutes < day.overtimeFrom) {
    countdown = h('div', { class: 'countdown' }, `距离加班起算还有 ${formatDuration(day.overtimeFrom - nowMinutes)}；距离正常下班还有 ${formatDuration(Math.max(0, day.normalEnd - nowMinutes))}。`);
  }
  card.replaceChildren(
    h('div', { class: 'today-main' }, h('span', { class: 'today-big' }, formatDuration(day.overtime, { zero: '0 分' })),
      h('span', { class: 'muted' }, day.provisional ? '已加班（按当前时间估算）' : '今日加班')),
    h('ul', { class: 'today-lines' }, lines.map(line => h('li', {}, line))),
    timeline(day), countdown,
  );
}

function renderHabits(view) {
  const workdays = view.days.filter(day => !day.restDay && Number.isFinite(day.first) && Number.isFinite(day.last) && !day.provisional);
  const container = $('habits');
  if (!workdays.length) {
    container.replaceChildren(h('p', { class: 'muted' }, '还没有完整的工作日打卡。'));
    return;
  }
  const buckets = [
    ['18:00 前离岗', day => day.last < 18 * 60],
    ['18:00–19:00', day => day.last >= 18 * 60 && day.last < 19 * 60],
    ['19:00–20:00', day => day.last >= 19 * 60 && day.last < 20 * 60],
    ['20:00–21:00', day => day.last >= 20 * 60 && day.last < 21 * 60],
    ['21:00 以后', day => day.last >= 21 * 60],
  ];
  const tiers = new Map();
  for (const day of workdays) tiers.set(day.tier?.label ?? '—', (tiers.get(day.tier?.label ?? '—') ?? 0) + 1);
  container.replaceChildren(
    h('p', { class: 'section-title' }, '离岗时间分布'),
    ...buckets.map(([label, test]) => {
      const count = workdays.filter(test).length;
      return h('div', { class: 'habit-row' }, h('span', { class: 'small' }, label),
        h('div', { class: 'habit-track' }, h('span', { style: { width: `${(count / workdays.length) * 100}%` } })),
        h('span', { class: 'small num' }, `${count} 天`));
    }),
    h('p', { class: 'section-title' }, '班次'),
    h('p', { class: 'small muted' }, [...tiers].map(([label, count]) => `${label} ${count} 天`).join(' · ')),
  );
}

function renderOfficial(data) {
  const items = data.statistics ?? [];
  $('official-card').hidden = !items.length;
  $('official-stats').replaceChildren(...items.slice(0, 40).flatMap(item => [
    h('dt', {}, item.group ? `${item.group} · ${item.attendanceName}` : item.attendanceName),
    h('dd', {}, `${item.attendanceCount ?? ''} ${item.attendanceUnit ?? ''}`),
  ]));
}

function otLevel(minutes) {
  return minutes <= 0 ? '' : minutes < 60 ? 'l1' : minutes <= 180 ? 'l2' : 'l3';
}

function hasIssue(day) {
  return ['late', 'early', 'late-early', 'missing', 'absent'].includes(day.status) || (day.exceptions ?? []).length > 0;
}

function renderCalendar(view) {
  const grid = $('calendar-grid');
  const first = weekStart(view.period.start);
  const last = addDays(weekStart(view.period.end), 6);
  const byDate = new Map(view.days.map(day => [day.date, day]));
  const current = today();
  const cells = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'].map(name => h('div', { class: 'calendar-head', role: 'columnheader' }, name));
  for (let date = first; date <= last; date = addDays(date, 1)) {
    const day = byDate.get(date);
    if (!day) {
      cells.push(h('div', { class: 'day-cell outside', 'aria-hidden': 'true' }, h('span', { class: 'day-num' }, String(Number(date.slice(8))))));
      continue;
    }
    const classes = ['day-cell', day.dayType !== 'workday' ? day.dayType : '', date === current ? 'today' : '', day.status === 'future' ? 'future' : ''];
    const times = Number.isFinite(day.first) ? `${formatClock(day.first)} – ${Number.isFinite(day.last) ? formatClock(day.last, { nextDayLabel: '+' }) : '?'}` : '';
    cells.push(h('button', {
      type: 'button', class: classes.filter(Boolean).join(' '), role: 'gridcell',
      'aria-label': `${date} ${day.calendar.label} ${STATUS_LABELS[day.status]} 加班 ${formatDuration(day.overtime)}`,
      onclick: () => openDay(date),
    },
    h('div', { class: 'day-top' }, h('span', { class: 'day-num' }, String(Number(date.slice(8)))), h('span', { class: 'day-tag' }, day.calendar.type === 'workday' && !day.calendar.makeup ? (day.tier?.label ?? '') : day.calendar.label)),
    times ? h('div', { class: 'day-times' }, times) : h('div', { class: 'day-times muted' }, day.status === 'future' ? '' : STATUS_LABELS[day.status]),
    day.overtime > 0 ? h('span', { class: 'day-ot ' + otLevel(day.overtime) }, `+${toHours(day.overtime)}h`) : null,
    hasIssue(day) ? h('span', { class: 'day-flag', title: [STATUS_LABELS[day.status], ...(day.exceptions ?? [])].join('、') }) : null,
    day.source === 'manual' ? h('span', { class: 'day-manual' }, '已修正') : null));
  }
  grid.replaceChildren(...cells);
  const range = `${view.period.start} 至 ${view.period.end}`;
  $('calendar-title').textContent = view.period.label === range ? range : `${view.period.label}（${range}）`;
}

const TIMELINE_START = 7 * 60;
const TIMELINE_END = 24 * 60;

function timeline(day) {
  const start = Math.min(TIMELINE_START, day.first ?? TIMELINE_START);
  const end = Math.max(TIMELINE_END, day.last ?? 0);
  const span = end - start;
  const bar = h('div', { class: 'timeline', role: 'img', 'aria-label': '工作时间轴' },
    day.segments.map(segment => h('span', {
      class: 'seg-' + segment.kind,
      title: `${{ work: '正常工作', break: segment.name ?? '休息', buffer: '下班缓冲（不计加班）', overtime: '加班' }[segment.kind]} ${formatClock(segment.from)}–${formatClock(segment.to)}`,
      style: { left: `${((segment.from - start) / span) * 100}%`, width: `${((segment.to - segment.from) / span) * 100}%` },
    })));
  return h('div', {}, bar, h('div', { class: 'timeline-axis' }, [start, start + span / 3, start + (span * 2) / 3, end].map(minute => h('span', {}, formatClock(Math.round(minute / 30) * 30, { nextDayLabel: '+' })))));
}

function filteredDays(view) {
  return view.days.filter(day => {
    if (state.filter === 'overtime') return day.overtime > 0;
    if (state.filter === 'issues') return hasIssue(day);
    if (state.filter === 'rest') return day.restDay;
    return day.status !== 'future';
  });
}

function renderDetails(view) {
  const rows = filteredDays(view).map(day => h('tr', { onclick: () => openDay(day.date), tabindex: 0, onkeydown: event => { if (event.key === 'Enter') openDay(day.date); } },
    h('td', {}, `${day.date.slice(5)} ${WEEKDAY_NAMES[weekday(day.date)]}`),
    h('td', {}, h('span', { class: 'type-pill ' + day.dayType }, day.calendar.makeup ? '调休上班' : DAY_TYPES[day.dayType])),
    h('td', { class: 'mono' }, Number.isFinite(day.first) ? formatClock(day.first) : '—'),
    h('td', { class: 'mono' }, Number.isFinite(day.last) ? formatClock(day.last) : '—'),
    h('td', { class: 'small' }, day.tier ? `${day.tier.label} · ${day.tier.overtimeFrom}` : day.restDay && day.punches.length ? '全天计加班' : '—'),
    h('td', { class: 'num' }, day.workMinutes ? formatDuration(day.workMinutes, { compact: true }) : '—'),
    h('td', { class: 'num' }, h('strong', {}, day.overtime ? formatDuration(day.overtime, { compact: true }) : '—')),
    h('td', {}, h('span', { class: 'status status-' + day.status }, STATUS_LABELS[day.status] + (day.source === 'manual' ? ' · 修正' : ''))),
    h('td', {}, day.segments.length ? timeline(day) : null)));
  $('detail-rows').replaceChildren(...(rows.length ? rows : [h('tr', {}, h('td', { colspan: 9, class: 'muted' }, '没有符合条件的日期。'))]));
  const s = view.summary;
  $('detail-foot').replaceChildren(h('tr', {},
    h('td', { colspan: 5 }, `合计（工作日 ${toHours(s.overtimeByType.workday)}h · 休息日 ${toHours(s.overtimeByType.restday)}h · 节假日 ${toHours(s.overtimeByType.holiday)}h）`),
    h('td', { class: 'num' }, formatDuration(s.workMinutes, { compact: true })),
    h('td', { class: 'num' }, formatDuration(s.overtime, { compact: true })),
    h('td', { colspan: 2 }, '')));
}

// ---------- Day drawer ----------

function openDay(date) {
  const day = state.view?.days.find(item => item.date === date);
  if (!day) return;
  const dialog = $('day-dialog');
  $('day-title').textContent = `${date} ${WEEKDAY_NAMES[weekday(date)]}`;
  $('day-subtitle').textContent = [day.calendar.label, STATUS_LABELS[day.status], day.shift ? `官方班次：${day.shift}` : ''].filter(Boolean).join(' · ');
  const override = state.overrides[date] ?? {};
  const punchesText = (override.punches ?? day.punches).map(minute => formatClock(minute, { nextDayLabel: '+' })).join(' ');

  const punchInput = h('input', { class: 'input', value: punchesText, placeholder: '例如 08:28 20:15 或 08:30 01:20+', 'aria-describedby': 'punch-help' });
  const typeSelect = h('select', { class: 'select' },
    h('option', { value: '' }, `按日历（${DAY_TYPES[day.calendar.type]}）`),
    Object.entries(DAY_TYPES).map(([value, label]) => h('option', { value, selected: override.dayType === value }, label)));
  const excluded = h('input', { type: 'checkbox', checked: Boolean(override.excluded) });
  const note = h('input', { class: 'input', value: override.note ?? '', maxlength: 200, placeholder: '例如 出差、调休' });
  const status = h('p', { class: 'status-line', role: 'status' });

  async function save(event) {
    event.preventDefault();
    const next = {};
    const text = punchInput.value.trim();
    const original = day.punches.map(minute => formatClock(minute, { nextDayLabel: '+' })).join(' ');
    if (text && (override.punches || text !== original)) {
      const values = text.split(/[\s,，、]+/).map(item => {
        const next = /\+$/.test(item);
        const minutes = parseClock(item.replace(/\+$/, ''));
        return minutes === undefined ? NaN : minutes + (next ? 1440 : 0);
      });
      if (values.some(Number.isNaN)) {
        status.textContent = '时间格式应为 HH:mm，跨零点在末尾加 +。';
        return;
      }
      next.punches = values.sort((a, b) => a - b);
    } else if (!text && day.punches.length) next.punches = [];
    if (typeSelect.value) next.dayType = typeSelect.value;
    if (excluded.checked) next.excluded = true;
    if (note.value.trim()) next.note = note.value.trim();
    state.overrides = await saveOverride(store, date, next);
    recompute();
    dialog.close();
    toast('已保存修正');
  }

  async function reset() {
    state.overrides = await saveOverride(store, date, null);
    recompute();
    dialog.close();
    toast('已恢复为 WE-Time 数据');
  }

  const facts = [
    ['到岗', Number.isFinite(day.first)
      ? formatClock(day.first) + (day.actualFirst < day.first ? `（实际 ${formatClock(day.actualFirst)} 打卡）` : '')
      : '—'],
    ['离岗', Number.isFinite(day.last) ? formatClock(day.last) + (day.provisional ? '（当前）' : '') : '—'],
    ['正常下班', Number.isFinite(day.normalEnd) ? formatClock(day.normalEnd) : day.restDay ? '休息日' : '—'],
    ['加班起算', Number.isFinite(day.overtimeFrom) ? formatClock(day.overtimeFrom) : day.restDay ? '到岗即算' : '—'],
    ['在岗工时', formatDuration(day.workMinutes)],
    ['加班', formatDuration(day.overtime)],
  ];
  $('day-body').replaceChildren(
    h('dl', { class: 'kv' }, facts.flatMap(([key, value]) => [h('dt', {}, key), h('dd', {}, value)])),
    day.segments.length ? timeline(day) : null,
    h('p', { class: 'section-title' }, '计算过程'),
    h('ol', { class: 'explain' }, day.explanation.map(line => h('li', {}, line))),
    day.punches.length ? h('div', {}, h('p', { class: 'section-title' }, `打卡记录（${{ raw: '打卡明细', api: '打卡汇总', manual: '手动修正' }[day.source] ?? '—'}）`),
      h('div', { class: 'punch-list' }, day.punches.map((minute, index) => h('span', { class: 'punch-chip' + (index === 0 || index === day.punches.length - 1 ? ' edge' : '') }, formatClock(minute, { nextDayLabel: '+' }))))) : null,
    (day.exceptions ?? []).length ? h('p', { class: 'small' }, `WE-Time 异常：${day.exceptions.join('、')}。可到「异常与审批」处理。`) : null,
    h('p', { class: 'section-title' }, '手动修正'),
    h('p', { class: 'muted small', id: 'punch-help' }, '打卡数据不准（如忘打卡、外出）时可在此修正，只影响本机的加班计算，不会提交到 WE-Time。'),
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, '打卡时间（空格分隔）'), punchInput),
    h('div', { class: 'editor-grid' },
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, '日类型'), typeSelect),
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, '备注'), note)),
    h('label', { class: 'switch' }, excluded, '不计入本期统计'),
    status,
    h('div', { class: 'row' },
      h('button', { class: 'btn btn-primary', type: 'button', onclick: save }, '保存修正'),
      state.overrides[date] ? h('button', { class: 'btn btn-ghost', type: 'button', onclick: reset }, '恢复原始数据') : null),
  );
  dialog.showModal();
}

// ---------- Settings ----------

async function setupSettings() {
  const tenant = await getTenantSettings();
  if (tenant) {
    $('company-code').value = tenant.companyCode;
    $('app-id').value = tenant.appId;
  }
  $('tenant-form').addEventListener('submit', async event => {
    event.preventDefault();
    const saved = await saveTenantSettings({ companyCode: $('company-code').value, appId: $('app-id').value });
    $('tenant-status').textContent = saved ? '已保存。' : '格式不正确：企业代码为字母数字，应用 ID 以 cli_ 开头。';
  });
  $('clear-cache').addEventListener('click', async () => {
    await store.set(STORAGE_KEYS.cache, {});
    state.cache = {};
    toast('已清除缓存的考勤数据');
  });
  $('run-diagnostics').addEventListener('click', runDiagnostics);
  try {
    renderUpdaterPanel($('updater-panel'));
  } catch (error) {
    $('updater-panel').replaceChildren(h('p', { class: 'muted' }, '更新模块加载失败：' + error.message));
  }
}

async function runDiagnostics() {
  const list = $('diagnostics');
  list.replaceChildren();
  const add = (ok, text) => list.append(h('li', { dataset: { ok: String(ok) } }, text));
  const tenant = await getTenantSettings();
  add(Boolean(tenant), tenant ? `企业设置：${tenant.companyCode} / ${tenant.appId}` : '尚未填写企业代码或飞书应用 ID');
  if (!tenant) return;
  let access = await source.hasAccess();
  if (!access) access = await source.requestAccess().catch(() => false);
  add(access, access ? '已授权访问 feishu30.gaiaworkforce.com' : '未授权访问 WE-Time 站点');
  if (!access) return;
  const tabs = await chrome.tabs.query({ url: 'https://feishu30.gaiaworkforce.com/*' });
  add(tabs.length > 0 ? true : 'warn', tabs.length ? `找到 ${tabs.length} 个 WE-Time 标签页：${tabs.map(tab => new URL(tab.url).hash || '/').join('、')}` : '没有打开 WE-Time 标签页（连接时会自动打开）');
  try {
    const probe = await source.run({ op: 'probe' }, { timeout: 15000 });
    add(true, `页面接口可用：${probe.data.companyCode}${probe.data.name ? ' · ' + probe.data.name : ''}`);
    for (const [op, label, extra] of [
      ['periods', '考勤周期', {}],
      ['punch-summary', '打卡汇总', { beginDate: addDays(today(), -6), endDate: today() }],
      ['punch-days', '打卡明细', { dates: [today()] }],
    ]) {
      try {
        const result = await source.run({ op, ...extra }, { timeout: 15000 });
        const size = Array.isArray(result.data) ? result.data.length : Array.isArray(result.data?.periods) ? result.data.periods.length : Object.keys(result.data?.days ?? {}).length;
        add(true, `${label}接口正常（${size} 条）`);
      } catch (error) {
        add(false, `${label}接口失败：${error.message}`);
      }
    }
  } catch (error) {
    add(false, `${error.message}${error.facts ? `（诊断信息：${JSON.stringify(error.facts)}）` : ''}`);
  }
}

// ---------- Boot ----------

async function boot() {
  setupTheme();
  route();
  window.addEventListener('hashchange', route);
  mountVersionChip($('version-chip'), { onOpen: () => { location.hash = '#settings'; } });

  [state.rules, state.overrides, state.cache] = await Promise.all([loadRules(store), loadOverrides(store), cachedPeriods(store)]);
  renderRulesView({
    editor: $('rules-editor'), summary: $('rule-summary'), calculator: $('calculator'), status: $('rules-status'),
    rules: state.rules,
    onChange: async rules => {
      state.rules = await saveRules(store, rules);
      recompute();
      return state.rules;
    },
  });
  await setupSettings();

  const profile = await store.get(STORAGE_KEYS.profile, null);
  const cached = profile?.lastPeriod ? state.cache[profile.lastPeriod] : Object.values(state.cache)[0];
  if (cached) {
    state.data = cached;
    recompute();
    setBanner('显示的是上次读取的数据，正在后台更新…');
  } else renderAll();

  for (const node of [$('connect'), ...document.querySelectorAll('[data-action="connect"]')]) {
    node.addEventListener('click', async () => {
      try {
        // Ask for host access first: any earlier await can drop the user gesture.
        const granted = await source.requestAccess().catch(() => source.hasAccess());
        if (!granted) {
          setBanner('需要允许访问 feishu30.gaiaworkforce.com 才能读取考勤。', 'warning');
          return;
        }
        if (!await getTenantSettings()) {
          location.hash = '#settings';
          setBanner('请先填写企业代码和飞书应用 ID。', 'warning');
          return;
        }
        await refresh({ interactive: true });
      } catch (error) {
        handleError(error);
      }
    });
  }
  $('refresh').addEventListener('click', () => refresh({ interactive: true }));
  $('period-select').addEventListener('change', event => {
    const number = Number(event.target.value);
    const period = state.data?.periods.find(item => item.number === number);
    if (period && state.cache[period.start]) {
      state.data = { ...state.cache[period.start], periods: state.data.periods };
      recompute();
    }
    refresh({ periodNumber: number });
  });
  for (const button of document.querySelectorAll('[data-filter]')) {
    button.addEventListener('click', () => {
      state.filter = button.dataset.filter;
      for (const other of document.querySelectorAll('[data-filter]')) other.setAttribute('aria-pressed', String(other === button));
      if (state.view) renderDetails(state.view);
    });
  }
  $('export-csv').addEventListener('click', () => {
    if (!state.view) return toast('还没有数据');
    download(`加班明细_${state.view.period.start}_${state.view.period.end}.csv`, toCsv(state.view));
  });
  $('copy-summary').addEventListener('click', async () => {
    if (!state.view) return toast('还没有数据');
    const s = state.view.summary;
    const text = `${state.view.period.start} 至 ${state.view.period.end} 加班合计 ${toHours(s.overtime)} 小时（工作日 ${toHours(s.overtimeByType.workday)}，休息日 ${toHours(s.overtimeByType.restday)}，节假日 ${toHours(s.overtimeByType.holiday)}），共 ${s.overtimeDays} 天。`;
    await navigator.clipboard.writeText(text);
    toast('已复制汇总');
  });

  // Keep "today" live while the page stays open.
  setInterval(() => { if (state.data && !state.loading) recompute(); }, 60_000);

  if (await source.hasAccess() && await getTenantSettings()) {
    const tabs = await chrome.tabs.query({ url: 'https://feishu30.gaiaworkforce.com/*' }).catch(() => []);
    if (tabs.length) await refresh();
    else {
      setConnection('idle', '未连接');
      if (cached) setBanner('显示的是上次读取的数据。点「连接 WE-Time」获取最新打卡。');
    }
  } else if (cached) setBanner('显示的是上次读取的数据。点「连接 WE-Time」获取最新打卡。');
}

boot().catch(error => setBanner('工作台启动失败：' + error.message, 'error'));
