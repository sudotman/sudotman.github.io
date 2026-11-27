(function () {
  const { post, send, say, pasteInto, prefill } = window.Tools;
  const MAX_SECONDS = 10;

  const linkForm = document.getElementById('from-link');
  const linkInput = linkForm.elements.url;
  const fileInput = document.getElementById('from-file');
  const status = document.getElementById('status');
  const editor = document.getElementById('editor');
  const stage = document.getElementById('stage');
  const video = document.getElementById('preview');
  const startInput = document.getElementById('start');
  const endInput = document.getElementById('end');
  const startOut = document.getElementById('start-out');
  const endOut = document.getElementById('end-out');
  const lengthOut = document.getElementById('length-out');
  const focusRow = document.getElementById('focus-row');
  const focusInput = document.getElementById('focus');
  const keyOn = document.getElementById('key-on');
  const keyRow = document.getElementById('key-row');
  const keySwatch = document.getElementById('key-swatch');
  const keyAmount = document.getElementById('key-amount');
  const makeButton = document.getElementById('make');
  const made = document.getElementById('made');
  const madeImage = document.getElementById('made-image');
  const madeVideo = document.getElementById('made-video');
  const keyOptions = document.getElementById('key-options');
  const madeNote = document.getElementById('made-note');
  const saveLink = document.getElementById('save');
  const shareButton = document.getElementById('share');

  let source = null;      // { id, duration, width, height }
  let keyColour = '';     // 'rrggbb'
  let madeFile = null;
  let madeUrl = '';

  pasteInto(document.getElementById('paste'), linkInput);

  const fit = function () { return editor.querySelector('input[name="fit"]:checked').value; };
  const format = function () { return editor.querySelector('input[name="format"]:checked').value; };
  const seconds = function (value) { return (Math.round(value * 10) / 10).toFixed(1) + 's'; };

  // ---------------------------------------------------------- getting a clip

  function busy(isBusy) {
    linkForm.querySelector('button[type="submit"]').disabled = isBusy;
    fileInput.disabled = isBusy;
  }

  function useSource(answer) {
    source = answer;
    keyColour = '';
    keyOn.checked = false;
    keyRow.classList.add('hidden');
    stage.classList.remove('picking');
    made.classList.add('hidden');
    const length = source.duration;
    [startInput, endInput].forEach(function (input) {
      input.max = String(length);
      input.step = '0.1';
    });
    startInput.value = '0';
    endInput.value = String(Math.min(length, MAX_SECONDS));
    video.src = answer.preview;
    editor.classList.remove('hidden');
    updateTrim();
    updateFrame();
    say(status, length > MAX_SECONDS
      ? 'got it. stickers can be ten seconds at most, so pick the part you want.'
      : 'got it. trim it, frame it, then make it.');
    editor.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  linkForm.addEventListener('submit', async function (event) {
    event.preventDefault();
    busy(true);
    say(status, 'fetching the clip…');
    const answer = await post('/api/sticker/from-link', { url: linkInput.value });
    busy(false);
    if (answer.status !== 'source') return say(status, answer.message || 'something went wrong.', true);
    useSource(answer);
  });

  fileInput.addEventListener('change', async function () {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    busy(true);
    say(status, 'uploading…');
    try {
      const response = await send('/api/sticker/upload', {
        method: 'POST',
        headers: { 'content-type': file.type || 'video/mp4' },
        body: file,
      });
      const answer = await response.json();
      if (answer.status !== 'source') say(status, answer.message || 'something went wrong.', true);
      else useSource(answer);
    } catch (error) {
      say(status, error.locked ? 'that one needs the family password.' : "couldn't upload that. try a smaller file.", true);
    }
    busy(false);
    fileInput.value = '';
  });

  // ---------------------------------------------------------- trim

  function updateTrim(changed) {
    let start = Number(startInput.value);
    let end = Number(endInput.value);
    if (end - start < 0.3) {
      if (changed === endInput) start = Math.max(0, end - 0.3);
      else end = Math.min(source.duration, start + 0.3);
    }
    if (end - start > MAX_SECONDS) {
      if (changed === startInput) end = start + MAX_SECONDS;
      else start = end - MAX_SECONDS;
    }
    startInput.value = String(start);
    endInput.value = String(end);
    startOut.textContent = seconds(start);
    endOut.textContent = seconds(end);
    lengthOut.textContent = seconds(end - start) + ' long';
    if (changed === startInput || video.currentTime < start || video.currentTime > end) video.currentTime = start;
  }

  startInput.addEventListener('input', function () { updateTrim(startInput); });
  endInput.addEventListener('input', function () { updateTrim(endInput); });

  // The preview loops the chosen part only.
  video.addEventListener('timeupdate', function () {
    if (!source) return;
    if (video.currentTime >= Number(endInput.value) - 0.02) video.currentTime = Number(startInput.value);
  });

  // ---------------------------------------------------------- frame

  function updateFrame() {
    const filling = fit() === 'fill';
    stage.classList.toggle('fill', filling);
    const wide = source && source.width >= source.height;
    focusRow.classList.toggle('hidden', !filling || !source || source.width === source.height);
    document.getElementById('focus-label').textContent = wide ? 'left / right' : 'up / down';
    const focus = Number(focusInput.value) * 100;
    video.style.objectPosition = wide ? focus + '% 50%' : '50% ' + focus + '%';
  }

  editor.querySelectorAll('input[name="fit"]').forEach(function (radio) {
    radio.addEventListener('change', updateFrame);
  });
  focusInput.addEventListener('input', updateFrame);

  // ---------------------------------------------------------- what to make

  // An MP4 can't be see-through, so the colour key is only offered for the others.
  function updateFormat() {
    const clip = format() === 'clip';
    keyOptions.classList.toggle('hidden', clip);
    if (clip && keyOn.checked) {
      keyOn.checked = false;
      keyRow.classList.add('hidden');
      stage.classList.remove('picking');
    }
  }

  editor.querySelectorAll('input[name="format"]').forEach(function (radio) {
    radio.addEventListener('change', updateFormat);
  });
  updateFormat();

  // ---------------------------------------------------------- see-through colour

  keyOn.addEventListener('change', function () {
    keyRow.classList.toggle('hidden', !keyOn.checked);
    stage.classList.toggle('picking', keyOn.checked);
    if (keyOn.checked && !keyColour) say(status, 'tap the colour in the picture that should disappear.');
  });

  /** Where a tap on the stage lands in the video's own pixels. */
  function pixelAt(event) {
    const box = stage.getBoundingClientRect();
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh) return null;
    const filling = fit() === 'fill';
    const scale = filling ? Math.max(box.width / vw, box.height / vh) : Math.min(box.width / vw, box.height / vh);
    const dw = vw * scale;
    const dh = vh * scale;
    const focus = Number(focusInput.value);
    const wide = vw >= vh;
    const ox = filling ? (box.width - dw) * (wide ? focus : 0.5) : (box.width - dw) / 2;
    const oy = filling ? (box.height - dh) * (wide ? 0.5 : focus) : (box.height - dh) / 2;
    const x = Math.floor((event.clientX - box.left - ox) / scale);
    const y = Math.floor((event.clientY - box.top - oy) / scale);
    if (x < 0 || y < 0 || x >= vw || y >= vh) return null;
    return { x: x, y: y };
  }

  stage.addEventListener('click', function (event) {
    if (!keyOn.checked) return;
    const point = pixelAt(event);
    if (!point) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(video, 0, 0);
    // Average a 5×5 patch so compression noise doesn't pick a stray shade.
    const x0 = Math.max(0, point.x - 2);
    const y0 = Math.max(0, point.y - 2);
    const data = context.getImageData(x0, y0, 5, 5).data;
    let r = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < data.length; i += 4) { r += data[i]; g += data[i + 1]; b += data[i + 2]; n += 1; }
    const hex = [r, g, b].map(function (channel) {
      return Math.round(channel / n).toString(16).padStart(2, '0');
    }).join('');
    keyColour = hex;
    keySwatch.style.background = '#' + hex;
    say(status, 'that colour will be see-through. make it to see how it looks.');
  });

  // ---------------------------------------------------------- make

  makeButton.addEventListener('click', async function () {
    if (!source) return;
    makeButton.disabled = true;
    say(status, 'making it… this takes a few seconds.');
    const wide = source.width >= source.height;
    const focus = Number(focusInput.value);
    const body = {
      id: source.id,
      format: format(),
      start: Number(startInput.value),
      end: Number(endInput.value),
      fit: fit(),
      focusX: wide ? focus : 0.5,
      focusY: wide ? 0.5 : focus,
      key: keyOn.checked ? keyColour : '',
      similarity: Number(keyAmount.value),
    };
    let response;
    try {
      response = await send('/api/sticker/make', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch (error) {
      makeButton.disabled = false;
      return say(status, error.locked ? 'that one needs the family password.' : "couldn't reach the tools. check the connection.", true);
    }
    makeButton.disabled = false;
    if (!response.ok) {
      let message = 'something went wrong.';
      try { message = (await response.json()).message || message; } catch (error) { /* keep */ }
      return say(status, message, true);
    }
    const blob = await response.blob();
    const madeAs = response.headers.get('x-sticker-format') || 'webp';
    const name = response.headers.get('x-sticker-name') || 'sticker.webp';
    if (madeUrl) URL.revokeObjectURL(madeUrl);
    madeUrl = URL.createObjectURL(blob);
    madeFile = new File([blob], name, { type: blob.type });
    const moving = madeAs === 'clip';
    madeVideo.classList.toggle('hidden', !moving);
    madeImage.classList.toggle('hidden', moving);
    if (moving) {
      madeImage.removeAttribute('src');
      madeVideo.src = madeUrl;
    } else {
      madeVideo.removeAttribute('src');
      madeImage.src = madeUrl;
    }
    saveLink.href = madeUrl;
    saveLink.download = name;
    const kb = Math.round(Number(response.headers.get('x-sticker-bytes')) / 1024);
    madeNote.textContent = response.headers.get('x-sticker-seconds') + 's, ' + kb + ' KB'
      + (madeAs === 'webp' ? ', at ' + response.headers.get('x-sticker-fps') + ' frames a second (whatsapp allows 500 KB).' : '.');
    made.querySelectorAll('details[data-for]').forEach(function (help) {
      help.classList.toggle('hidden', help.dataset.for.split(' ').indexOf(madeAs) === -1);
    });
    // The share sheet is how an iPhone saves to Photos; a sticker file belongs on a computer.
    const canShare = madeAs !== 'webp' && navigator.canShare && navigator.canShare({ files: [madeFile] });
    shareButton.classList.toggle('hidden', !canShare);
    made.classList.remove('hidden');
    say(status, 'done.');
    made.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  shareButton.addEventListener('click', async function () {
    if (!madeFile) return;
    try {
      await navigator.share({ files: [madeFile] });
    } catch (error) { /* closed the sheet */ }
  });

  if (prefill(linkInput)) linkForm.requestSubmit();
}());
