// Свои окна программы: вопросы, сообщения, уведомления, выбор папок и файлов.
const layer = document.getElementById('layer');
const toasts = document.getElementById('toasts');
const api = window.api;
const OUT_MS = 130;

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const ICON = {
  dir: '<svg viewBox="0 0 24 24"><path d="M3 6h7l2 2h9v11H3z"/></svg>',
  file: '<svg viewBox="0 0 24 24"><path d="M6 3h9l4 4v14H6zM15 3v4h4"/></svg>',
  up: '<svg viewBox="0 0 24 24"><path d="M12 19V6M6 12l6-6 6 6"/></svg>',
};

// Окно поверх программы. Возвращает узел и функцию закрытия.
function modal(html, cls, onKey) {
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `<div class="modal ${cls}" role="dialog" aria-modal="true">${html}</div>`;
  const before = document.activeElement;
  const key = (e) => {
    if (layer.lastElementChild !== back) return;
    // Фокус не уходит за пределы окна
    if (e.key === 'Tab') {
      const items = [...back.querySelectorAll('button:not(:disabled), input')];
      const edge = e.shiftKey ? items[0] : items[items.length - 1];
      if (document.activeElement === edge || !back.contains(document.activeElement)) {
        e.preventDefault();
        (e.shiftKey ? items[items.length - 1] : items[0]).focus();
      }
      return;
    }
    onKey(e);
  };
  document.addEventListener('keydown', key, true);
  layer.appendChild(back);
  const close = () => {
    document.removeEventListener('keydown', key, true);
    back.classList.add('out');
    setTimeout(() => back.remove(), OUT_MS);
    if (before && before.focus) before.focus();
  };
  return { box: back.firstElementChild, close };
}

function ask({ title, text, ok = 'ОК', cancel = null, danger = false, input = null }) {
  return new Promise((done) => {
    const field = input === null ? '' : `<input type="text" class="input" maxlength="100" value="${esc(input)}">`;
    const html = `<div class="modal-head">${esc(title)}</div>
      <div class="modal-body"><p>${esc(text)}</p>${field}</div>
      <div class="modal-foot">
        ${cancel ? `<button class="btn" data-act="no">${esc(cancel)}</button>` : ''}
        <button class="btn ${danger ? 'danger' : 'primary'}" data-act="yes">${esc(ok)}</button>
      </div>`;
    const finish = (yes) => {
      const value = box.querySelector('input');
      close();
      done(input === null ? yes : yes ? value.value : null);
    };
    const { box, close } = modal(html, 'small', (e) => {
      if (e.key === 'Escape') finish(false);
      if (e.key === 'Enter') {
        e.preventDefault();
        finish(document.activeElement.dataset.act !== 'no');
      }
    });
    box.querySelector('[data-act="yes"]').addEventListener('click', () => finish(true));
    if (cancel) box.querySelector('[data-act="no"]').addEventListener('click', () => finish(false));
    const first = box.querySelector('input') || box.querySelector('[data-act="yes"]');
    first.focus();
    if (first.select) first.select();
  });
}

export const confirmBox = (opts) => ask({ cancel: 'Отмена', ...opts });
export const messageBox = (opts) => ask(opts);
export const promptBox = (opts) => ask({ cancel: 'Отмена', input: '', ...opts });

// Короткое уведомление в углу экрана
export function toast(text, kind = '') {
  const node = document.createElement('div');
  node.className = `toast ${kind}`;
  node.textContent = text;
  toasts.appendChild(node);
  setTimeout(() => {
    node.classList.add('out');
    setTimeout(() => node.remove(), 200);
  }, 3200);
}

