// Cliente do login remoto do Mercado Livre: mostra a tela do navegador da VPS e repassa toques/teclas.
(() => {
  const canvas = document.getElementById('screen');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const status = document.getElementById('status');
  const loading = document.getElementById('loading');
  const kbd = document.getElementById('kbd');
  // Celular = só toque, sem mouse/trackpad (notebook com tela touch conta como computador).
  // ?modo=pc / ?modo=celular força o modo (link na página).
  const forced = new URLSearchParams(location.search).get('modo');
  const touch = forced ? forced === 'celular' : matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;
  const modeLink = document.getElementById('modeSwitch');
  if (modeLink) {
    const u = new URL(location.href);
    u.searchParams.set('modo', touch ? 'pc' : 'celular');
    modeLink.href = u.toString();
    modeLink.textContent = touch ? 'Está no computador? Abrir no modo computador' : 'Está no celular? Abrir no modo celular';
  }

  // No celular a "janela" remota tem o tamanho da tela (o site do ML fica legível)
  const q = new URLSearchParams({ t: new URLSearchParams(location.search).get('t') || '' });
  q.set('m', touch ? '1' : '0');
  if (touch) {
    const bar = 64, head = 60;
    q.set('w', String(Math.round(Math.min(window.innerWidth, 500))));
    q.set('h', String(Math.round(window.innerHeight - bar - head - 40)));
  }
  const ws = new WebSocket((location.protocol === 'https:' ? 'wss:' : 'ws:') + '//' + location.host + '/ws?' + q);
  let VW = 1280, VH = 800, done = false;

  const setStatus = (msg, cls) => { status.textContent = msg; status.className = 'mlc-status ' + (cls || ''); };
  const send = (m) => { if (ws.readyState === 1 && !done) ws.send(JSON.stringify(m)); };

  let drawing = false, nextFrame = null;
  const draw = (data) => {
    if (drawing) { nextFrame = data; return; } // só o quadro mais recente
    drawing = true;
    const img = new Image();
    img.onload = () => {
      if (canvas.width !== img.naturalWidth || canvas.height !== img.naturalHeight) {
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
      }
      ctx.drawImage(img, 0, 0);
      loading.hidden = true;
      drawing = false;
      if (nextFrame) { const n = nextFrame; nextFrame = null; draw(n); }
    };
    img.onerror = () => { drawing = false; };
    img.src = 'data:image/jpeg;base64,' + data;
  };

  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.t === 'frame') draw(m.d);
    else if (m.t === 'viewport') { VW = m.w; VH = m.h; canvas.style.aspectRatio = VW + ' / ' + VH; }
    else if (m.t === 'kbd') { if (m.on) openKbd(); else if (document.activeElement === kbd) kbd.blur(); }
    else if (m.t === 'info') setStatus(m.v);
    else if (m.t === 'error') setStatus(m.v, 'err');
    else if (m.t === 'saved') setStatus('Sessão salva com sucesso! Pode fechar esta página.', 'ok');
    else if (m.t === 'closed') {
      if (!status.classList.contains('ok')) setStatus(m.v, /sucesso/.test(m.v) ? 'ok' : 'err');
      done = true;
      document.body.classList.add('mlc-done');
    }
  };
  ws.onclose = () => { if (!done) { setStatus('Conexão encerrada. Recarregue a página para tentar de novo.', 'err'); document.body.classList.add('mlc-done'); } };

  const pos = (clientX, clientY) => {
    const r = canvas.getBoundingClientRect();
    return { x: Math.round(((clientX - r.left) * VW) / r.width), y: Math.round(((clientY - r.top) * VH) / r.height) };
  };

  // ---- mouse (computador) ----
  let pressed = false, lastMove = 0;
  canvas.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'mouse') return; e.preventDefault(); pressed = true; send({ t: 'down', ...pos(e.clientX, e.clientY) }); });
  canvas.addEventListener('pointerup', (e) => { if (e.pointerType !== 'mouse') return; e.preventDefault(); pressed = false; send({ t: 'up', ...pos(e.clientX, e.clientY) }); });
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse') return;
    const now = Date.now();
    if (now - lastMove < (pressed ? 30 : 80)) return;
    lastMove = now;
    send({ t: 'move', ...pos(e.clientX, e.clientY) });
  });
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); send({ t: 'wheel', dy: e.deltaY }); }, { passive: false });

  // ---- toque (celular): toque = clique; arrastar = rolar ----
  let start = null, lastY = 0, scrolling = false;
  canvas.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) { start = null; return; }
    const t0 = e.touches[0];
    start = { x: t0.clientX, y: t0.clientY };
    lastY = t0.clientY;
    scrolling = false;
  }, { passive: true });
  canvas.addEventListener('touchmove', (e) => {
    if (!start) return;
    e.preventDefault();
    const t0 = e.touches[0];
    if (!scrolling && Math.hypot(t0.clientX - start.x, t0.clientY - start.y) < 10) return;
    scrolling = true;
    const r = canvas.getBoundingClientRect();
    const dy = ((lastY - t0.clientY) * VH) / r.height;
    if (Math.abs(dy) >= 4) { send({ t: 'wheel', dy: Math.round(dy) }); lastY = t0.clientY; }
  }, { passive: false });
  canvas.addEventListener('touchend', (e) => {
    if (!start) return;
    if (!scrolling) { e.preventDefault(); send({ t: 'tap', ...pos(start.x, start.y) }); }
    start = null;
  }, { passive: false });

  // ---- teclado ----
  const SPECIAL = ['Enter', 'Backspace', 'Tab', 'Delete', 'Escape', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];
  document.addEventListener('keydown', (e) => {
    if (e.target === kbd || e.ctrlKey || e.metaKey || e.altKey) return;
    if (SPECIAL.includes(e.key)) { e.preventDefault(); send({ t: 'key', k: e.key }); }
    else if (e.key.length === 1) { e.preventDefault(); send({ t: 'text', v: e.key }); }
  });
  document.addEventListener('paste', (e) => {
    const v = e.clipboardData && e.clipboardData.getData('text');
    if (v) { e.preventDefault(); send({ t: 'text', v }); }
  });
  // Teclado virtual: campo invisível com um caractere "sentinela" (para o Backspace funcionar no Android)
  const SENTINEL = ' ';
  const resetKbd = () => { kbd.value = SENTINEL; };
  function openKbd() { resetKbd(); kbd.focus({ preventScroll: true }); }
  kbd.addEventListener('keydown', (e) => { if (SPECIAL.includes(e.key) && e.key !== 'Backspace') { e.preventDefault(); send({ t: 'key', k: e.key }); } });
  kbd.addEventListener('beforeinput', (e) => {
    e.preventDefault();
    if (e.inputType === 'deleteContentBackward') send({ t: 'key', k: 'Backspace' });
    else if (e.inputType === 'insertLineBreak') send({ t: 'key', k: 'Enter' });
    else if (e.data) send({ t: 'text', v: e.data });
    resetKbd();
  });
  kbd.addEventListener('input', resetKbd);

  document.getElementById('openKbd').addEventListener('click', openKbd);
  document.getElementById('back').addEventListener('click', () => send({ t: 'back' }));
  document.getElementById('save').addEventListener('click', () => { setStatus('Salvando sessão…'); send({ t: 'save' }); });
})();
