/* Shared by every page: the [dark]/[light] switch, and asking the server. */
(function () {
  const root = document.documentElement;
  const toggle = document.querySelector('[data-theme-toggle]');
  function label() {
    if (toggle) toggle.textContent = root.dataset.theme === 'dark' ? '[light]' : '[dark]';
  }
  label();
  if (toggle) {
    toggle.addEventListener('click', function (event) {
      event.preventDefault();
      if (root.dataset.theme === 'dark') delete root.dataset.theme;
      else root.dataset.theme = 'dark';
      try { localStorage.setItem('tools-theme', root.dataset.theme || 'light'); } catch (error) { /* fine */ }
      label();
    });
  }

  /**
   * Asks for the family password in a small dialog. Resolves true once the
   * server accepts it (it then sets a cookie that lasts six months), false if
   * the visitor closes the dialog.
   */
  function askPassword() {
    return new Promise(function (resolve) {
      const dialog = el('dialog', { class: 'unlock', 'aria-labelledby': 'unlock-title' });
      const form = el('form', { method: 'dialog' });
      const input = el('input', {
        type: 'password', name: 'password', autocomplete: 'current-password',
        required: '', 'aria-label': 'family password', placeholder: 'family password',
      });
      const message = el('p', { class: 'status', role: 'status' });
      const unlock = el('button', { type: 'submit', text: 'unlock' });
      const cancel = el('button', { type: 'button', class: 'quiet', text: '[not now]' });
      form.append(
        el('h2', { id: 'unlock-title', text: 'family password' }),
        el('p', { class: 'small', text: 'downloads, stickers and pdf jobs run on the computer at home, so they need the password. this phone will remember it.' }),
        el('div', { class: 'field' }, [input]),
        message,
        el('div', { class: 'actions' }, [unlock, cancel]),
      );
      dialog.append(form);
      document.body.append(dialog);

      let done = false;
      function finish(result) {
        if (done) return;
        done = true;
        dialog.close();
        dialog.remove();
        resolve(result);
      }
      cancel.addEventListener('click', function () { finish(false); });
      dialog.addEventListener('cancel', function () { finish(false); });
      form.addEventListener('submit', async function (event) {
        event.preventDefault();
        unlock.disabled = true;
        say(message, 'checking…');
        try {
          const response = await fetch('/api/unlock', {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ password: input.value }),
          });
          const answer = await response.json();
          if (response.ok) return finish(true);
          say(message, answer.message || "that's not it.", true);
        } catch (error) {
          say(message, "couldn't reach the tools. check the connection.", true);
        }
        unlock.disabled = false;
        input.select();
      });
      dialog.showModal();
      input.focus();
    });
  }

  /** fetch(), asking for the password once if the server says the tool is locked. */
  async function send(path, init) {
    let response = await fetch(path, init);
    if (response.status === 401) {
      const unlocked = await askPassword();
      if (!unlocked) {
        const error = new Error('locked');
        error.locked = true;
        throw error;
      }
      response = await fetch(path, init);
    }
    return response;
  }

  /** POSTs JSON; resolves to the parsed answer, which always has a status. */
  async function post(path, body) {
    let response;
    try {
      response = await send(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
      });
    } catch (error) {
      if (error.locked) return { status: 'error', message: 'that one needs the family password.' };
      return { status: 'error', message: "couldn't reach the tools. check the connection." };
    }
    try {
      return await response.json();
    } catch (error) {
      return { status: 'error', message: 'something went wrong.' };
    }
  }

  function say(element, text, isError) {
    element.textContent = text || '';
    element.classList.toggle('error', Boolean(isError));
  }

  function el(tag, attributes, children) {
    const node = document.createElement(tag);
    Object.entries(attributes || {}).forEach(function ([key, value]) {
      if (key === 'text') node.textContent = value;
      else node.setAttribute(key, value);
    });
    (children || []).forEach(function (child) { node.append(child); });
    return node;
  }

  /** Fills an input from the clipboard when the visitor taps "paste". */
  function pasteInto(button, input) {
    if (!button || !navigator.clipboard || !navigator.clipboard.readText) {
      if (button) button.classList.add('hidden');
      return;
    }
    button.addEventListener('click', async function () {
      try {
        input.value = (await navigator.clipboard.readText()).trim();
        input.focus();
      } catch (error) { input.focus(); }
    });
  }

  /** ?url= in the address fills the box, so a Shortcut can open a page with a link. */
  function prefill(input) {
    const given = new URLSearchParams(location.search).get('url');
    if (given) input.value = given;
    return Boolean(given);
  }

  window.Tools = { post, send, say, el, pasteInto, prefill };
}());
