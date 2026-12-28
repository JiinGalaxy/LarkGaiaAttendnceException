import { element } from './progress-card.mjs';
import { attendanceTime, buildAttendanceCalendar, hasCalendarSlotLeave, isPendingLeave, punchActionTimes, sortProcessingForms, STATUS_LABELS } from './we-time-model.mjs';

const morningSlot = { label: '上班', time: '09:00', entriesKey: 'morning', formsKey: 'morningForms' };
const afternoonSlot = { label: '下班', time: '18:00', entriesKey: 'afternoon', formsKey: 'afternoonForms' };

function documentState(forms, name) {
  if (!forms.length) return null;
  if (forms.some(isPendingLeave)) return { label: '审核中' + name, tone: 'pending' };
  if (forms.some(form => form.status === 'COMPLETED')) return { label: '已通过' + name, tone: 'approved' };
  const statuses = new Set(forms.map(form => form.status));
  const [status] = statuses;
  const label = statuses.size === 1 && STATUS_LABELS[status] ? STATUS_LABELS[status] + name : '历史' + name;
  return { label, tone: 'retired' };
}

function historyRow(form, punch, approverField) {
  const line = element('tr');
  const date = punch ? form.date : form.start.slice(0, 10);
  const isSameDay = !punch && form.end.slice(0, 10) === date;
  const kind = element('td', punch ? '补卡申请' : form.type);
  const status = STATUS_LABELS[form.status];
  if (status) kind.append(element('span', status, 'status status-' + form.status));
  line.append(
    element('td', date, 'date'),
    element('td', punch ? form.time : isSameDay ? form.start.slice(11) : form.start, 'interval'),
    element('td', punch ? (form.time === '09:00' ? '上班' : '下班') : isSameDay ? form.end.slice(11) : form.end, 'interval'),
    kind,
    element('td', form.reason || '—'),
    element('td', form.description || '—'),
    approverField('td', form, punch),
  );
  return line;
}