// Окно выбора. mode: folder, open или save. Возвращает путь или null.
export function browse({ mode, title, start, exts = [], name = '', ok }) {
  return new Promise((done) => {
    const save = mode === 'save';
    const html = `<div class="modal-head">${esc(title)}</div>
      <div class="browse">
        <div class="places"></div>
        <div class="browse-main">
          <div class="path-row">
            <button class="btn icon" data-act="up" title="На уровень выше">${ICON.up}</button>
            <input type="text" class="input path-input" spellcheck="false">
          </div>
          <div class="entries" tabindex="0"></div>
        </div>
      </div>
      ${save ? `<div class="name-row"><span class="cap">Имя файла</span><input type="text" class="input name-input" spellcheck="false" maxlength="150" value="${esc(name)}"></div>` : ''}
      <div class="modal-foot">
        ${mode === 'open' ? '' : '<button class="btn" data-act="new">Новая папка</button>'}
        <span class="target"></span>
        <button class="btn" data-act="no">Отмена</button>
        <button class="btn primary" data-act="yes">${esc(ok || (save ? 'Сохранить' : mode === 'open' ? 'Открыть' : 'Выбрать папку'))}</button>
      </div>`;
    let cur = null;
    let picked = null;
    const { box, close } = modal(html, 'wide', (e) => {
      if (e.key === 'Escape') finish(null);
      if (e.key === 'Enter') {
        e.preventDefault();
        if (document.activeElement === pathInput) go(pathInput.value);
        else accept();
      }
    });
    const $ = (sel) => box.querySelector(sel);
    const pathInput = $('.path-input');
    const entries = $('.entries');
    const join = (n) => (cur.path.endsWith(cur.sep) ? cur.path + n : cur.path + cur.sep + n);
    const finish = (value) => {
      close();
      done(value);
    };

    function refresh() {
      const dir = picked && picked.dir ? join(picked.name) : cur.path;
      $('.target').innerHTML = mode === 'folder' ? `<bdi>Будет выбрана: ${esc(dir)}</bdi>` : '';
      $('[data-act="yes"]').disabled = Boolean(cur.error) || (mode === 'open' && !(picked && !picked.dir));
      $('[data-act="up"]').disabled = !cur.parent;
      for (const row of entries.querySelectorAll('.entry')) {
        row.classList.toggle('on', Boolean(picked) && row.dataset.name === picked.name);
      }
      for (const p of box.querySelectorAll('.place')) p.classList.toggle('on', p.dataset.path === cur.path);
    }

    async function go(dir) {
      const next = await api.listDir(dir, exts);
      // Недоступную папку показываем как ошибку, но остаемся в окне
      cur = next.error && cur ? { ...cur, error: null, failed: next.path } : next;
      picked = null;
      pathInput.value = cur.path;
      const rows = (cur.dirs || [])
        .map((n) => `<div class="entry" data-dir="1" data-name="${esc(n)}">${ICON.dir}<span>${esc(n)}</span></div>`)
        .concat((cur.files || []).map((n) => `<div class="entry" data-name="${esc(n)}">${ICON.file}<span>${esc(n)}</span></div>`));
      const note = cur.error || (cur.failed ? `Папка недоступна: ${cur.failed}` : rows.length ? '' : 'Папка пуста');
      cur.failed = null;
      entries.innerHTML = (note ? `<div class="empty">${esc(note)}</div>` : '') + rows.join('');
      entries.scrollTop = 0;
      refresh();
    }

    async function accept() {
      if (cur.error) return;
      if (mode === 'folder') return finish(picked ? join(picked.name) : cur.path);
      if (mode === 'open') {
        if (picked && picked.dir) return go(join(picked.name));
        return picked ? finish(join(picked.name)) : null;
      }
      let file = $('.name-input').value.trim();
      if (!file || /[\\/:*?"<>|]/.test(file)) {
        await messageBox({ title: 'Имя файла', text: 'Укажите имя файла без знаков \\ / : * ? " < > |' });
        return null;
      }
      if (!file.toLowerCase().endsWith(`.${exts[0]}`)) file += `.${exts[0]}`;
      const same = cur.files.some((f) => f.toLowerCase() === file.toLowerCase());
      if (same && !(await confirmBox({ title: 'Файл уже есть', text: `Заменить файл ${file}?`, ok: 'Заменить', danger: true }))) {
        return null;
      }
      return finish(join(file));
    }

    entries.addEventListener('click', (e) => {
      const row = e.target.closest('.entry');
      if (!row) return;
      const dir = Boolean(row.dataset.dir);
      // Повторное нажатие на папку открывает ее, удобно на сенсорном экране
      if (dir && picked && picked.name === row.dataset.name) return go(join(picked.name));
      picked = { name: row.dataset.name, dir };
      if (save && !dir) $('.name-input').value = picked.name;
      refresh();
    });
    entries.addEventListener('dblclick', (e) => {
      const row = e.target.closest('.entry');
      if (row && !row.dataset.dir && mode === 'open') accept();
    });
    $('.places').addEventListener('click', (e) => {
      const p = e.target.closest('.place');
      if (p) go(p.dataset.path);
    });
    $('[data-act="up"]').addEventListener('click', () => cur.parent && go(cur.parent));
    $('[data-act="no"]').addEventListener('click', () => finish(null));
    $('[data-act="yes"]').addEventListener('click', accept);
    const add = $('[data-act="new"]');
    if (add) {
      add.addEventListener('click', async () => {
        const text = await promptBox({ title: 'Новая папка', text: 'Название папки', ok: 'Создать' });
        if (!text) return;
        const made = await api.makeDir(cur.path, text);
        if (!made) return messageBox({ title: 'Новая папка', text: 'Не удалось создать папку. Проверьте название и доступ к диску.' });
        await go(cur.path);
        picked = { name: text.trim(), dir: true };
        refresh();
      });
    }

    api.places().then(async (list) => {
      $('.places').innerHTML = list
        .map((p) => `<button class="place" data-path="${esc(p.path)}">${esc(p.name)}</button>`)
        .join('');
      await go(start || list[0].path);
      if (cur.error) await go(list[0].path);
      (save ? $('.name-input') : entries).focus();
    });
  });
}
