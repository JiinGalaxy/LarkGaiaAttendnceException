import { s } from './dom.mjs';
import { toHours } from '../core/time.mjs';

function gradientDefs() {
  return s('defs', {},
    s('linearGradient', { id: 'bar-gradient', x1: 0, y1: 0, x2: 0, y2: 1 },
      s('stop', { offset: '0%', 'stop-color': 'var(--accent-2)' }),
      s('stop', { offset: '100%', 'stop-color': 'var(--accent)' })));
}

function niceMax(value) {
  if (value <= 1) return 1;
  const steps = [2, 4, 5, 8, 10, 12, 15, 20, 25, 30, 40, 50, 60, 80, 100];
  return steps.find(step => step >= value) ?? Math.ceil(value / 50) * 50;
}

/**
 * Vertical bar chart.
 * @param {{ label: string, value: number, title?: string, variant?: string }[]} items  values in hours
 */
export function barChart(items, { height = 180, showValues = true, onSelect } = {}) {
  const width = Math.max(320, items.length * 26);
  const pad = { top: 16, right: 6, bottom: 24, left: 30 };
  const max = niceMax(Math.max(0, ...items.map(item => item.value)));
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const band = innerW / Math.max(1, items.length);
  const barW = Math.min(38, band * 0.62);
  const svg = s('svg', { class: 'chart', viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': '加班柱状图' }, gradientDefs());
  for (const ratio of [0, 0.5, 1]) {
    const y = pad.top + innerH * (1 - ratio);
    svg.append(s('line', { class: 'grid', x1: pad.left, x2: width - pad.right, y1: y, y2: y }),
      s('text', { x: pad.left - 6, y: y + 4, 'text-anchor': 'end' }, String(Math.round(max * ratio * 10) / 10)));
  }
  items.forEach((item, index) => {
    const barH = max ? (item.value / max) * innerH : 0;
    const x = pad.left + band * index + (band - barW) / 2;
    const y = pad.top + innerH - barH;
    const rect = s('rect', { class: item.variant === 'rest' ? 'bar-rest' : 'bar', x, y, width: barW, height: Math.max(item.value > 0 ? 2 : 0, barH), rx: 4 },
      s('title', {}, item.title ?? `${item.label}：${item.value} 小时`));
    if (onSelect) {
      rect.style.cursor = 'pointer';
      rect.addEventListener('click', () => onSelect(item, index));
    }
    svg.append(rect);
    if (showValues && item.value > 0 && items.length <= 12) {
      svg.append(s('text', { class: 'value', x: x + barW / 2, y: y - 4, 'text-anchor': 'middle' }, String(item.value)));
    }
    const everyN = items.length > 16 ? Math.ceil(items.length / 10) : 1;
    if (index % everyN === 0) svg.append(s('text', { x: x + barW / 2, y: height - 6, 'text-anchor': 'middle' }, item.label));
  });
  return svg;
}

/** Daily overtime chart for a computed period. */
export function dailyChart(days, onSelect) {
  return barChart(days.filter(day => day.status !== 'future').map(day => ({
    label: day.date.slice(8),
    value: toHours(day.overtime),
    variant: day.restDay ? 'rest' : '',
    title: `${day.date} ${day.calendar.label}：加班 ${toHours(day.overtime)} 小时`,
    date: day.date,
  })), { height: 170, showValues: false, onSelect });
}
