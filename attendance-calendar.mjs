import { element } from './progress-card.mjs';
import { buildAttendanceCalendar, hasCalendarSlotLeave, isPendingLeave, punchActionTimes, STATUS_LABELS } from './we-time-model.mjs';

const morningSlot = { label: '上班打卡', time: '09:00', entriesKey: 'morning', formsKey: 'morningForms' };
const afternoonSlot = { label: '下班打卡', time: '18:00', entriesKey: 'afternoon', formsKey: 'afternoonForms' };

function leaveState(forms) {
  if (!forms.length) return null;
  if (forms.some(isPendingLeave)) return { label: '已有请假单', tone: 'pending' };
  if (forms.some(form => form.status === 'COMPLETED')) return { label: '已通过请假单', tone: 'approved' };
  const statuses = new Set(forms.map(form => form.status));
  const [status] = statuses;
  const label = statuses.size === 1 && STATUS_LABELS[status] ? STATUS_LABELS[status] + '请假单' : '历史请假单';
  return { label, tone: 'retired' };
}

function leaveHistoryRow(form) {
  const line = element('tr');
  const date = form.start.slice(0, 10);
  const isSameDay = form.end.slice(0, 10) === date;
  const kind = element('td', form.type);
  const status = STATUS_LABELS[form.status];
  if (status) kind.append(element('span', status, 'status status-' + form.status));
  line.append(
    element('td', date, 'date'),
    element('td', isSameDay ? form.start.slice(11) : form.start, 'interval'),
    element('td', isSameDay ? form.end.slice(11) : form.end, 'interval'),
    kind,
    element('td', form.reason || '—'),
    element('td', form.description || '—'),
  );
  return line;
}

export function createAttendanceCalendar({ selectRow, anomalyTime, createPunchAction, createSlotLeaveAction }) {
  const rows = document.getElementById('calendar-rows');
  const dialog = document.getElementById('leave-history-dialog');
  const title = document.getElementById('leave-history-title');
  const historyRows = document.getElementById('leave-history-rows');
  document.getElementById('leave-history-close').addEventListener('click', () => dialog.close());
  // Measure intrinsic content so one tall slot can raise every date without adding inner scrollbars.
  const slotObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    const contents = [...rows.querySelectorAll('.calendar-slot-content')];
    const height = Math.ceil(contents.reduce((maximum, content) => Math.max(maximum, content.getBoundingClientRect().height), 0));
    if (height) rows.style.setProperty('--calendar-slot-content-size', `${height}px`);
  }) : null;

  function leaveHistoryButton(date, slot, forms, { label, tone }) {
    const button = element('button', label, 'button compact calendar-leave calendar-leave-' + tone);
    button.type = 'button';
    button.setAttribute('aria-label', `${date} ${slot} ${label}，${forms.length} 张`);
    button.setAttribute('aria-haspopup', 'dialog');
    button.addEventListener('click', () => {
      title.textContent = `${date} ${slot}的请假单`;
      historyRows.replaceChildren(...forms.map(leaveHistoryRow));
      dialog.showModal();
    });
    return button;
  }

  function entry(row, shift) {
    const item = element('label', '', 'calendar-entry');
    const summary = element('span', '', 'calendar-entry-text');
    const options = { showShiftLeave: false };
    summary.append(element('span', row.types.join('、')), element('span', anomalyTime(row, options), 'muted'));
    item.append(selectRow(row.pairedDeparture && shift?.canApply ? shift : row, options), summary);
    return item;
  }

  function clockSlot(day, slot, { forms, tabId, shift, fullShiftCovered }) {
    const { label, time } = slot;
    const entries = day[slot.entriesKey];
    const slotForms = day[slot.formsKey];
    const section = element('div', '', 'calendar-slot');
    const showLabel = day.inPeriod || entries.length || slotForms.length;
    section.append(element('span', showLabel ? label : '', 'calendar-slot-label'));
    const content = element('div', '', 'calendar-slot-content');
    const history = leaveState(slotForms);
    const canApply = day.inPeriod && entries.length > 0 && (!history || history.tone === 'retired') &&
      (!shift || (slot === morningSlot && !fullShiftCovered));
    const eligiblePunch = entries.find(row => punchActionTimes(row, forms).includes(time));
    const actions = element('div', '', 'calendar-slot-actions');
    if (canApply) actions.append(shift
      ? createSlotLeaveAction(day.date, time, [shift], tabId, { fullShift: true })
      : createSlotLeaveAction(day.date, time, entries, tabId));
    if (eligiblePunch) actions.append(createPunchAction(eligiblePunch, time, tabId, '补卡'));
    const children = entries.map(row => entry(row, shift));
    if (history) {
      const records = element('div', '', 'calendar-slot-records');
      records.append(leaveHistoryButton(day.date, label, slotForms, history));
      children.push(records);
    }
    if (canApply) children.unshift(actions);
    else if (eligiblePunch) children.push(actions);
    content.append(...children);
    section.append(content);
    return section;
  }

  function calendarDay(day, options) {
    const cell = element('td', '', day.inPeriod ? 'calendar-day' : 'calendar-day calendar-outside');
    cell.dataset.date = day.date;
    const [, month, date] = day.date.split('-');
    const dayLabel = element('time', `${Number(month)}/${Number(date)}`, 'calendar-date');
    dayLabel.dateTime = day.date;
    const heading = element('div', '', 'calendar-day-heading');
    heading.append(dayLabel);
    const shift = day.afternoon.some(row => row.pairedDeparture) ? day.morning.find(row => row.shiftLeave) : undefined;
    const fullShiftCovered = shift && hasCalendarSlotLeave({ date: day.date, time: morningSlot.time }, options.forms, shift.shiftLeave);
    const slotOptions = { ...options, shift, fullShiftCovered };
    if (day.unclassified.length) {
      const unclassified = element('details', '', 'calendar-unclassified');
      const summary = element('summary', '待核对');
      summary.setAttribute('aria-label', `查看 ${day.date} 的时段待核对异常`);
      const entries = element('div', '', 'calendar-unclassified-content');
      entries.append(...day.unclassified.map(row => entry(row, shift)));
      unclassified.append(summary, entries);
      heading.append(unclassified);
    }
    cell.append(
      heading,
      clockSlot(day, morningSlot, slotOptions),
      clockSlot(day, afternoonSlot, slotOptions),
    );
    return cell;
  }

  return {
    clear() {
      slotObserver?.disconnect();
      rows.replaceChildren();
      historyRows.replaceChildren();
      if (dialog.open) dialog.close();
    },
    render(period, anomalies, forms, tabId) {
      slotObserver?.disconnect();
      const weeks = buildAttendanceCalendar(period, anomalies, forms);
      const options = { forms, tabId };
      rows.replaceChildren(...weeks.map(week => {
        const line = element('tr');
        line.append(...week.map(day => calendarDay(day, options)));
        return line;
      }));
      if (slotObserver) {
        for (const content of rows.querySelectorAll('.calendar-slot-content')) slotObserver.observe(content);
      }
    },
  };
}
