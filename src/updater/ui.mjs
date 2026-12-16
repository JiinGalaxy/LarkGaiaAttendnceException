// Updater UI: version chip and the "更新" settings panel. Remote text is only ever
// inserted with textContent / text nodes, never innerHTML.

import { getDefaultService, INTERVAL_CHOICES, STATE_KEY, toErrorInfo } from './service.mjs';

/**
 * Small DOM builder that only sets text via textContent.
 * @param {string} tag
 * @param {{ className?: string, text?: string, attrs?: Record<string, string> }} [props]
 * @param {Array<Node | string | null | false>} [children]
 */
function el(tag, { className, text, attrs } = {}, children = []) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  for (const [key, value] of Object.entries(attrs ?? {})) node.setAttribute(key, value);
  for (const child of children) {
    if (child == null || child === false) continue;
    node.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

function formatTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('zh-CN', { hour12: false });
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * Replace a node's children with plain text, turning line breaks into <br>.
 * @param {HTMLElement} node
 * @param {string} text
 */
export function setMultilineText(node, text) {
  node.replaceChildren();
  String(text ?? '').split(/\r?\n/).forEach((line, index) => {
    if (index > 0) node.append(document.createElement('br'));
    node.append(document.createTextNode(line));
  });
}

/**
 * Chinese status text for an install/restore progress event.
 * @param {{ phase: string, done?: number, total?: number }} event
 * @returns {string}
 */
export function describeProgress(event) {
  const count = event.total ? `（${event.done}/${event.total}）` : '';
  switch (event.phase) {
    case 'check': return '正在检查最新版本…';
    case 'download':
      return event.total
        ? `正在下载安装包 ${formatBytes(event.done)} / ${formatBytes(event.total)}`
        : `正在下载安装包 ${formatBytes(event.done ?? 0)}`;
    case 'verify': return '正在校验安装包…';
    case 'backup': return `正在备份现有文件${count}`;
    case 'write': return `正在写入新文件${count}`;
    case 'restore': return `正在恢复备份${count}`;
    case 'reload': return '正在重新加载扩展…';
    default: return '处理中…';
  }
}

function onStateChange(chrome, listener) {
  const onChanged = chrome?.storage?.onChanged;
  if (!onChanged) return () => {};
  const handler = (changes, area) => {
    if (area === 'local' && changes[STATE_KEY]) listener();
  };
  onChanged.addListener(handler);
  return () => onChanged.removeListener(handler);
}

/**
 * Turn a button into the version chip: shows `v<version>`, marks `data-update="available"`.
 * @param {HTMLButtonElement} button
 * @param {{ onOpen?: () => void, service?: object, chrome?: object }} [options]
 * @returns {() => void} cleanup
 */
export function mountVersionChip(button, { onOpen, service = getDefaultService(), chrome = globalThis.chrome } = {}) {
  const render = async () => {
    const state = await service.getState().catch(() => null);
    const version = chrome?.runtime?.getManifest?.().version ?? state?.installed ?? '';
    button.hidden = false;
    button.textContent = `v${version}`;
    if (state?.available && state.latest) {
      button.dataset.update = 'available';
      button.title = `有新版本 v${state.latest.version}，点击查看更新`;
    } else {
      delete button.dataset.update;
      button.title = `当前版本 v${version}，点击查看更新设置`;
    }
  };
  const handleClick = () => onOpen?.();
  button.addEventListener('click', handleClick);
  const unsubscribe = onStateChange(chrome, render);
  render();
  return () => {
    button.removeEventListener('click', handleClick);
    unsubscribe();
  };
}

function buildSkeleton() {
  const ui = {};
  ui.badge = el('span', { className: 'badge', text: '…' });
  ui.installed = el('dd');
  ui.latest = el('dd');
  ui.published = el('dd');
  ui.checked = el('dd');
  ui.notes = el('div', { className: 'notes upd-notes' });
  ui.notesTitle = el('div', { className: 'field-label', text: '更新说明' });
  ui.checkBtn = el('button', { className: 'btn', text: '检查更新', attrs: { type: 'button' } });
  ui.installBtn = el('button', { className: 'btn btn-primary', text: '立即更新', attrs: { type: 'button' } });
  ui.fileBtn = el('button', { className: 'btn btn-ghost', text: '从本地 ZIP 安装', attrs: { type: 'button' } });
  ui.fileInput = el('input', { attrs: { type: 'file', accept: '.zip,application/zip', hidden: '' } });
  ui.progress = el('progress', { className: 'progress', attrs: { max: '100', hidden: '' } });
  ui.status = el('p', { className: 'status-line', attrs: { role: 'status', 'aria-live': 'polite' } });

  ui.dirName = el('span', { className: 'upd-dir-name', text: '—' });
  ui.dirBadge = el('span', { className: 'badge', text: '未绑定' });
  ui.dirStatus = el('p', { className: 'status-line small' });
  ui.dirBtn = el('button', { className: 'btn', text: '选择扩展目录', attrs: { type: 'button' } });
  ui.authBtn = el('button', { className: 'btn btn-ghost', text: '重新授权', attrs: { type: 'button', hidden: '' } });

  ui.radioGithub = el('input', { attrs: { type: 'radio', name: 'upd-source-type', value: 'github' } });
  ui.radioManifest = el('input', { attrs: { type: 'radio', name: 'upd-source-type', value: 'manifest' } });
  ui.repoInput = el('input', { className: 'input', attrs: { type: 'text', placeholder: 'owner/repo', spellcheck: 'false', autocomplete: 'off' } });
  ui.urlInput = el('input', { className: 'input', attrs: { type: 'url', placeholder: 'https://example.com/version.json', spellcheck: 'false', autocomplete: 'off' } });
  ui.saveSourceBtn = el('button', { className: 'btn', text: '保存更新源', attrs: { type: 'submit' } });
  ui.sourceForm = el('form', { className: 'stack upd-source' }, [
    el('div', { className: 'field-label', text: '更新源' }),
    el('label', { className: 'row' }, [ui.radioGithub, ' GitHub 仓库']),
    el('label', { className: 'field' }, [el('span', { className: 'field-label small', text: '仓库（owner/repo）' }), ui.repoInput]),
    el('label', { className: 'row' }, [ui.radioManifest, ' 自定义清单 URL']),
    el('label', { className: 'field' }, [el('span', { className: 'field-label small', text: '清单地址（https）' }), ui.urlInput]),
    el('div', { className: 'row' }, [ui.saveSourceBtn]),
  ]);

  ui.autoCheck = el('input', { attrs: { type: 'checkbox' } });
  ui.interval = el('select', { className: 'select' },
    INTERVAL_CHOICES.map((hours) => el('option', { text: `${hours} 小时`, attrs: { value: String(hours) } })));
  ui.backups = el('ul', { className: 'stack upd-backups' });

  ui.root = el('section', { className: 'card upd-panel', attrs: { 'aria-labelledby': 'upd-title' } }, [
    el('header', { className: 'card-header' }, [
      el('h2', { className: 'card-title', text: '更新', attrs: { id: 'upd-title' } }), ui.badge,
    ]),
    el('div', { className: 'card-body stack' }, [
      el('p', { className: 'muted small', text: '首次使用需绑定扩展所在文件夹（edge://extensions → 详细信息 → 加载位置），之后点击即可一键更新，无需 Python 或其他助手。' }),
      el('dl', { className: 'kv' }, [
        el('dt', { text: '当前版本' }), ui.installed,
        el('dt', { text: '最新版本' }), ui.latest,
        el('dt', { text: '发布时间' }), ui.published,
        el('dt', { text: '上次检查' }), ui.checked,
      ]),
      el('div', { className: 'stack upd-notes-wrap' }, [ui.notesTitle, ui.notes]),
      el('div', { className: 'row-wrap upd-actions' }, [ui.checkBtn, ui.installBtn, ui.fileBtn, ui.fileInput]),
      ui.progress,
      ui.status,
      el('div', { className: 'stack upd-directory' }, [
        el('div', { className: 'field-label', text: '扩展目录' }),
        el('div', { className: 'row-wrap' }, [ui.dirName, ui.dirBadge, ui.dirBtn, ui.authBtn]),
        ui.dirStatus,
      ]),
      ui.sourceForm,
      el('div', { className: 'row-wrap upd-schedule' }, [
        el('label', { className: 'switch' }, [ui.autoCheck, el('span', { text: '自动检查更新' })]),
        el('label', { className: 'field' }, [el('span', { className: 'field-label small', text: '检查间隔' }), ui.interval]),
      ]),
      el('div', { className: 'stack' }, [el('div', { className: 'field-label', text: '备份（可回滚）' }), ui.backups]),
    ]),
  ]);
  return ui;
}

function setBadge(node, text, tone) {
  node.textContent = text;
  node.className = tone ? `badge badge-${tone}` : 'badge';
}

function renderState(ui, state) {
  ui.installed.textContent = `v${state.installed}`;
  ui.latest.textContent = state.latest ? `v${state.latest.version}` : '—';
  ui.published.textContent = formatTime(state.latest?.publishedAt);
  ui.checked.textContent = formatTime(state.checkedAt);
  const notes = state.latest?.notes?.trim();
  setMultilineText(ui.notes, notes || '（无更新说明）');
  ui.notes.parentElement.hidden = !state.latest;
  ui.installBtn.disabled = !state.available;
  if (state.error?.code === 'NOT_CONFIGURED') setBadge(ui.badge, '未配置', 'warning');
  else if (state.error) setBadge(ui.badge, '检查失败', 'danger');
  else if (state.available) setBadge(ui.badge, '有新版本', 'warning');
  else if (state.checkedAt) setBadge(ui.badge, '已是最新', 'success');
  else setBadge(ui.badge, '未检查', null);
}

function renderDirectory(ui, status) {
  ui.dirName.textContent = status.bound ? `📁 ${status.name ?? '(未命名文件夹)'}` : '未绑定文件夹';
  ui.authBtn.hidden = !(status.bound && status.permission !== 'granted');
  ui.dirBtn.textContent = status.bound ? '重新选择扩展目录' : '选择扩展目录';
  if (!status.bound) {
    setBadge(ui.dirBadge, '未绑定', 'danger');
    ui.dirStatus.textContent = '未绑定：请选择扩展的加载位置文件夹。';
  } else if (status.permission === 'granted') {
    setBadge(ui.dirBadge, '已授权', 'success');
    ui.dirStatus.textContent = '已授权：可以直接一键更新。';
  } else {
    setBadge(ui.dirBadge, '需要重新授权', 'warning');
    ui.dirStatus.textContent = '需要重新授权：浏览器重启后需再次允许访问，点击“重新授权”或“立即更新”时会弹出确认。';
  }
}

function renderSettings(ui, settings) {
  const isManifest = settings.source.type === 'manifest';
  ui.radioGithub.checked = !isManifest;
  ui.radioManifest.checked = isManifest;
  ui.repoInput.value = isManifest ? '' : settings.source.repository;
  ui.urlInput.value = isManifest ? settings.source.url : '';
  ui.repoInput.disabled = isManifest;
  ui.urlInput.disabled = !isManifest;
  ui.autoCheck.checked = settings.autoCheck;
  ui.interval.value = String(settings.intervalHours);
  ui.interval.disabled = !settings.autoCheck;
}

function renderBackups(ui, backups, onRollback) {
  if (!backups.length) {
    ui.backups.replaceChildren(el('li', { className: 'muted small', text: '暂无备份。每次更新前会自动备份被覆盖的文件（保留最近 2 份）。' }));
    return;
  }
  ui.backups.replaceChildren(...backups.map((backup) => {
    const button = el('button', { className: 'btn btn-danger', text: '回滚', attrs: { type: 'button' } });
    button.addEventListener('click', () => onRollback(backup));
    const label = `v${backup.version ?? '?'} · ${formatTime(backup.createdAt)} · ${backup.fileCount} 个文件 · ${formatBytes(backup.bytes)}`;
    return el('li', { className: 'row upd-backup' }, [el('span', { className: 'small', text: label }), button]);
  }));
}

/**
 * Build the full "更新" settings section inside `container`.
 * @param {HTMLElement} container
 * @param {{ service?: object, chrome?: object, confirm?: (text: string) => boolean }} [options]
 * @returns {{ refresh: () => Promise<void>, destroy: () => void, element: HTMLElement }}
 */
export function renderUpdaterPanel(container, {
  service = getDefaultService(), chrome = globalThis.chrome, confirm = (text) => globalThis.confirm(text),
} = {}) {
  const ui = buildSkeleton();
  container.replaceChildren(ui.root);
  let busy = false;
  const actionButtons = [ui.checkBtn, ui.installBtn, ui.fileBtn, ui.dirBtn, ui.authBtn, ui.saveSourceBtn];

  const setStatus = (text, tone) => {
    ui.status.textContent = text;
    if (tone) ui.status.dataset.tone = tone;
    else delete ui.status.dataset.tone;
  };
  const setProgress = (event) => {
    setStatus(describeProgress(event));
    if (event.total) {
      ui.progress.hidden = false;
      ui.progress.value = Math.min(100, Math.round((event.done / event.total) * 100));
    } else if (event.phase !== 'download') {
      ui.progress.hidden = false;
      ui.progress.removeAttribute('value');
    }
  };

  async function refresh() {
    const [state, settings, directory, backups] = await Promise.all([
      service.getState(),
      service.getSettings(),
      service.getDirectoryStatus().catch(() => ({ bound: false, name: null, permission: 'none' })),
      service.getBackups().catch(() => []),
    ]);
    renderState(ui, state);
    renderSettings(ui, settings);
    renderDirectory(ui, directory);
    renderBackups(ui, backups, onRollback);
    if (busy) actionButtons.forEach((button) => { button.disabled = true; });
  }

  async function run(task, { keepBusy = false } = {}) {
    if (busy) return;
    busy = true;
    actionButtons.forEach((button) => { button.disabled = true; });
    try {
      await task();
    } catch (error) {
      const info = toErrorInfo(error);
      setStatus(info.message, 'error');
      ui.progress.hidden = true;
      keepBusy = false;
    } finally {
      if (!keepBusy) {
        busy = false;
        actionButtons.forEach((button) => { button.disabled = false; });
        await refresh().catch(() => {});
      }
    }
  }

  const finishInstall = (result) => {
    ui.progress.value = 100;
    setStatus(`已写入 v${result.to ?? result.version}，正在重新加载扩展…`, 'success');
  };

  async function onRollback(backup) {
    if (!confirm(`确定回滚到 v${backup.version ?? '?'}（${formatTime(backup.createdAt)} 的备份）吗？扩展将重新加载。`)) return;
    await run(async () => {
      const result = await service.rollback(backup.id, { onProgress: setProgress });
      finishInstall(result);
    }, { keepBusy: true });
  }

  ui.checkBtn.addEventListener('click', () => run(async () => {
    setStatus('正在检查最新版本…');
    const state = await service.checkNow();
    if (state.error) setStatus(state.error.message, 'error');
    else setStatus(state.available ? `发现新版本 v${state.latest.version}。` : '当前已是最新版本。', state.available ? null : 'success');
  }));

  ui.installBtn.addEventListener('click', () => run(async () => {
    const result = await service.installLatest({ onProgress: setProgress });
    finishInstall(result);
  }, { keepBusy: true }));

  ui.fileBtn.addEventListener('click', () => ui.fileInput.click());
  ui.fileInput.addEventListener('change', () => {
    const [file] = ui.fileInput.files ?? [];
    ui.fileInput.value = '';
    if (!file) return;
    run(async () => {
      setStatus(`正在读取 ${file.name}…`);
      const result = await service.installFromFile(file, { onProgress: setProgress });
      finishInstall(result);
    }, { keepBusy: true });
  });

  ui.dirBtn.addEventListener('click', () => run(async () => {
    await service.bindDirectory();
    setStatus('扩展目录已绑定并通过校验。', 'success');
  }));
  ui.authBtn.addEventListener('click', () => run(async () => {
    await service.authorizeDirectory();
    setStatus('已重新授权。', 'success');
  }));

  const syncSourceInputs = () => {
    ui.repoInput.disabled = !ui.radioGithub.checked;
    ui.urlInput.disabled = !ui.radioManifest.checked;
  };
  ui.radioGithub.addEventListener('change', syncSourceInputs);
  ui.radioManifest.addEventListener('change', syncSourceInputs);
  ui.sourceForm.addEventListener('submit', (event) => {
    event.preventDefault();
    run(async () => {
      const source = ui.radioManifest.checked
        ? { type: 'manifest', url: ui.urlInput.value }
        : { type: 'github', repository: ui.repoInput.value };
      await service.saveSettings({ source });
      setStatus('更新源已保存。', 'success');
    });
  });

  const saveSchedule = () => run(async () => {
    await service.saveSettings({ autoCheck: ui.autoCheck.checked, intervalHours: Number(ui.interval.value) });
    setStatus('自动检查设置已保存。', 'success');
  });
  ui.autoCheck.addEventListener('change', saveSchedule);
  ui.interval.addEventListener('change', saveSchedule);

  const unsubscribe = onStateChange(chrome, () => { if (!busy) refresh().catch(() => {}); });

  refresh()
    .then(() => service.consumeReceipt())
    .then((receipt) => {
      if (!receipt) return;
      const text = receipt.rollback ? `已回滚到 v${receipt.to}。` : `已更新到 v${receipt.to}。`;
      setStatus(text, 'success');
    })
    .catch((error) => setStatus(toErrorInfo(error).message, 'error'));

  return { refresh, destroy: unsubscribe, element: ui.root };
}
