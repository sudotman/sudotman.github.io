(function () {
  const { post, say, el } = window.Tools;
  const form = document.getElementById('check');
  const input = form.elements.text;
  const status = document.getElementById('status');
  const result = document.getElementById('result');
  const button = form.querySelector('button[type="submit"]');
  const paste = document.getElementById('paste');
  const clear = document.getElementById('clear');

  const VERDICTS = {
    scam: { word: 'looks like a scam.', line: "don't tap the link, don't call the number, don't pay, and don't reply. delete it." },
    careful: { word: 'be careful.', line: "some of this looks wrong. don't act on it from the message: check with the bank or company in their own app, or call the number printed on your card." },
    clear: { word: 'nothing obvious.', line: "nothing here matched a known scam. that isn't a promise: if it asks for money, an OTP or a PIN, it's a scam anyway." },
  };

  if (navigator.clipboard && navigator.clipboard.readText) {
    paste.addEventListener('click', async function () {
      try {
        input.value = (await navigator.clipboard.readText()).trim();
        update();
        input.focus();
      } catch (error) { input.focus(); }
    });
  } else {
    paste.classList.add('hidden');
  }

  function update() { clear.classList.toggle('hidden', !input.value); }
  input.addEventListener('input', update);
  clear.addEventListener('click', function () {
    input.value = '';
    update();
    result.replaceChildren();
    result.classList.add('hidden');
    say(status, '');
    input.focus();
  });

  /** One finding: a mark for how much it counts, then what it means. */
  function finding(sign) {
    const mark = sign.weight >= 3 ? '✕' : sign.weight >= 1 ? '!' : sign.weight < 0 ? '✓' : '·';
    const kind = sign.weight >= 3 ? 'bad' : sign.weight >= 1 ? 'warn' : sign.weight < 0 ? 'good' : 'note';
    return el('li', { class: 'sign ' + kind }, [el('span', { class: 'mark', 'aria-hidden': 'true', text: mark }), el('span', { text: sign.text })]);
  }

  function shortUrl(href) {
    return href.replace(/^https?:\/\//, '').replace(/\/$/, '');
  }

  function linkReport(link) {
    const box = el('div', { class: 'link-report' });
    box.append(el('p', { class: 'link-host', text: link.host }));
    if (link.chain.length > 1) {
      const trail = el('ol', { class: 'trail', 'aria-label': 'where it goes' });
      link.chain.forEach(function (href) { trail.append(el('li', { text: shortUrl(href) })); });
      box.append(el('p', { class: 'small', text: 'it goes:' }), trail);
    } else {
      box.append(el('p', { class: 'small trail-one', text: shortUrl(link.final) }));
    }
    const facts = [];
    if (link.title) facts.push('the page is called "' + link.title.slice(0, 90) + '"');
    if (link.age) facts.push('the website was registered on ' + link.age.registered);
    if (link.note) facts.push('it couldn\'t be opened: ' + link.note);
    if (facts.length) box.append(el('p', { class: 'small', text: facts.join('. ') + '.' }));
    if (link.signs.length) {
      const list = el('ul', { class: 'signs' });
      link.signs.forEach(function (sign) { list.append(finding(sign)); });
      box.append(list);
    }
    return box;
  }

  function show(answer) {
    const verdict = VERDICTS[answer.verdict] || VERDICTS.clear;
    const head = el('div', { class: 'verdict ' + answer.verdict }, [
      el('p', { class: 'verdict-word', text: verdict.word }),
      el('p', { text: verdict.line }),
    ]);
    result.replaceChildren(head);

    if (answer.signs.length) {
      const list = el('ul', { class: 'signs' });
      answer.signs.forEach(function (sign) { list.append(finding(sign)); });
      result.append(el('h2', { text: 'the message' }), list);
    }

    if (answer.links.length) {
      result.append(el('h2', { text: answer.links.length === 1 ? 'the link' : 'the links' }));
      answer.links.forEach(function (link) { result.append(linkReport(link)); });
      if (answer.moreLinks) result.append(el('p', { class: 'small', text: 'and ' + answer.moreLinks + ' more, not checked. paste them on their own.' }));
    }

    if (answer.phones.length || answer.upis.length) {
      const things = answer.phones.concat(answer.upis);
      result.append(
        el('h2', { text: 'numbers in it' }),
        el('p', { text: things.join(', ') }),
        el('p', { class: 'small', text: "a number in a message proves nothing about who it belongs to. to reach a bank or company, use the number in its own app or on your card, never one from a message." }),
      );
    }

    const advice = el('ul', { class: 'advice' });
    answer.advice.forEach(function (line) { advice.append(el('li', { text: line })); });
    result.append(el('h2', { text: 'always' }), advice);
    const links = el('p', { class: 'small' }, [
      el('a', { href: 'https://cybercrime.gov.in/', target: '_blank', rel: 'noopener noreferrer', text: '[cybercrime.gov.in]' }),
      document.createTextNode(' '),
      el('a', { href: 'https://sancharsaathi.gov.in/sfc/', target: '_blank', rel: 'noopener noreferrer', text: '[report on chakshu]' }),
      document.createTextNode(' '),
      el('a', { href: 'tel:1930', text: '[call 1930]' }),
    ]);
    result.append(links);
    result.classList.remove('hidden');
    head.setAttribute('tabindex', '-1');
    head.focus({ preventScroll: true });
    head.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  form.addEventListener('submit', async function (event) {
    event.preventDefault();
    result.replaceChildren();
    result.classList.add('hidden');
    button.disabled = true;
    say(status, 'reading it, and opening the links from a safe distance…');
    const answer = await post('/api/scam', { text: input.value });
    button.disabled = false;
    if (answer.status !== 'checked') {
      say(status, answer.message || 'something went wrong.', true);
      return;
    }
    say(status, '');
    show(answer);
  });

  // ?text= (or ?url=) fills the box, so a share sheet or a Shortcut can send a message here.
  const params = new URLSearchParams(location.search);
  const given = params.get('text') || params.get('url') || '';
  if (given) {
    input.value = [params.get('title'), given].filter(Boolean).join('\n');
    update();
    form.requestSubmit();
  }
}());
