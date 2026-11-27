(function () {
  const { post, say, el, pasteInto, prefill } = window.Tools;
  const form = document.getElementById('fetch');
  const input = form.elements.url;
  const status = document.getElementById('status');
  const result = document.getElementById('result');
  const button = form.querySelector('button[type="submit"]');

  pasteInto(document.getElementById('paste'), input);

  function fileRow(href, title, note) {
    return el('li', {}, [el('a', { href: href, download: '' }, [el('span', { text: title }), el('span', { text: note })])]);
  }

  form.addEventListener('submit', async function (event) {
    event.preventDefault();
    result.replaceChildren();
    result.classList.add('hidden');
    button.disabled = true;
    say(status, 'looking…');
    const answer = await post('/api/fetch', {
      url: input.value,
      mode: form.elements.mode.value,
      quality: form.elements.quality.value,
    });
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
