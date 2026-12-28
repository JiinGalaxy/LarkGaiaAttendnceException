import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAttendanceCalendar } from '../attendance-calendar.mjs';

function fixture(t) {
  const makeElement = () => ({
    children: [], dataset: {}, handlers: new Map(),
    style: { setProperty(name, value) { this[name] = value; } },
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    setAttribute(name, value) { this[name] = value; },
    addEventListener(name, callback) { this.handlers.set(name, callback); },
    querySelectorAll(selector) {
      return this.children.flatMap(child => {
        const matches = child.className?.split(' ').includes(selector.slice(1)) ? [child] : [];
        return [...matches, ...child.querySelectorAll(selector)];
      });
    },
    showModal() { this.open = true; },
    close() { this.open = false; },
  });
  const elements = new Map();
  function byId(id) {
    if (!elements.has(id)) elements.set(id, makeElement());
    return elements.get(id);
  }
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true, value: { createElement: makeElement, getElementById: byId },
  });
  t.after(() => {
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else delete globalThis.document;
  });
  const action = className => Object.assign(makeElement(), { className });
  const calendar = createAttendanceCalendar({
    approverField: () => makeElement(),
    selectRow: row => Object.assign(action('leave-select-row'), { value: row.id, dataset: { eligible: String(row.canApply) } }),
    anomalyTime: row => row.scheduledPunch || '',
    createPunchAction: () => action('punch-correction-action'),
    createSlotLeaveAction: () => action('calendar-apply-action'),
  });
  return { calendar, byId };
}

test('calendar keeps withdrawn slot actions, excludes approved slots and binds eligible selections', t => {
  const { calendar, byId } = fixture(t);
  const date = '2026-12-07';
  const rows = [
    { id: 'arrival', date, types: ['上班未刷卡'], scheduledPunch: '09:00', canApply: true },
    { id: 'departure', date, types: ['早退'], start: date + ' 17:30', end: date + ' 18:00', canApply: true },
  ];
  const forms = [
    { id: 'approved', type: '调休假', status: 'COMPLETED', start: date + ' 09:00', end: date + ' 09:30' },
    { id: 'withdrawn', type: '调休假', status: 'CANCEL', start: date + ' 17:30', end: date + ' 18:00' },
  ];

  calendar.render({ start: date, end: date }, rows, forms, 1);
  const day = byId('calendar-rows').children[0].children[0];
  const [morning, afternoon] = day.querySelectorAll('.calendar-slot');
  assert.equal(morning.querySelectorAll('.punch-correction-action').length, 0);
  assert.equal(morning.querySelectorAll('.leave-select-row').length, 0);
  assert.equal(afternoon.querySelectorAll('.calendar-apply-action').length, 1);
  assert.equal(afternoon.querySelectorAll('.punch-correction-action').length, 1);
  const [checkbox] = afternoon.querySelectorAll('.leave-select-row');
  assert.equal(checkbox.dataset.calendarDate, date);
  assert.equal(checkbox.dataset.calendarTime, '18:00');
  assert.equal(checkbox.dataset.calendarFullShift, 'false');
  assert.equal(day.querySelectorAll('.calendar-date')[0].textContent, '07');
  assert.equal(morning.querySelectorAll('.calendar-slot-clock')[0].textContent, '09:00');
  assert.equal(morning.querySelectorAll('.calendar-slot-label')[0].textContent, '上班');
  assert.equal(afternoon.querySelectorAll('.calendar-slot-label')[0].textContent, '下班');
  afternoon.querySelectorAll('.calendar-leave-retired')[0].handlers.get('click')();
  assert.equal(byId('leave-history-dialog').open, true);
});

test('weekday labels follow the horizontally scrolled calendar rows', t => {
  const { byId } = fixture(t);
  const calendarScroll = byId('calendar-scroll');
  calendarScroll.scrollLeft = 72;
  calendarScroll.handlers.get('scroll')();
  assert.equal(byId('calendar-weekday-axis').style['--calendar-weekday-offset'], '-72px');
});
