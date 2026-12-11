import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { stagePunchCorrection } from '../punch-correction-page.mjs';

const draftRoute = '#/request-exception';
const date = '2026-12-04';

function fixture({
  origin = 'https://feishu30.gaiaworkforce.com', initialRoute = '#/work', hours = ['09', '17', '18'],
  reasons = ['请选择', '忘打卡', '其他'], descriptionReadOnly = false, requiredMarker = '',
  fieldLabels = ['异常日期', '异常类型', '申诉原因', '申诉时间'],
  punchTypes = ['上班未刷卡', '下班未刷卡'], extraField = false,
  pickerWheelOnly = false, pickerTranslationKeys = false, windowsPicker = false, monthLabel = '月',
  receipt = '', previousReceipt = '', afterSubmitRoute, validation = '', networkFailure = false,
  loading = false, duplicateSubmit = false, advanceOnDescription = 0,
} = {}) {
  let route = initialRoute;
  const navigations = [];
  let now = 0;
  let popup;
  let note;
  let reasonClicks = 0;
  let submitClicks = 0;
  let success = previousReceipt ? node(previousReceipt) : null;
  const initialValues = { date: '2026-12-05', type: '迟到', time: '17:05', reason: '请选择', description: '' };
  const values = { ...initialValues };

  function node(value, { all = () => [], click = () => {}, getAttribute = () => null } = {}) {
    return {
      get innerText() { return typeof value === 'function' ? value() : value; },
      get textContent() { return this.innerText; },
      getClientRects: () => [{}],
      querySelectorAll: all,
      querySelector: selector => all(selector)[0] ?? null,
      getAttribute,
      click,
    };
  }

  function openPicker(groups, commit) {
    const selected = groups.map(group => group.selected);
    const wheels = groups.map(({ label, options }, index) => {
      const items = options.map(value => Object.assign(node(value, {
        click() { if (!pickerWheelOnly || !label) selected[index] = value; },
      }), {
        classList: { contains: name => name === 'selected' && selected[index] === value },
        closest: selector => selector === '.gui-picker-group' ? wheel : null,
      }));
      const wheel = node('', { all: selector => selector === '.group-item' ? items :
        selector === '.group-label' ? [node(label)] : [] });
      wheel.dispatchEvent = event => {
        if (event.type !== 'wheel') return;
        const current = options.indexOf(selected[index]);
        const delta = event.deltaY / (windowsPicker ? 20 : 1) / 34;
        const next = current + (delta > 0 ? Math.ceil(delta) : Math.floor(delta));
        selected[index] = options[Math.min(options.length - 1, Math.max(0, next))];
      };
      return wheel;
    });
    popup = node('', { all(selector) {
      if (selector === '.gui-picker-group') return wheels;
      if (selector === '.group-item') return wheels.flatMap(wheel => wheel.querySelectorAll(selector));
      if (selector === '.gui-picker__action') return [
        node(pickerTranslationKeys ? 'btn.cancel' : '取消', { click() { popup = null; } }),
        node(pickerTranslationKeys ? 'btn.ok' : '确定', { click() { commit(selected); popup = null; } }),
      ];
      return [];
    } });
  }

  const pickerLabel = (label, key) => pickerTranslationKeys ? 'cmpt.datepicker.' + key : label;

  function chooseDate() {
    const parts = values.date.split('-');
    openPicker([
      { label: pickerLabel('年', 'year'), options: ['2026'] },
      { label: pickerLabel(monthLabel, 'month'), options: ['11', '12'] },
      { label: pickerLabel('日', 'date'), options: ['03', '04', '05'] },
    ].map((group, index) => ({ ...group, selected: parts[index] })), parts => { values.date = parts.join('-'); });
  }

  function chooseTime() {
    const [hour, minute] = values.time.split(':');
    openPicker([
      { label: pickerLabel('时', 'hour'), options: hours, selected: hour || hours[0] },
      { label: pickerLabel('分', 'minute'), options: ['00', '05'], selected: minute || '00' },
    ], parts => { values.time = parts.join(':'); });
  }

  const cell = (label, value, control, click) => node('', { all(selector) {
    if (selector === '.gui-cell-label') return [node(label + requiredMarker)];
    if (selector === '.gui-cell-value') return [node(value)];
    return selector === control ? [node(value, { click })] : [];
  } });
  const cells = [
    cell(fieldLabels[0], () => values.date, '.gui-datepicker', chooseDate),
    cell(fieldLabels[1], () => values.type, '.gui-select', () => openPicker([
      { label: '', options: ['迟到', ...punchTypes], selected: values.type },
    ], ([type]) => { values.type = type; })),
    cell(fieldLabels[2], () => values.reason, '.gui-select', () => {
      reasonClicks++;
      openPicker([{ label: '', options: reasons, selected: values.reason }], ([reason]) => {
        values.reason = reason;
        values.time = '';
      });
    }),
    cell(fieldLabels[3], () => values.time, '.gui-datepicker', chooseTime),
  ];
  if (extraField) cells.splice(1, 0, cell('未知控件', () => '', '.gui-datepicker', () => {}));
  class TextArea {
    #value = '';
    get value() { return this.#value; }
    set value(value) { this.#value = value; }
    dispatchEvent(event) {
      if (event.type === 'input' && event.bubbles) {
        values.description = this.value;
        now += advanceOnDescription;
      }
    }
    getClientRects() { return [{}]; }
  }
  const description = Object.assign(new TextArea(), { placeholder: '请输入详细描述', readOnly: descriptionReadOnly });
  const shadow = Object.assign(new TextArea(), { placeholder: '' });
  const originalSubmit = node('提交', { click() {
    submitClicks++;
    if (receipt) success = node(receipt);
    if (afterSubmitRoute) route = afterSubmitRoute;
  } });
  const validationHint = node('', { getAttribute: attribute => attribute === 'data-hint' ? validation : null });
  const group = node('', { all: selector => selector === ':scope > .gui-cell' ? cells : [] });
  const card = node('', { all: selector => selector === ':scope > .gui-cells:first-child' ? [group] : [] });
  const page = node('', { all: selector => selector === '.gui-cell' ? cells :
    selector === '.card-wrapper' ? [card] :
    selector === 'textarea' ? [description, shadow] :
    selector === '.hr1-hint.error[data-hint]' && submitClicks && validation ? [validationHint] :
    selector.startsWith('button.gui-btn.type-primary') ? (duplicateSubmit ? [originalSubmit, node('提交')] : [originalSubmit]) : [] });
  page.prepend = element => { note = element; };
  const document = node('', { all(selector) {
    if (selector === '.gui-picker-wrapper .gui-picker') return popup ? [popup] : [];
    if (selector.startsWith('.appeal-page')) return route === draftRoute ? [page] : [];
    if (selector === '.gui-toptip[type="success"] .message') return success ? [success] : [];
    if (selector === '.gui-toptip[type="error"] .message' && submitClicks && networkFailure) {
      return [node('Turn on cellular data or use a wireless LAN to connect to the network')];
    }
    if (selector === '.gui-toast, .gui-dialog' && submitClicks && loading) return [node('正在提交')];
    if (selector.startsWith('button')) return [originalSubmit];
    return [];
  } });
  document.createElement = () => ({
    style: {}, children: [], setAttribute() {},
    addEventListener(type, handler) { this[type] = handler; },
    append(...children) { this.children.push(...children); },
  });
  document.getElementById = () => null;
  const context = vm.createContext({
    document,
    location: { origin, pathname: '/', get hash() { return route; }, set hash(value) { navigations.push(value); route = value; } },
    Date: class extends Date { static now() { return now; } },
    navigator: { userAgent: windowsPicker ? 'Windows' : 'Macintosh' },
    HTMLTextAreaElement: TextArea,
    Event: class { constructor(type, options) { this.type = type; Object.assign(this, options); } },
    WheelEvent: class { constructor(type, options) { this.type = type; Object.assign(this, options); } },
    setTimeout(callback, delay) { now += delay; queueMicrotask(callback); },
  });

  const run = vm.runInContext(`(${stagePunchCorrection.toString()})`, context);
  return { run, values, initialValues, navigations, retry: () => note.children.find(element => element.type === 'button').click(),
    get noteText() { return note?.children[0]?.textContent; },
    get route() { return route; }, get untouched() { return reasonClicks === 0 && submitClicks === 0; },
    get submitted() { return submitClicks > 0; }, get submitClicks() { return submitClicks; },
    get shadowValue() { return shadow.value; } };
}

test('prefills the official reason and description and sets the time after choosing the reason', async () => {
  for (const [time, type] of [['09:00', '上班未刷卡'], ['18:00', '下班未刷卡']]) {
    const page = fixture();
    const result = await page.run({ date, time });
    assert.equal(result.ok, true, result.message);
    assert.equal(result.prepared, true);
    assert.deepEqual(page.values, { date, type, time, reason: '其他', description: '漏打卡补卡' });
    assert.equal(page.route, draftRoute);
    assert.equal(page.submitted, false);
    assert.equal(page.shadowValue, '');
  }
});

test('clicks the verified official submit once and requires a fresh official acceptance message', async () => {
  for (const receipt of ['您的异常申请单已提交成功', 'Your exception information has been submitted for review']) {
    const page = fixture({ receipt, afterSubmitRoute: '#/my-forms' });
    const result = await page.run({ date, time: '18:00', description: '已按实际时间核对', submit: true });
    assert.equal(result.ok, true, result.message);
    assert.equal(result.submitted, true);
    assert.equal(result.submissionAttempted, true);
    assert.equal(page.submitClicks, 1);
    assert.equal(page.route, '#/my-forms');
    assert.equal(page.values.description, '已按实际时间核对');
    assert.equal(page.noteText, undefined);
  }
});

test('sets date and time when the official picker wheels do not respond to a click', async () => {
  for (const windowsPicker of [false, true]) {
    const page = fixture({ pickerWheelOnly: true, windowsPicker, receipt: '您的异常申请单已提交成功' });
    const result = await page.run({ date, time: '18:00', submit: true });
    assert.equal(result.submitted, true, result.message);
    assert.equal(page.values.date, date);
    assert.equal(page.values.time, '18:00');
    assert.equal(page.submitClicks, 1);
  }
});

test('accepts the official Chinese months label before filling the time', async () => {
  const page = fixture({ monthLabel: '月份' });
  const result = await page.run({ date, time: '09:00' });
  assert.equal(result.prepared, true, page.noteText);
  assert.equal(page.values.date, date);
  assert.equal(page.values.time, '09:00');
  assert.equal(page.submitClicks, 0);
});

test('uses the official untranslated picker column and confirmation labels', async () => {
  const page = fixture({ pickerTranslationKeys: true });
  const result = await page.run({ date, time: '18:00' });
  assert.equal(result.prepared, true, page.noteText);
  assert.equal(page.values.date, date);
  assert.equal(page.values.time, '18:00');
  assert.equal(page.submitClicks, 0);
});

test('leaves an incomplete, ambiguous-button, or expired form without submitting', async () => {
  for (const [page, expected, expiresAt] of [
    [fixture({ hours: ['09'] }), 'INCOMPLETE'],
    [fixture({ duplicateSubmit: true }), 'INCOMPLETE'],
    [fixture({ advanceOnDescription: 100 }), 'TIMEOUT', 50],
  ]) {
    const result = await page.run({ date, time: '18:00', submit: true, expiresAt });
    assert.equal(result.error, expected);
    assert.equal(result.submissionAttempted, false);
    assert.equal(page.submitClicks, 0);
    assert.equal(page.route, '#/work');
  }
});

test('never treats an old success toast, navigation, or transport error as a fresh receipt', async () => {
  for (const [page, finalRoute] of [
    [fixture({ previousReceipt: '您的异常申请单已提交成功', afterSubmitRoute: '#/messages' }), '#/messages'],
    [fixture({ networkFailure: true }), '#/work'],
    [fixture({ loading: true }), draftRoute],
  ]) {
    const result = await page.run({ date, time: '18:00', submit: true });
    assert.equal(result.error, 'UNCONFIRMED');
    assert.equal(result.submitted, false);
    assert.equal(result.submissionAttempted, true);
    assert.equal(page.submitClicks, 1);
    assert.equal(page.route, finalRoute);
  }
});

test('returns a fresh official inline validation message without another submission click', async () => {
  const validation = '申诉原因不能为空';
  const page = fixture({ validation });
  const result = await page.run({ date, time: '18:00', submit: true });
  assert.equal(result.error, 'VALIDATION');
  assert.equal(result.message, validation);
  assert.equal(result.submissionAttempted, true);
  assert.equal(page.submitClicks, 1);
  assert.equal(page.route, '#/work');
});

test('prefills the edited description with internal spaces and line breaks intact', async () => {
  const page = fixture();
  const description = ' 昨天到岗后  忘记打卡\r\n请按实际时间补录 \n ';
  const expected = '昨天到岗后  忘记打卡\n请按实际时间补录';
  const result = await page.run({ date, time: '09:00', description });
  assert.equal(result.prepared, true);
  assert.equal(page.values.description, expected);
  assert.ok(page.noteText.includes(expected));
  assert.equal(page.submitted, false);

  const incomplete = fixture({ descriptionReadOnly: true });
  const partial = await incomplete.run({ date, time: '09:00', description });
  assert.equal(partial.prepared, false);
  assert.ok(incomplete.noteText.includes(expected));
  assert.equal(incomplete.values.description, '');
});

test('uses the default for a blank description and rejects invalid descriptions before navigation', async () => {
  const page = fixture();
  assert.equal((await page.run({ date, time: '18:00', description: ' \n\t ' })).prepared, true);
  assert.equal(page.values.description, '漏打卡补卡');

  for (const description of [42, null, '字'.repeat(201)]) {
    const invalid = fixture();
    const result = await invalid.run({ date, time: '18:00', description });
    assert.equal(result.error, 'INVALID');
    assert.deepEqual(invalid.navigations, []);
    assert.deepEqual(invalid.values, invalid.initialValues);
  }
});

test('recognizes the official required field labels when their DOM text includes an asterisk', async () => {
  for (const requiredMarker of ['*', '\n*']) {
    const page = fixture({ requiredMarker });
    const result = await page.run({ date, time: '18:00' });
    assert.equal(result.ok, true, result.message);
    assert.equal(result.prepared, true);
    assert.deepEqual(page.values, { date, type: '下班未刷卡', time: '18:00', reason: '其他', description: '漏打卡补卡' });
    assert.equal(page.submitted, false);
  }
});

test('uses the verified single-form structure when WE-Time renders alternative label translations', async () => {
  const page = fixture({ requiredMarker: '*', fieldLabels: ['Date of Exception', 'Category', 'Reason to Appeal', 'Requested Time'] });
  const result = await page.run({ date, time: '18:00', description: '下班忘记打卡' });
  assert.equal(result.ok, true, result.message);
  assert.equal(result.prepared, true);
  assert.deepEqual(page.values, { date, type: '下班未刷卡', time: '18:00', reason: '其他', description: '下班忘记打卡' });
});

test('prefills the exact official option when a locale displays the untranslated option keys', async () => {
  const page = fixture({
    requiredMarker: '*',
    fieldLabels: ['bsh.form.exceptionDate', 'bsh.form.exceptionType', 'bsh.form.reason.exceptionReason', 'bsh.form.exceptionTime'],
    punchTypes: ['bsh.form.exceptionDate.30', 'bsh.form.exceptionDate.31'],
  });
  const result = await page.run({ date, time: '18:00' });
  assert.equal(result.prepared, true, result.message);
  assert.equal(page.values.type, 'bsh.form.exceptionDate.31');
  assert.equal(page.submitted, false);
});

test('keeps a loaded form available without guessing fields when its structure differs', async () => {
  const page = fixture({ extraField: true, fieldLabels: ['Date of Exception', 'Category', 'Reason to Appeal', 'Requested Time'] });
  const result = await page.run({ date, time: '18:00', description: '下班忘记打卡' });
  assert.equal(result.ok, true, result.message);
  assert.equal(result.prepared, false);
  assert.equal(page.route, draftRoute);
  assert.equal(page.values.date, page.initialValues.date);
  assert.equal(page.values.reason, page.initialValues.reason);
  assert.equal(page.values.description, '下班忘记打卡');
  assert.equal(page.untouched, true);
});

test('a missing time option leaves the official draft open for manual completion', async () => {
  const page = fixture({ hours: ['09', '17'] });
  const result = await page.run({ date, time: '18:00' });
  assert.equal(result.ok, true, result.message);
  assert.equal(result.prepared, false);
  assert.equal(page.route, draftRoute);
  assert.notEqual(page.values.time, '18:00');
  assert.equal(page.values.reason, '其他');
  assert.equal(page.values.description, '漏打卡补卡');
  assert.equal(page.submitted, false);
});

test('preserves a partial draft if no Other option or no editable description is available', async () => {
  const missingReason = fixture({ reasons: ['请选择', '忘打卡'] });
  const missingDescription = fixture({ descriptionReadOnly: true });
  for (const page of [missingReason, missingDescription]) {
    const result = await page.run({ date, time: '09:00' });
    assert.equal(result.ok, true, result.message);
    assert.equal(result.prepared, false);
    assert.equal(page.values.time, '09:00');
    assert.equal(page.route, draftRoute);
    assert.equal(page.submitted, false);
  }
  assert.equal(missingReason.values.reason, '请选择');
  assert.equal(missingReason.values.description, '漏打卡补卡');
  assert.equal(missingDescription.values.reason, '其他');
  assert.equal(missingDescription.values.description, '');
});

test('reapplies a cleared time only while date and type still identify the same draft', async () => {
  const page = fixture();
  const result = await page.run({ date, time: '18:00' });
  assert.equal(result.prepared, true);
  page.values.time = '17:05';
  await page.retry();
  assert.equal(page.values.time, '18:00');
  page.values.date = '2026-12-05';
  page.values.time = '17:05';
  await page.retry();
  assert.equal(page.values.time, '17:05');
  assert.equal(page.submitted, false);
});

test('ignores invalid or out-of-site requests and preserves an already open draft', async () => {
  for (const [page, command] of [
    [fixture(), { date: '2026-02-31', time: '09:00' }],
    [fixture(), { date, time: '12:00' }],
    [fixture({ origin: 'https://example.test' }), { date, time: '18:00' }],
    [fixture({ initialRoute: draftRoute }), { date, time: '09:00' }],
    [fixture({ initialRoute: '#/request-exception-batch' }), { date, time: '18:00', submit: true }],
    [fixture({ initialRoute: '#/request-leave-batch' }), { date, time: '18:00', submit: true }],
  ]) {
    const originalRoute = page.route;
    const result = await page.run(command);
    assert.notEqual(result.prepared, true);
    assert.equal(page.route, originalRoute);
    assert.deepEqual(page.values, page.initialValues);
    assert.equal(page.untouched, true);
  }
});