export function createAttendanceCalendar({ selectRow, anomalyTime, createPunchAction, createSlotLeaveAction, createFutureLeaveAction, punchSlotState, approverField }) {
  const rows = document.getElementById('calendar-rows');
  const calendarScroll = document.getElementById('calendar-scroll');
  const weekdayAxis = document.getElementById('calendar-weekday-axis');
  function syncWeekdayAxis() {
    weekdayAxis?.style?.setProperty('--calendar-weekday-offset', `${-(calendarScroll?.scrollLeft || 0)}px`);
  }
  calendarScroll?.addEventListener('scroll', syncWeekdayAxis, { passive: true });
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

  function historyButton(date, slot, forms, time) {
    const punch = Boolean(time);
    const name = punch ? '补卡' : '请假单';
    const state = documentState(forms, name);
    const label = punch ? state.label + ' ' + time : state.label;
    const kind = punch ? 'calendar-punch' : 'calendar-leave';
    const button = element('button', label, `button compact ${kind} calendar-leave-${state.tone}`);
    button.type = 'button';
    button.setAttribute('aria-label', `${date} ${slot} ${label}，${forms.length} 张`);
    button.setAttribute('aria-haspopup', 'dialog');
    button.addEventListener('click', () => {
      title.textContent = `${date} ${slot}的${punch ? '补卡申请' : name}`;
      const labels = punch ? ['补卡时间', '方向', '单据'] : ['开始时间', '结束时间', '假别'];
      labels.forEach((value, index) => { document.getElementById('history-column-' + index).textContent = value; });
      historyRows.replaceChildren(...forms.map(form => historyRow(form, punch, approverField)));
      dialog.showModal();
    });
    return button;
  }

  function entry(row, calendarSlot, scheduledPunch) {
    const selectable = calendarSlot && row.canApply;
    const item = element(selectable ? 'label' : 'div', '', 'calendar-entry');
    const summary = element('span', '', 'calendar-entry-text');
    summary.append(element('span', row.types.join('、'), 'calendar-anomaly-type'));
    if (row.start || !scheduledPunch || row.scheduledPunch !== scheduledPunch) {
      summary.append(element('span', anomalyTime(row), 'muted'));
    }
    if (selectable) {
      const checkbox = selectRow(row, { showShiftLeave: false });
      checkbox.dataset.calendarDate = calendarSlot.date;
      checkbox.dataset.calendarTime = calendarSlot.time;
      checkbox.dataset.calendarFullShift = String(calendarSlot.fullShift);
      item.append(checkbox);
    }
    item.append(summary);
    return item;
  }

  function clockSlot(day, slot, { forms, tabId, shift, fullShiftCovered, punches }) {
    const { label, time } = slot;
    const entries = day[slot.entriesKey];
    const slotForms = day[slot.formsKey];
    const section = element('div', '', 'calendar-slot calendar-slot-' + slot.entriesKey);
    const showLabel = day.inPeriod || entries.length || slotForms.length;
    const heading = element('span', showLabel ? label : '', 'calendar-slot-label');
    const schedule = new Set(entries.map(row => row.scheduledPunch).filter(Boolean));
    const scheduledPunch = schedule.size === 1 ? [...schedule][0] : undefined;
    if (scheduledPunch) {
      const clock = element('span', scheduledPunch, 'calendar-slot-clock');
      clock.setAttribute('aria-label', '应打卡 ' + scheduledPunch);
      heading.append(clock);
    }
    section.append(heading);
    const content = element('div', '', 'calendar-slot-content');
    const punch = punches[time];
    const activeLeave = slotForms.some(form => isPendingLeave(form) || form.status === 'COMPLETED');
    const available = day.inPeriod && entries.length > 0 && !activeLeave && !punch?.blocked;
    const canApply = available && (!shift || (slot === morningSlot && !fullShiftCovered));
    const eligiblePunch = available && entries.find(row => punchActionTimes(row, forms).includes(time));
    const actions = element('div', '', 'calendar-slot-actions');
    if (canApply) actions.append(shift
      ? createSlotLeaveAction(day.date, time, [shift], tabId, { fullShift: true })
      : createSlotLeaveAction(day.date, time, entries, tabId));
    if (eligiblePunch) actions.append(createPunchAction(eligiblePunch, time, tabId, '补卡', { calendarSlot: true }));
    const calendarSlot = canApply ? { date: day.date, time, fullShift: Boolean(shift) } : null;
    const children = entries.map(row => entry(row, !shift || shift === row ? calendarSlot : null, scheduledPunch));
    const punchHistory = punch?.forms ?? [];
    const warning = entries.length && punch?.blocked && !punch.active;
    if (slotForms.length || punchHistory.length || warning) {
      const records = element('div', '', 'calendar-slot-records');
      if (punchHistory.length) {
        const ordered = sortProcessingForms([], punchHistory).map(({ form }) => form);
        records.append(historyButton(day.date, label, ordered, time));
      }
      if (slotForms.length) records.append(historyButton(day.date, label, slotForms));
      if (warning) records.append(element('span', punch.label, 'muted punch-read-warning'));
      children.push(records);
    }
    if (canApply || eligiblePunch) children.push(actions);
    if (day.inPeriod && !children.length) children.push(element('span', '—', 'calendar-slot-empty'));
    content.append(...children);
    section.append(content);
    return section;
  }

  function calendarDay(day, options, weekday) {
    const classes = ['calendar-day'];
    if (!day.inPeriod) classes.push('calendar-outside');
    if (weekday >= 5) classes.push('calendar-weekend');
    const cell = element('td', '', classes.join(' '));
    cell.dataset.date = day.date;
    const date = day.date.slice(-2);
    const dayLabel = element('time', date, 'calendar-date');
    dayLabel.dateTime = day.date;
    dayLabel.setAttribute('aria-label', day.date);
    const heading = element('div', '', 'calendar-day-heading');
    heading.append(dayLabel);
    if (day.date === options.today) dayLabel.setAttribute('aria-current', 'date');
    if (day.inPeriod && day.date > options.today && createFutureLeaveAction && !day.unclassified.length &&
        ![day.morningForms, day.afternoonForms].every(forms => forms.some(form => isPendingLeave(form) || form.status === 'COMPLETED'))) {
      heading.append(createFutureLeaveAction(day.date, options.tabId));
    }
    const shift = day.afternoon.some(row => row.pairedDeparture) ? day.morning.find(row => row.shiftLeave) : undefined;
    const punches = {};
    if (day.inPeriod && punchSlotState && (day.morning.length || day.afternoon.length)) {
      for (const { time } of [morningSlot, afternoonSlot]) punches[time] = punchSlotState(options.tabId, day.date, time);
    }
    const fullShiftCovered = shift && (Object.values(punches).some(state => state.blocked) ||
      hasCalendarSlotLeave({ date: day.date, time: morningSlot.time }, options.forms, shift.shiftLeave));
    const slotOptions = { ...options, shift, fullShiftCovered, punches };
    if (day.unclassified.length) {
      const unclassified = element('details', '', 'calendar-unclassified');
      const summary = element('summary', '待核对');
      summary.setAttribute('aria-label', `查看 ${day.date} 的时段待核对异常`);
      const entries = element('div', '', 'calendar-unclassified-content');
      entries.append(...day.unclassified.map(row => entry(row)));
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
      const options = { forms, tabId, today: attendanceTime().slice(0, 10) };
      rows.replaceChildren(...weeks.map(week => {
        const line = element('tr');
        line.append(...week.map((day, weekday) => calendarDay(day, options, weekday)));
        return line;
      }));
      syncWeekdayAxis();
      if (slotObserver) {
        for (const content of rows.querySelectorAll('.calendar-slot-content')) slotObserver.observe(content);
      }
    },
  };
}
