import { h } from './dom.mjs';
import { DEFAULT_RULES, describeRules, normalizeRules } from '../core/overtime-rules.mjs';
import { computeDay } from '../core/overtime-engine.mjs';
import { formatClock, formatDuration, parseClock, today } from '../core/time.mjs';

const ROUNDING = [30, 60];

/**
 * Renders the rule editor, the plain-language summary and the overtime calculator.
 * `onChange(rules)` persists and returns the normalized rules.
 */
export function renderRulesView({ editor, summary, calculator, status, rules, onChange }) {
  let current = normalizeRules(rules);
  let timer;

  function timeInput(value, onInput, label) {
    return h('label', { class: 'field' }, h('span', { class: 'field-label' }, label),
      h('input', { class: 'input', type: 'time', value, step: 60, required: true, oninput: event => onInput(event.target.value) }));
  }

  function textInput(value, onInput, label) {
    return h('label', { class: 'field' }, h('span', { class: 'field-label' }, label),
      h('input', { class: 'input', value, maxlength: 20, oninput: event => onInput(event.target.value) }));
  }

  function schedule() {
    clearTimeout(timer);
    status.textContent = '正在保存…';
    timer = setTimeout(async () => {
      const draft = current;
      const saved = await onChange(draft);
      current = saved;
      const shape = rules => JSON.stringify([rules.tiers.map(tier => [tier.arriveBy, tier.normalEnd, tier.overtimeFrom]), rules.breaks.map(item => [item.start, item.end])]);
      if (shape(saved) !== shape(draft)) {
        status.textContent = '有无效的时间段（如下班早于到岗）已被忽略';
        renderEditor();
      } else status.textContent = '已保存，统计已按新规则重算';
      renderSummary();
      renderCalculator();
    }, 450);
  }

  function update(mutator, rerender = false) {
    mutator(current);
    schedule();
    if (rerender) renderEditor();
  }

  function renderEditor() {
    const tiers = current.tiers.map((tier, index) => h('div', { class: 'tier-row' },
      textInput(tier.label, value => update(rules => { rules.tiers[index].label = value; }), '名称'),
      timeInput(tier.arriveBy, value => update(rules => { rules.tiers[index].arriveBy = value; }), '最晚到岗'),
      timeInput(tier.normalEnd, value => update(rules => { rules.tiers[index].normalEnd = value; }), '正常下班'),
      timeInput(tier.overtimeFrom, value => update(rules => { rules.tiers[index].overtimeFrom = value; }), '加班起算'),
      h('button', { class: 'btn btn-ghost small', type: 'button', disabled: current.tiers.length <= 1, title: '删除班次',
        onclick: () => update(rules => { rules.tiers.splice(index, 1); }, true) }, '删除')));
    const breaks = current.breaks.map((item, index) => h('div', { class: 'break-row' },
      textInput(item.name, value => update(rules => { rules.breaks[index].name = value; }), '名称'),
      timeInput(item.start, value => update(rules => { rules.breaks[index].start = value; }), '开始'),
      timeInput(item.end, value => update(rules => { rules.breaks[index].end = value; }), '结束'),
      h('button', { class: 'btn btn-ghost small', type: 'button', onclick: () => update(rules => { rules.breaks.splice(index, 1); }, true) }, '删除')));
    const toggle = (key, label) => h('label', { class: 'switch' },
      h('input', { type: 'checkbox', checked: current[key], onchange: event => update(rules => { rules[key] = event.target.checked; }) }), label);
    const number = (key, label, options, unit) => h('label', { class: 'field' }, h('span', { class: 'field-label' }, label),
      h('select', { class: 'select', onchange: event => update(rules => { rules[key] = Number(event.target.value); }) },
        options.map(value => h('option', { value, selected: current[key] === value }, value === 0 ? '不限' : `${value} ${unit}`))));

    editor.replaceChildren(
      h('p', { class: 'section-title' }, '最早计时'),
      h('p', { class: 'muted small' }, '早于这个时间的打卡按这个时间计算，提早到岗不计入工时和加班（工作日、周末、节假日都适用）。'),
      h('div', { class: 'editor-grid' }, timeInput(current.earliestStart, value => update(rules => { rules.earliestStart = value; }), '最早计时')),
      h('p', { class: 'section-title' }, '弹性班次（按到岗时间自动匹配）'),
      h('p', { class: 'muted small' }, '从上往下匹配：到岗不晚于「最晚到岗」即使用该班次；晚于最后一档记为迟到，按最后一档计算。'),
      ...tiers,
      h('button', { class: 'btn small', type: 'button', disabled: current.tiers.length >= 6, onclick: () => update(rules => {
        const last = rules.tiers.at(-1);
        const minutes = parseClock(last.arriveBy) + 30;
        rules.tiers.push({ label: '新班次', arriveBy: formatClock(minutes), normalEnd: formatClock(parseClock(last.normalEnd) + 30), overtimeFrom: formatClock(parseClock(last.overtimeFrom) + 30) });
      }, true) }, '＋ 添加班次'),
      h('p', { class: 'section-title' }, '休息时间（从工时中剔除）'),
      ...breaks,
      h('button', { class: 'btn small', type: 'button', disabled: current.breaks.length >= 6, onclick: () => update(rules => {
        rules.breaks.push({ name: '休息', start: '15:00', end: '15:15' });
      }, true) }, '＋ 添加休息'),
      h('p', { class: 'section-title' }, '计算选项'),
      toggle('deductBreaksOnRestDays', '周末 / 节假日剔除休息时间'),
      toggle('deductBreaksFromWorkdayOvertime', '工作日加班时段内也剔除休息时间'),
      h('div', { class: 'editor-grid' },
        number('roundingMinutes', '加班取整（向下）', ROUNDING, '分钟'),
        number('minimumOvertimeMinutes', '单日最少计入', [30, 60, 120], '分钟'),
        number('restDayMinimumMinutes', '休息日最少计入', [0, 30, 60, 120, 240], '分钟'),
        number('monthlyTargetHours', '每期加班目标', [0, 10, 20, 30, 36, 40, 60, 80], '小时')),
      h('div', { class: 'row' }, h('button', { class: 'btn btn-danger small', type: 'button', onclick: () => {
        current = normalizeRules(structuredClone(DEFAULT_RULES));
        schedule();
        renderEditor();
      } }, '恢复公司默认规则')),
    );
  }

  function renderSummary() {
    summary.replaceChildren(...describeRules(current).map(line => h('li', {}, line)));
  }

  const calc = { arrive: '08:30', leave: '20:00', type: 'workday' };
  const output = h('div', { class: 'calc-result', role: 'status' });
  function renderCalculator() {
    const arrive = parseClock(calc.arrive);
    let leave = parseClock(calc.leave);
    if (arrive === undefined || leave === undefined) {
      output.replaceChildren('请输入有效时间');
      return;
    }
    if (leave <= arrive) leave += 1440;
    const result = computeDay({ date: '2000-01-03', punches: [arrive, leave], dayType: calc.type }, current, { now: new Date(today() + 'T23:59:00') });
    output.replaceChildren(
      h('div', {}, '加班 ', h('strong', {}, formatDuration(result.overtime, { zero: '0 分' }))),
      h('div', { class: 'small muted' }, `在岗工时 ${formatDuration(result.workMinutes)}${result.lateMinutes ? ` · 迟到 ${formatDuration(result.lateMinutes)}` : ''}${result.earlyMinutes ? ` · 早退 ${formatDuration(result.earlyMinutes)}` : ''}`),
      h('ul', { class: 'small', style: { margin: '8px 0 0', paddingInlineStart: '18px' } }, result.explanation.map(line => h('li', {}, line))));
  }
  calculator.replaceChildren(
    h('div', { class: 'editor-grid' },
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, '到岗'), h('input', { class: 'input', type: 'time', value: calc.arrive, oninput: event => { calc.arrive = event.target.value; renderCalculator(); } })),
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, '离岗'), h('input', { class: 'input', type: 'time', value: calc.leave, oninput: event => { calc.leave = event.target.value; renderCalculator(); } }))),
    h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': '日类型' },
      [['workday', '工作日'], ['restday', '周末'], ['holiday', '节假日']].map(([value, label]) => h('button', {
        type: 'button', 'aria-pressed': String(calc.type === value),
        onclick: event => {
          calc.type = value;
          for (const node of event.target.parentElement.children) node.setAttribute('aria-pressed', String(node === event.target));
          renderCalculator();
        },
      }, label))),
    output,
    h('p', { class: 'muted small' }, '离岗早于到岗时按次日计算。'),
  );

  renderEditor();
  renderSummary();
  renderCalculator();
}
