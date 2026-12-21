import { element } from './progress-card.mjs';
import { lateMinutes, lateTransferLimits } from './we-time-model.mjs';

const key = 'aeoms-transfer-reasons-v1';
const defaults = [
  { max: 30, text: '交通拥堵' },
  { max: 60, text: '个人原因请假1小时' },
  { max: 90, text: '家里有事需要处理' },
];
const byId = id => document.getElementById(id);
const byTime = (a, b) => a.max - b.max;
const label = max => max === 30 ? '30 分钟以内' : max / 60 + ' 小时以内';
const validReason = value => Boolean(value.trim()) && value.length <= 200;

export function matchTransferRule(rules, minutes) {
  return rules.find(rule => rule.max >= minutes);
}

// A deliberately empty list must survive a reload. Never guess a reason if preferences are unreadable.
export function readTransferRules() {
  try {
    const value = window.localStorage.getItem(key);
    const rules = value === null ? defaults : JSON.parse(value);
    if (Array.isArray(rules) && rules.length <= lateTransferLimits.length &&
        rules.every(r => lateTransferLimits.includes(r?.max) && typeof r.text === 'string' && validReason(r.text)) &&
        new Set(rules.map(r => r.max)).size === rules.length) {
      return rules.map(({ max, text }) => ({ max, text: text.trim() })).sort(byTime);
    }
  } catch { /* Leave descriptions blank for manual review. */ }
  return [];
}

function reasonInput(value, name) {
  const input = element('input');
  input.type = 'text';
  input.maxLength = 200;
  input.value = value;
  input.setAttribute('aria-label', name);
  return input;
}

export function mountTransferSettings(onSaved) {
  const dialog = byId('transfer-settings-dialog');
  const list = byId('transfer-rule-list');
  const trial = byId('transfer-trial');
  const save = byId('transfer-rule-save');
  const add = byId('transfer-rule-add');
  const undo = byId('transfer-rule-undo');
  const error = byId('transfer-rule-error');
  let draft, removed, initial;

  function preview() {
    const n = Number(trial.value);
    const valid = Number.isInteger(n) && n > 0 && n <= 480;
    const match = valid && matchTransferRule(draft, n);
    byId('transfer-trial-hours').textContent = valid ? Math.ceil(n / 30) / 2 + ' 小时' : '—';
    byId('transfer-match').textContent = !valid ? '试算范围' : match ? '匹配规则 · ' + label(match.max) : '未匹配规则';
    byId('transfer-trial-result').textContent = !valid ? '请输入 1 到 480 的整数' :
      match ? match.text.trim() || '请填写这条规则的理由' : '提交前手动填写理由';
    draft.forEach((rule, i) => { list.children[i].dataset.matched = String(rule === match); });
    save.disabled = draft.some(rule => !validReason(rule.text));
    error.textContent = save.disabled ? '每条理由需填写 1 到 200 字。也可以删除不用的规则。' : '';
  }

  function render(focus) {
    draft.sort(byTime);
    const used = new Set(draft.map(rule => rule.max));
    list.replaceChildren();
    for (const rule of draft) {
      const row = element('div', '', 'transfer-rule');
      const select = element('select');
      select.setAttribute('aria-label', '迟到上限 · ' + label(rule.max));
      for (const max of lateTransferLimits) {
        const option = element('option', label(max));
        option.value = String(max);
        option.disabled = max !== rule.max && used.has(max);
        select.append(option);
      }
      select.value = String(rule.max);
      select.addEventListener('change', () => {
        const max = Number(select.value);
        if (lateTransferLimits.includes(max) && !used.has(max)) rule.max = max;
        render(rule);
      });
      const input = reasonInput(rule.text, label(rule.max) + '的请假理由');
      input.placeholder = '填写请假理由，最多 200 字';
      input.addEventListener('input', () => {
        rule.text = input.value;
        preview();
      });
      const del = element('button', '删除', 'button compact text-button');
      del.type = 'button';
      del.setAttribute('aria-label', '删除' + label(rule.max) + '的规则');
      del.addEventListener('click', () => {
        removed = rule;
        draft = draft.filter(r => r !== rule);
        render();
      });
      row.append(select, input, del);
      list.append(row);
      if (rule === focus) input.focus();
    }
    if (!draft.length) list.append(element('p', '暂未设置规则，请逐笔填写理由。', 'empty muted'));
    add.disabled = used.size === lateTransferLimits.length;
    undo.hidden = !removed || used.has(removed.max);
    preview();
  }

  function insert(rule) {
    if (!rule || draft.some(r => rule.max === r.max)) return;
    draft.push(rule);
    removed = null;
    render(rule);
  }

  add.addEventListener('click', () => {
    const max = lateTransferLimits.find(value => !draft.some(r => r.max === value));
    if (max) insert({ max, text: '' });
  });
  undo.addEventListener('click', () => insert(removed));
  trial.addEventListener('input', preview);
  byId('transfer-rule-cancel').addEventListener('click', () => dialog.close());
  byId('transfer-settings').addEventListener('click', () => {
    draft = readTransferRules();
    initial = JSON.stringify(draft);
    removed = null;
    trial.value = '49';
    render();
    dialog.showModal();
  });
  save.addEventListener('click', () => {
    if (!dialog.open || save.disabled) return;
    if (initial !== JSON.stringify(readTransferRules())) {
      error.textContent = '其他工作台已修改规则。请取消后重新打开设置。';
      return;
    }
    try {
      window.localStorage.setItem(key, JSON.stringify(draft.map(({ max, text }) => ({ max, text: text.trim() }))));
    } catch {
      error.textContent = '保存失败，请检查浏览器的本地存储设置。';
      return;
    }
    dialog.close();
    onSaved();
  });
}

// Keep the reviewed inputs scoped to one dialog. Only plain strings enter the submission queue.
export function reviewTransferReasons(entries, rules) {
  const box = byId('transfer-review');
  const notice = byId('transfer-review-notice');
  const confirm = byId('calendar-batch-confirm');
  const fields = entries.map(({ row, plan }) => {
    const minutes = lateMinutes(row);
    const rule = matchTransferRule(rules, minutes);
    const line = element('label', '', 'transfer-review-line');
    const info = element('span');
    info.append(element('strong', plan.start + '–' + plan.end.slice(11)),
      element('span', '迟到 ' + minutes + ' 分钟 · 调休 ' + plan.minutes / 60 + ' 小时', 'muted'));
    const note = element('span');
    const input = reasonInput(rule?.text ?? '', plan.start + ' 详细说明');
    input.placeholder = '请补填详细说明';
    note.append(element('span', rule ? '匹配规则 · ' + label(rule.max) : '未匹配规则', rule ? 'muted' : 'reason-missing'), input);
    line.append(info, note);
    box.append(line);
    input.addEventListener('input', validate);
    return input;
  });
  function validate() {
    const count = fields.filter(input => !validReason(input.value)).length;
    notice.textContent = count ? '还有 ' + count + ' 笔需填写 1 到 200 字的详细说明。' : '此处修改只影响本次对应单据。';
    confirm.disabled = count > 0;
    return !count;
  }
  validate();
  return () => validate() ? fields.map(input => input.value.trim()) : null;
}
