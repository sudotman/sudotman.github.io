(function () {
  const { post, say, el, pasteInto, prefill } = window.Tools;
  const form = document.getElementById('lookup');
  const input = form.elements.url;
  const status = document.getElementById('status');
  const result = document.getElementById('result');
  const button = form.querySelector('button[type="submit"]');

  pasteInto(document.getElementById('paste'), input);

  function copyButton(url) {
    const copy = el('button', { type: 'button', class: 'quiet', text: '[copy]' });
    copy.addEventListener('click', async function () {
      try {
        await navigator.clipboard.writeText(url);
        copy.textContent = '[copied]';
        setTimeout(function () { copy.textContent = '[copy]'; }, 1600);
      } catch (error) { copy.textContent = '[copy failed]'; }
    });
    return copy;
  }

  form.addEventListener('submit', async function (event) {
    event.preventDefault();
    result.replaceChildren();
    result.classList.add('hidden');
    button.disabled = true;
    say(status, 'matching…');
    const answer = await post('/api/song', { url: input.value });
    button.disabled = false;
    if (answer.status !== 'song') {
      say(status, answer.message || 'something went wrong.', true);
      return;
    }
    if (!answer.links.length) {
      say(status, "found it, but couldn't match it anywhere else.", true);
      return;
    }
    say(status, '');
    const heading = el('h2', { class: 'song-title', text: answer.title || 'this ' + answer.kind });
    const by = el('p', { class: 'lede', text: answer.artist ? 'by ' + answer.artist : '' });
    const list = el('ul', { class: 'rows' });
    answer.links.forEach(function (link) {
      const name = el('a', { href: link.url, target: '_blank', rel: 'noopener noreferrer', text: link.label });
      const label = el('span', {}, [name]);
      if (!link.exact) label.append(el('span', { class: 'small', text: ' (a search; pick it from the list)' }));
      list.append(el('li', {}, [el('div', { class: 'copyable' }, [label, copyButton(link.url)])]));
    });
    result.append(heading, by, list);
    result.classList.remove('hidden');
  });

  if (prefill(input)) form.requestSubmit();
}());
