/*
 * The PDF page. Everything on the desk (adding, ordering, turning, picking,
 * signing, saving) happens here in the browser: pdf.js draws the pages and
 * pdf-lib writes the new file. Only the three jobs at the bottom send a file
 * to the computer at home.
 */
(function () {
  const { send, say, el } = window.Tools;
  const PDFJS = '/static/vendor/pdfjs-6.5.438/';
  const SIGNATURE_KEY = 'tools-signature';

  const $ = (id) => document.getElementById(id);
  const status = $('status');
  const desk = $('desk');
  const list = $('pages');
  const count = $('count');
  const made = $('made');
  const filename = $('filename');
  const pickedBar = $('picked-bar');

  /** Each file added: its bytes, and pdf.js's copy for drawing. */
  const sources = [];
  /** The pages on the desk, in order. */
  let pages = [];
  let nextKey = 1;
  let signature = null;   // { url, bytes, ratio } — a transparent PNG, width / height

  let pdfjsReady = null;
  function pdfjs() {
    if (!pdfjsReady) {
      pdfjsReady = import(PDFJS + 'pdf.min.mjs').then(function (lib) {
        lib.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.mjs';
        return lib;
      });
    }
    return pdfjsReady;
  }

  async function openForDrawing(bytes) {
    const lib = await pdfjs();
    // pdf.js hands the bytes to its worker, which empties the buffer: give it a copy.
    return lib.getDocument({
      data: bytes.slice(),
      wasmUrl: PDFJS + 'wasm/',
      standardFontDataUrl: PDFJS + 'standard_fonts/',
      isEvalSupported: false,
      enableXfa: false,
    }).promise;
  }

  // ------------------------------------------------------------ adding files

  const A4 = [595.28, 841.89];

  /** A photo becomes a page the size of A4 across, its own shape down; turned upright from its EXIF. */
  async function photoToPdf(file) {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const longest = 2480;   // A4 at 300 dpi
    const scale = Math.min(1, longest / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close && bitmap.close();
    const blob = await new Promise(function (resolve) { canvas.toBlob(resolve, 'image/jpeg', 0.88); });
    const jpeg = new Uint8Array(await blob.arrayBuffer());
    const doc = await PDFLib.PDFDocument.create();
    const image = await doc.embedJpg(jpeg);
    const landscape = canvas.width > canvas.height;
    const width = landscape ? A4[1] : A4[0];
    const height = width * canvas.height / canvas.width;
    const page = doc.addPage([width, height]);
    page.drawImage(image, { x: 0, y: 0, width: width, height: height });
    return new Uint8Array(await doc.save());
  }

  function isPdf(file) {
    return file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
  }

  async function addFiles(files) {
    const chosen = Array.from(files || []);
    if (!chosen.length) return;
    let added = 0;
    for (let i = 0; i < chosen.length; i += 1) {
      const file = chosen[i];
      say(status, 'opening ' + file.name + '…' + (chosen.length > 1 ? ' (' + (i + 1) + ' of ' + chosen.length + ')' : ''));
      try {
        const bytes = isPdf(file) ? new Uint8Array(await file.arrayBuffer()) : await photoToPdf(file);
        const drawing = await openForDrawing(bytes);
        const source = { id: sources.length, name: file.name, bytes: bytes, drawing: drawing, photo: !isPdf(file) };
        sources.push(source);
        for (let index = 0; index < drawing.numPages; index += 1) {
          pages.push({ key: nextKey++, source: source, index: index, turn: 0, picked: false, sign: null });
        }
        if (sources.length === 1 && isPdf(file)) filename.value = file.name.replace(/\.pdf$/i, '');
        added += 1;
      } catch (error) {
        if (error && error.name === 'PasswordException') {
          say(status, file.name + ' is locked with a password. take it off below first ("take the password off"), then add it again.', true);
          pickJob('unlock');
          return render();
        }
        console.error(error);
        say(status, "couldn't open " + file.name + '. is it a pdf or a photo?', true);
        return render();
      }
    }
    say(status, added ? '' : 'nothing added.');
    render();
  }

  $('add').addEventListener('change', function (event) {
    addFiles(event.target.files).finally(function () { event.target.value = ''; });
  });

  // Dropping files anywhere on the page adds them, on a computer.
  document.addEventListener('dragover', function (event) {
    if (event.dataTransfer && Array.from(event.dataTransfer.types).includes('Files')) event.preventDefault();
  });
  document.addEventListener('drop', function (event) {
    if (!event.dataTransfer || !event.dataTransfer.files.length) return;
    event.preventDefault();
    addFiles(event.dataTransfer.files);
  });

  $('start-over').addEventListener('click', function () {
    sources.forEach(function (source) { source.drawing.destroy(); });
    sources.length = 0;
    pages = [];
    made.replaceChildren();
    made.classList.add('hidden');
    filename.value = 'document';
    say(status, '');
    render();
  });

  // ------------------------------------------------------------ the desk

  const drawn = new WeakMap();   // canvas -> what it shows, so a page is drawn again only when it changed

  async function drawPage(page, canvas, width) {
    const pdfPage = await page.source.drawing.getPage(page.index + 1);
    const rotation = ((pdfPage.rotate + page.turn) % 360 + 360) % 360;
    const plain = pdfPage.getViewport({ scale: 1, rotation: rotation });
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const viewport = pdfPage.getViewport({ scale: (width * ratio) / plain.width, rotation: rotation });
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    await pdfPage.render({ canvasContext: context, canvas: canvas, viewport: viewport }).promise;
    return { rotation: rotation, width: plain.width, height: plain.height };
  }

  const watcher = 'IntersectionObserver' in window ? new IntersectionObserver(function (entries) {
    entries.forEach(function (entry) {
      if (!entry.isIntersecting) return;
      watcher.unobserve(entry.target);
      const page = pages.find(function (p) { return String(p.key) === entry.target.dataset.key; });
      if (page) thumbnail(page, entry.target.querySelector('canvas'));
    });
  }, { rootMargin: '400px 0px' }) : null;

  function thumbnail(page, canvas) {
    const want = page.source.id + ':' + page.index + ':' + page.turn;
    if (drawn.get(canvas) === want) return;
    drawn.set(canvas, want);
    drawPage(page, canvas, 180).catch(function (error) { console.error(error); });
  }

  function move(page, by) {
    const at = pages.indexOf(page);
    const to = at + by;
    if (to < 0 || to >= pages.length) return;
    pages.splice(at, 1);
    pages.splice(to, 0, page);
    render(page.key, by < 0 ? 'left' : 'right');
  }

  function card(page, number) {
    const canvas = el('canvas', { 'aria-hidden': 'true' });
    const label = 'page ' + (page.index + 1) + ' of ' + page.source.name;
    const thumb = el('button', { type: 'button', class: 'thumb', 'aria-pressed': String(page.picked), 'aria-label': label + (page.picked ? ', picked' : ', tap to pick') }, [canvas]);
    if (page.sign) thumb.append(el('span', { class: 'signed', text: 'signed' }));
    thumb.addEventListener('click', function () {
      page.picked = !page.picked;
      render(page.key, 'pick');
    });
    const tools = el('div', { class: 'page-tools' }, [
      el('span', { class: 'num', text: String(number) }),
      tool('↺', 'turn ' + label, function () { page.turn = (page.turn + 90) % 360; render(page.key, 'turn'); }),
      tool('←', 'move ' + label + ' earlier', function () { move(page, -1); }),
      tool('→', 'move ' + label + ' later', function () { move(page, 1); }),
      tool('✕', 'take out ' + label, function () {
        pages = pages.filter(function (p) { return p !== page; });
        render();
      }),
    ]);
    const item = el('li', { class: 'page' + (page.picked ? ' picked' : ''), 'data-key': String(page.key), draggable: 'true' }, [thumb, tools]);
    item.addEventListener('dragstart', function (event) {
      event.dataTransfer.setData('text/x-page', String(page.key));
      event.dataTransfer.effectAllowed = 'move';
      item.classList.add('dragging');
    });
    item.addEventListener('dragend', function () { item.classList.remove('dragging'); });
    item.addEventListener('dragover', function (event) {
      if (Array.from(event.dataTransfer.types).includes('text/x-page')) event.preventDefault();
    });
    item.addEventListener('drop', function (event) {
      const key = event.dataTransfer.getData('text/x-page');
      if (!key) return;
      event.preventDefault();
      event.stopPropagation();
      const moving = pages.find(function (p) { return String(p.key) === key; });
      if (!moving || moving === page) return;
      pages.splice(pages.indexOf(moving), 1);
      pages.splice(pages.indexOf(page) + (event.offsetX > item.offsetWidth / 2 ? 1 : 0), 0, moving);
      render(moving.key);
    });
    return item;
  }

  function tool(text, label, action) {
    const button = el('button', { type: 'button', class: 'quiet', 'aria-label': label, title: label, text: text });
    button.addEventListener('click', action);
    return button;
  }

  /** Redraws the list; keeps the canvases already drawn, and the focus where it was. */
  function render(focusKey, focusOn) {
    const old = new Map(Array.from(list.children).map(function (item) { return [item.dataset.key, item.querySelector('canvas')]; }));
    list.replaceChildren();
    pages.forEach(function (page, i) {
      const item = card(page, i + 1);
      const before = old.get(String(page.key));
      if (before) {
        item.querySelector('canvas').replaceWith(before);
      }
      list.append(item);
      const canvas = item.querySelector('canvas');
      if (watcher && drawn.get(canvas) !== page.source.id + ':' + page.index + ':' + page.turn) watcher.observe(item);
      else if (!watcher) thumbnail(page, canvas);
    });
    const has = pages.length > 0;
    desk.classList.toggle('hidden', !has);
    $('start-over').classList.toggle('hidden', !sources.length);
    $('job-from-desk').classList.toggle('hidden', !has);
    const files = new Set(pages.map(function (p) { return p.source; })).size;
    count.textContent = pages.length + (pages.length === 1 ? ' page' : ' pages') + (files > 1 ? ' from ' + files + ' files' : '') +
      '. tap a page to pick it; ↺ turns it, ← → move it' + (window.matchMedia('(pointer: fine)').matches ? ' (or drag it)' : '') + ', ✕ takes it out.';
    const picked = pages.filter(function (p) { return p.picked; }).length;
    pickedBar.classList.toggle('hidden', !picked);
    $('picked-count').textContent = picked + ' picked.';
    $('save').textContent = picked ? 'save the ' + (picked === 1 ? 'picked page' : picked + ' picked pages') + ' as a pdf' : 'save as one pdf';
    $('photos').textContent = picked ? '[save picked as photos]' : '[save as photos]';
    if (focusKey) {
      const item = list.querySelector('[data-key="' + focusKey + '"]');
      if (item) {
        const target = focusOn === 'left' ? item.querySelector('[aria-label^="move"][aria-label$="earlier"]')
          : focusOn === 'right' ? item.querySelector('[aria-label$="later"]')
          : focusOn === 'turn' ? item.querySelector('[aria-label^="turn"]')
          : item.querySelector('.thumb');
        if (target) target.focus({ preventScroll: focusOn === undefined });
      }
    }
  }

  $('unpick').addEventListener('click', function () {
    pages.forEach(function (p) { p.picked = false; });
    render();
  });
  $('remove-picked').addEventListener('click', function () {
    pages = pages.filter(function (p) { return !p.picked; });
    render();
  });

  const chosenPages = () => {
    const picked = pages.filter(function (p) { return p.picked; });
    return picked.length ? picked : pages;
  };

  // ------------------------------------------------------------ writing the pdf

  const turnOf = (angle) => ((Math.round(angle / 90) * 90) % 360 + 360) % 360;

  /**
   * Where the signature lands on the page itself. It was placed on the page
   * as drawn at `sign.rotation`; PDF pages are measured from their bottom
   * left, unturned, so the box is carried back through that turn.
   */
  function signatureBox(box, sign) {
    const x0 = box.x;
    const y0 = box.y;
    const W = box.width;
    const H = box.height;
    const r = sign.rotation;
    const DW = r % 180 === 0 ? W : H;
    const DH = r % 180 === 0 ? H : W;
    const u = sign.fx * DW;
    const v = (sign.fy + sign.fh) * DH;   // the signature's bottom-left corner, as seen
    let x;
    let y;
    if (r === 0) { x = x0 + u; y = y0 + H - v; }
    else if (r === 90) { x = x0 + v; y = y0 + u; }
    else if (r === 180) { x = x0 + W - u; y = y0 + v; }
    else { x = x0 + W - v; y = y0 + H - u; }
    return { x: x, y: y, width: sign.fw * DW, height: sign.fh * DH, rotate: PDFLib.degrees(r) };
  }

  async function writePdf(chosen) {
    const out = await PDFLib.PDFDocument.create();
    const copies = new Map();
    for (const source of new Set(chosen.map(function (p) { return p.source; }))) {
      let doc;
      try {
        doc = await PDFLib.PDFDocument.load(source.bytes, { updateMetadata: false });
      } catch (error) {
        if (/encrypt/i.test(String(error && error.message))) {
          throw Object.assign(new Error(source.name + ' has "no copying" or "no editing" set on it. take that off below ("take the password off"; it won\'t ask for one), then add it again.'), { shown: true });
        }
        throw error;
      }
      const indexes = chosen.filter(function (p) { return p.source === source; }).map(function (p) { return p.index; });
      const copied = await out.copyPages(doc, indexes);
      chosen.filter(function (p) { return p.source === source; }).forEach(function (p, i) { copies.set(p, copied[i]); });
    }
    let image = null;
    for (const page of chosen) {
      const copy = copies.get(page);
      copy.setRotation(PDFLib.degrees(turnOf(copy.getRotation().angle + page.turn)));
      out.addPage(copy);
      if (page.sign && signature) {
        image = image || await out.embedPng(signature.bytes);
        copy.drawImage(image, signatureBox(copy.getCropBox(), page.sign));
      }
    }
    out.setProducer('tools.satyam.lol');
    out.setCreator('tools.satyam.lol');
    return new Blob([await out.save()], { type: 'application/pdf' });
  }

  const cleanName = (name) => (String(name || '').replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'document').slice(0, 80);
  const sizeOf = (bytes) => bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB';

  /** Puts finished files in a box: a download link each, and the share sheet where the phone has one. */
  function offer(box, files, note) {
    box.querySelectorAll('a[href^="blob:"]').forEach(function (a) { URL.revokeObjectURL(a.href); });
    box.replaceChildren();
    const rows = el('ul', { class: 'rows' });
    files.forEach(function (file) {
      const url = URL.createObjectURL(file);
      const link = el('a', { href: url, download: file.name }, [el('b', { text: file.name }), el('span', { text: sizeOf(file.size) })]);
      rows.append(el('li', {}, [link]));
    });
    if (note) box.append(el('p', { class: 'small', text: note }));
    box.append(rows);
    if (navigator.canShare && navigator.canShare({ files: files })) {
      const share = el('button', { type: 'button', text: files.length > 1 ? 'share them…' : 'share…' });
      share.addEventListener('click', function () {
        navigator.share({ files: files }).catch(function () { /* closed the sheet */ });
      });
      box.append(el('div', { class: 'actions-row' }, [share]));
    }
    box.classList.remove('hidden');
    if (files.length === 1) rows.querySelector('a').click();
    box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  $('save').addEventListener('click', async function () {
    const button = this;
    button.disabled = true;
    say(status, 'putting it together…');
    try {
      const blob = await writePdf(chosenPages());
      say(status, '');
      offer(made, [new File([blob], cleanName(filename.value) + '.pdf', { type: 'application/pdf' })]);
    } catch (error) {
      console.error(error);
      say(status, error && error.shown ? error.message : "couldn't save it. one of the files may be damaged.", true);
    }
    button.disabled = false;
  });

  $('photos').addEventListener('click', async function () {
    const button = this;
    button.disabled = true;
    const chosen = chosenPages();
    const files = [];
    let finished = null;
    try {
      // Drawn from the finished pdf, so turns and signatures come out as they will on paper.
      say(status, 'putting it together…');
      finished = await openForDrawing(new Uint8Array(await (await writePdf(chosen)).arrayBuffer()));
      const source = { id: -1, drawing: finished };
      for (let i = 0; i < finished.numPages; i += 1) {
        say(status, 'drawing page ' + (i + 1) + ' of ' + finished.numPages + '…');
        const canvas = document.createElement('canvas');
        await drawPage({ source: source, index: i, turn: 0 }, canvas, 1240 / Math.min(window.devicePixelRatio || 1, 2));
        const blob = await new Promise(function (resolve) { canvas.toBlob(resolve, 'image/jpeg', 0.9); });
        files.push(new File([blob], cleanName(filename.value) + (finished.numPages > 1 ? ' ' + (i + 1) : '') + '.jpg', { type: 'image/jpeg' }));
      }
      say(status, '');
      offer(made, files, files.length > 1 ? 'one photo a page.' : '');
    } catch (error) {
      console.error(error);
      say(status, error && error.shown ? error.message : "couldn't draw the pages.", true);
    }
    if (finished) finished.destroy();
    button.disabled = false;
  });

  // ------------------------------------------------------------ signing

  const signer = $('signer');
  const pad = $('pad');
  const padContext = pad.getContext('2d');
  let strokes = [];

  function loadKeptSignature() {
    try {
      const kept = localStorage.getItem(SIGNATURE_KEY);
      if (kept) setSignature(kept);
    } catch (error) { /* private mode */ }
  }

  function setSignature(dataUrl) {
    const binary = atob(dataUrl.split(',')[1]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    const image = new Image();
    image.src = dataUrl;
    signature = { url: dataUrl, bytes: bytes, ratio: 3 };
    image.decode().then(function () { signature.ratio = image.naturalWidth / image.naturalHeight; }).catch(function () {});
  }

  function clearPad() {
    strokes = [];
    padContext.clearRect(0, 0, pad.width, pad.height);
    padContext.strokeStyle = 'rgba(0,0,0,0.12)';
    padContext.lineWidth = 2;
    padContext.beginPath();
    padContext.moveTo(40, pad.height * 0.75);
    padContext.lineTo(pad.width - 40, pad.height * 0.75);
    padContext.stroke();
  }

  function padPoint(event) {
    const box = pad.getBoundingClientRect();
    return { x: (event.clientX - box.left) * pad.width / box.width, y: (event.clientY - box.top) * pad.height / box.height };
  }

  let drawing = false;
  pad.addEventListener('pointerdown', function (event) {
    event.preventDefault();
    pad.setPointerCapture(event.pointerId);
    drawing = true;
    strokes.push([padPoint(event)]);
  });
  pad.addEventListener('pointermove', function (event) {
    if (!drawing) return;
    const stroke = strokes[strokes.length - 1];
    const events = event.getCoalescedEvents ? event.getCoalescedEvents() : [event];
    events.forEach(function (e) { stroke.push(padPoint(e)); });
    padContext.strokeStyle = '#111';
    padContext.lineWidth = 6;
    padContext.lineCap = 'round';
    padContext.lineJoin = 'round';
    padContext.beginPath();
    const from = stroke[Math.max(0, stroke.length - events.length - 1)];
    padContext.moveTo(from.x, from.y);
    stroke.slice(-events.length).forEach(function (p) { padContext.lineTo(p.x, p.y); });
    padContext.stroke();
  });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (name) {
    pad.addEventListener(name, function () { drawing = false; });
  });

  /** The strokes alone, cropped close, on a transparent background, in dark blue ink. */
  function padImage() {
    const points = strokes.flat();
    if (points.length < 4) return null;
    const pad8 = 10;
    const minX = Math.max(0, Math.min.apply(null, points.map(function (p) { return p.x; })) - pad8);
    const minY = Math.max(0, Math.min.apply(null, points.map(function (p) { return p.y; })) - pad8);
    const maxX = Math.min(pad.width, Math.max.apply(null, points.map(function (p) { return p.x; })) + pad8);
    const maxY = Math.min(pad.height, Math.max.apply(null, points.map(function (p) { return p.y; })) + pad8);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(maxX - minX));
    canvas.height = Math.max(1, Math.round(maxY - minY));
    const context = canvas.getContext('2d');
    context.strokeStyle = '#0b1f5c';
    context.lineWidth = 6;
    context.lineCap = 'round';
    context.lineJoin = 'round';
    strokes.forEach(function (stroke) {
      context.beginPath();
      context.moveTo(stroke[0].x - minX, stroke[0].y - minY);
      stroke.forEach(function (p) { context.lineTo(p.x - minX, p.y - minY); });
      if (stroke.length === 1) context.lineTo(stroke[0].x - minX + 0.5, stroke[0].y - minY);
      context.stroke();
    });
    return canvas.toDataURL('image/png');
  }

  function openSigner() {
    return new Promise(function (resolve) {
      clearPad();
      let settled = false;
      function finish(value) {
        if (settled) return;
        settled = true;
        signer.close();
        resolve(value);
      }
      $('pad-clear').onclick = clearPad;
      $('pad-cancel').onclick = function () { finish(false); };
      signer.oncancel = function () { finish(false); };
      $('pad-done').onclick = function () {
        const url = padImage();
        if (!url) return;
        setSignature(url);
        try {
          if ($('keep-signature').checked) localStorage.setItem(SIGNATURE_KEY, url);
          else localStorage.removeItem(SIGNATURE_KEY);
        } catch (error) { /* private mode */ }
        finish(true);
      };
      signer.showModal();
    });
  }

  // Placing it: the page drawn large, the signature dragged over it.
  const placer = $('placer');
  const stage = $('placer-stage');
  const stageCanvas = $('placer-canvas');
  const sigImage = $('placer-sig');
  const sizeInput = $('placer-size');
  let placing = null;   // { page, at: { fx, fy }, rotation }

  function layoutSignature() {
    const fw = Number(sizeInput.value) / 100;
    const box = stage.getBoundingClientRect();
    const fh = fw * box.width / signature.ratio / box.height;
    placing.at.fx = Math.min(Math.max(0, placing.at.fx), 1 - fw);
    placing.at.fy = Math.min(Math.max(0, placing.at.fy), Math.max(0, 1 - fh));
    sigImage.style.left = (placing.at.fx * 100) + '%';
    sigImage.style.top = (placing.at.fy * 100) + '%';
    sigImage.style.width = (fw * 100) + '%';
    placing.fw = fw;
    placing.fh = fh;
  }

  async function showPlacing(page) {
    placing = { page: page, at: { fx: 0.55, fy: 0.78 } };
    const number = pages.indexOf(page) + 1;
    $('placer-page').textContent = 'page ' + number + ' of ' + pages.length + '.';
    $('placer-prev').disabled = number <= 1;
    $('placer-next').disabled = number >= pages.length;
    $('placer-remove').classList.toggle('hidden', !page.sign);
    sigImage.src = signature.url;
    // As wide as the sheet allows, but short enough that the whole page shows without scrolling.
    const pdfPage = await page.source.drawing.getPage(page.index + 1);
    const seen = pdfPage.getViewport({ scale: 1, rotation: ((pdfPage.rotate + page.turn) % 360 + 360) % 360 });
    const room = stage.parentElement.clientWidth || 600;
    const width = Math.floor(Math.min(room, window.innerHeight * 0.58 * seen.width / seen.height));
    stage.style.width = width + 'px';
    const drawnPage = await drawPage(page, stageCanvas, width);
    placing.rotation = drawnPage.rotation;
    // Where it was put before, if the page hasn't been turned since.
    if (page.sign && page.sign.rotation === drawnPage.rotation) {
      placing.at = { fx: page.sign.fx, fy: page.sign.fy };
      sizeInput.value = String(Math.round(page.sign.fw * 100));
    }
    requestAnimationFrame(layoutSignature);
  }

  let dragFrom = null;
  sigImage.addEventListener('pointerdown', function (event) {
    event.preventDefault();
    sigImage.setPointerCapture(event.pointerId);
    dragFrom = { x: event.clientX, y: event.clientY, fx: placing.at.fx, fy: placing.at.fy };
  });
  sigImage.addEventListener('pointermove', function (event) {
    if (!dragFrom) return;
    const box = stage.getBoundingClientRect();
    placing.at.fx = dragFrom.fx + (event.clientX - dragFrom.x) / box.width;
    placing.at.fy = dragFrom.fy + (event.clientY - dragFrom.y) / box.height;
    layoutSignature();
  });
  ['pointerup', 'pointercancel'].forEach(function (name) {
    sigImage.addEventListener(name, function () { dragFrom = null; });
  });
  // A tap on the page moves the signature there.
  stageCanvas.addEventListener('click', function (event) {
    const box = stage.getBoundingClientRect();
    placing.at.fx = (event.clientX - box.left) / box.width - placing.fw / 2;
    placing.at.fy = (event.clientY - box.top) / box.height - placing.fh / 2;
    layoutSignature();
  });
  sizeInput.addEventListener('input', layoutSignature);
  window.addEventListener('resize', function () { if (placing && placer.open) layoutSignature(); });

  function place() {
    placing.page.sign = { fx: placing.at.fx, fy: placing.at.fy, fw: placing.fw, fh: placing.fh, rotation: placing.rotation };
  }

  function stepPlacing(by) {
    const at = pages.indexOf(placing.page) + by;
    if (at < 0 || at >= pages.length) return;
    showPlacing(pages[at]);
  }

  $('placer-done').addEventListener('click', function () {
    place();
    placer.close();
    render(placing.page.key);
    say(status, 'signed page ' + (pages.indexOf(placing.page) + 1) + '. save the pdf to keep it.');
  });
  $('placer-prev').addEventListener('click', function () { stepPlacing(-1); });
  $('placer-next').addEventListener('click', function () { stepPlacing(1); });
  $('placer-remove').addEventListener('click', function () {
    placing.page.sign = null;
    placer.close();
    render(placing.page.key);
  });
  $('placer-cancel').addEventListener('click', function () { placer.close(); });
  $('placer-redraw').addEventListener('click', async function () {
    placer.close();
    if (await openSigner()) {
      placer.showModal();
      showPlacing(placing.page);
    }
  });

  $('sign').addEventListener('click', async function () {
    if (!pages.length) return;
    if (!signature && !(await openSigner())) return;
    const picked = pages.filter(function (p) { return p.picked; });
    const target = picked[0] || pages.find(function (p) { return p.sign; }) || pages[pages.length - 1];
    placer.showModal();
    showPlacing(target);
  });

  // ------------------------------------------------------------ on the computer at home

  const jobForm = $('job');
  const jobStatus = $('job-status');
  const jobMade = $('job-made');

  function pickJob(op) {
    const radio = jobForm.querySelector('input[name="op"][value="' + op + '"]');
    if (radio) {
      radio.checked = true;
      updateJob();
      jobForm.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function updateJob() {
    const op = jobForm.elements.op.value;
    $('level-options').classList.toggle('hidden', op !== 'shrink');
    $('password-field').classList.toggle('hidden', op !== 'unlock');
  }
  jobForm.addEventListener('change', updateJob);
  updateJob();

  const WORDS = {
    shrink: { doing: 'making it smaller', done: 'smaller' },
    ocr: { doing: 'reading the words on every page', done: 'searchable' },
    unlock: { doing: 'taking the password off', done: 'unlocked' },
  };

  let running = false;
  async function runJob(file) {
    if (running) return;
    const op = jobForm.elements.op.value;
    if (file.size > 95 * 1024 * 1024) return say(jobStatus, 'that pdf is too big (95 MB at most).', true);
    running = true;
    jobMade.classList.add('hidden');
    const query = new URLSearchParams({ op: op, name: file.name });
    if (op === 'shrink') query.set('level', jobForm.elements.level.value);
    const headers = { 'content-type': 'application/pdf', accept: 'application/json' };
    if (op === 'unlock' && jobForm.elements.password.value) headers['x-pdf-password'] = encodeURIComponent(jobForm.elements.password.value);
    say(jobStatus, 'sending it home (' + sizeOf(file.size) + ')…');
    try {
      const response = await send('/api/pdf/jobs?' + query, { method: 'POST', headers: headers, body: file });
      let job = await response.json();
      if (!response.ok) throw new Error(job.message || 'something went wrong.');
      while (job.status === 'queued' || job.status === 'working') {
        say(jobStatus, (job.status === 'queued' ? 'waiting its turn' : WORDS[op].doing) + '… ' + (job.waited ? job.waited + ' s' : '') +
          (op === 'ocr' && job.status === 'working' ? ' (about 5 seconds a page)' : ''));
        await new Promise(function (resolve) { setTimeout(resolve, 2000); });
        const poll = await send('/api/pdf/jobs/' + job.id, { headers: { accept: 'application/json' } });
        job = await poll.json();
        if (!poll.ok) throw new Error(job.message || 'something went wrong.');
      }
      if (job.status !== 'done') throw new Error(job.message || "couldn't do that one.");
      say(jobStatus, 'fetching it…');
      const result = await send('/api/pdf/jobs/' + job.id + '/file');
      if (!result.ok) throw new Error('it was done, but didn\'t come back. try again.');
      const blob = await result.blob();
      say(jobStatus, '');
      const note = op === 'shrink'
        ? (job.note || sizeOf(job.before) + ' → ' + sizeOf(job.bytes) + '.')
        : (job.note || 'done in ' + job.waited + ' s.');
      offer(jobMade, [new File([blob], job.name, { type: 'application/pdf' })], note);
    } catch (error) {
      if (error && error.locked) say(jobStatus, 'that one needs the family password.', true);
      else say(jobStatus, (error && error.message) || "couldn't reach the tools. check the connection.", true);
    }
    running = false;
  }

  $('job-file').addEventListener('change', function (event) {
    const file = event.target.files[0];
    event.target.value = '';
    if (file) runJob(file);
  });
  $('job-from-desk').addEventListener('click', async function () {
    try {
      say(jobStatus, 'putting the pages together…');
      const blob = await writePdf(chosenPages());
      runJob(new File([blob], cleanName(filename.value) + '.pdf', { type: 'application/pdf' }));
    } catch (error) {
      say(jobStatus, (error && error.message) || "couldn't put them together.", true);
    }
  });

  loadKeptSignature();
  if ('launchQueue' in window) {
    // Opened as the PDF handler of an installed app: take the file it was given.
    window.launchQueue.setConsumer(async function (params) {
      if (!params.files || !params.files.length) return;
      addFiles(await Promise.all(params.files.map(function (handle) { return handle.getFile(); })));
    });
  }
}());
