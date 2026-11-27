(function () {
  const { post, say, el, pasteInto, prefill } = window.Tools;
  const form = document.getElementById('fetch');
  const input = form.elements.url;
  const status = document.getElementById('status');
  const result = document.getElementById('result');
  const button = form.querySelector('button[type="submit"]');

  pasteInto(document.getElementById('paste'), input);

  // ---------------------------------------------------------- settings

  const STORE = 'tools-dl-settings';
  const more = document.getElementById('more');
  const fields = Array.from(more.querySelectorAll('select, input'));
  const defaults = {};
  fields.forEach(function (field) { defaults[field.name] = field.type === 'checkbox' ? field.defaultChecked : field.defaultValue || defaultOption(field); });

  function defaultOption(field) {
    if (field.tagName !== 'SELECT') return '';
    const chosen = Array.from(field.options).find(function (option) { return option.defaultSelected; });
    return chosen ? chosen.value : field.options[0].value;
  }

  function read() {
    const values = {};
    fields.forEach(function (field) { values[field.name] = field.type === 'checkbox' ? field.checked : field.value.trim(); });
    return values;
  }

  function write(values) {
    fields.forEach(function (field) {
      if (!(field.name in values)) return;
      if (field.type === 'checkbox') field.checked = values[field.name] === true;
      else field.value = String(values[field.name]);
      if (field.tagName === 'SELECT' && field.selectedIndex === -1) field.value = defaults[field.name];
    });
  }

  function changed() {
    const values = read();
    return Object.keys(values).some(function (name) { return values[name] !== defaults[name]; });
  }

  // Opened by default only when something in it isn't the default, so a change is never hidden.
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) || '{}');
    write(saved);
    if (changed()) more.open = true;
  } catch (error) { /* nothing saved, or storage is off */ }

  more.addEventListener('change', function () {
    try { localStorage.setItem(STORE, JSON.stringify(read())); } catch (error) { /* storage is off */ }
  });

  document.getElementById('reset').addEventListener('click', function (event) {
    event.preventDefault();
    write(defaults);
    try { localStorage.removeItem(STORE); } catch (error) { /* storage is off */ }
  });

  function fileRow(href, title, note) {
    return el('li', {}, [el('a', { href: href, download: '' }, [el('span', { text: title }), el('span', { text: note })])]);
  }

  form.addEventListener('submit', async function (event) {
    event.preventDefault();
    result.replaceChildren();
    result.classList.add('hidden');
    button.disabled = true;
    say(status, 'looking…');
    const answer = await post('/api/fetch', Object.assign(read(), {
      url: input.value,
      mode: form.elements.mode.value,
      quality: form.elements.quality.value,
    }));
    button.disabled = false;
    if (answer.status === 'error' || !answer.status) {
      say(status, answer.message || 'something went wrong.', true);
      return;
    }
    const list = el('ul', { class: 'rows' });
    if (answer.status === 'file') {
      list.append(fileRow(answer.href, 'save ' + answer.filename, 'tap to save'));
    } else if (answer.status === 'picker') {
      answer.items.forEach(function (item, index) {
        list.append(fileRow(item.href, 'save ' + item.type + ' ' + (index + 1), 'tap to save'));
      });
      if (answer.audio) list.append(fileRow(answer.audio, 'save the sound', answer.audioFilename || 'audio'));
    }
    say(status, 'ready. links last a minute or so; fetch again if one stops working.');
    result.append(list);
    result.classList.remove('hidden');
  });

  if (prefill(input)) form.requestSubmit();
}());
