export function element(tag, text = '', className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

const stepDescriptions = {
  complete: '已完成',
  current: '当前步骤',
  upcoming: '尚未开始',
  stopped: '已停止',
};

export function createProgressCard(title, labels, ariaLabel, { pausedLabel = '已暂停' } = {}) {
  const card = element('li', '', 'leave-progress-entry');
  const steps = element('ol', '', 'approval-steps');
  steps.setAttribute('role', 'list');
  steps.setAttribute('aria-label', ariaLabel);
  const nodes = labels.map(label => element('li', label));
  steps.append(...nodes);
  const note = element('p', '', 'muted leave-progress-note');
  card.append(element('p', title, 'leave-progress-heading'), steps, note);

  function update(current, state, message = '') {
    for (const [index, step] of nodes.entries()) {
      const status = index < current ? 'complete' : index === current ? state : 'upcoming';
      if (step.dataset.state === status) continue;
      step.dataset.state = status;
      const description = status === 'paused' ? pausedLabel : stepDescriptions[status];
      step.setAttribute('aria-label', labels[index] + '，' + description);
      step.setAttribute('aria-current', index === current && state !== 'complete' ? 'step' : 'false');
    }
    if (note.textContent !== message) note.textContent = message;
    note.hidden = !message;
  }

  return { card, update };
}
