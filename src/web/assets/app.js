// Comportamentos progressivos do painel (tudo funciona sem JS; com JS fica mais fluido).
(() => {
  // Confirmação: <form data-confirm="Tem certeza?">  ·  Ocupado: <form data-busy="Enviando…">
  document.addEventListener('submit', (e) => {
    const form = e.target;
    const msg = form.getAttribute && form.getAttribute('data-confirm');
    if (msg && !window.confirm(msg)) { e.preventDefault(); return; }
    const busy = form.getAttribute && form.getAttribute('data-busy');
    if (busy) {
      const btn = form.querySelector('button');
      if (btn) { btn.disabled = true; btn.textContent = busy; }
    }
  });

  // Switch que envia o formulário sozinho (sem recarregar): <form data-auto> com <input type=checkbox>
  document.querySelectorAll('form[data-auto]').forEach((form) => {
    form.addEventListener('change', async () => {
      const box = form.querySelector('input[type=checkbox]');
      // lê o formulário ANTES de desabilitar o switch (campo desabilitado não vai no FormData)
      const body = new URLSearchParams(new FormData(form));
      body.delete(box.name);
      if (box.checked) body.set(box.name, box.value || 'on');
      box.disabled = true;
      try {
        const r = await fetch(form.action, { method: 'POST', body, headers: { accept: 'application/json' } });
        if (!r.ok) throw new Error();
        const row = form.closest('[data-row]');
        if (row) row.classList.toggle('is-on', box.checked);
      } catch {
        box.checked = !box.checked;
        alert('Não foi possível salvar. Tente de novo.');
      } finally {
        box.disabled = false;
      }
    });
  });

  // Linhas clicáveis de tabela: <tr data-href="/x">
  document.querySelectorAll('tr[data-href]').forEach((tr) => {
    tr.classList.add('link-row');
    tr.addEventListener('click', (e) => {
      if (!e.target.closest('a,button,form,input')) location.href = tr.dataset.href;
    });
  });

  // Seletor de categorias: busca, contador e marcar/desmarcar subcategorias junto com a principal
  const cats = document.querySelector('[data-cats]');
  if (cats) {
    const search = document.querySelector('[data-cat-search]');
    const update = () => {
      cats.querySelectorAll('.cat').forEach((cat) => {
        const n = cat.querySelectorAll('.subs input:checked').length;
        const top = cat.querySelector('summary input');
        const c = cat.querySelector('.count');
        c.textContent = top.checked ? 'todas' : n ? `${n} selecionada${n > 1 ? 's' : ''}` : '';
      });
      const total = cats.querySelectorAll('input:checked').length;
      const out = document.querySelector('[data-cat-total]');
      if (out) out.textContent = total ? `${total} selecionada${total > 1 ? 's' : ''}` : 'Nenhuma selecionada = todas as categorias';
    };
    cats.addEventListener('change', (e) => {
      const input = e.target;
      const cat = input.closest('.cat');
      if (input.closest('summary')) cat.querySelectorAll('.subs input').forEach((s) => { s.checked = false; s.disabled = input.checked; });
      update();
    });
    cats.querySelectorAll('.cat').forEach((cat) => {
      const top = cat.querySelector('summary input');
      cat.querySelectorAll('.subs input').forEach((s) => { s.disabled = top.checked; });
    });
    if (search) search.addEventListener('input', () => {
      const q = search.value.trim().toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
      cats.querySelectorAll('.cat').forEach((cat) => {
        const text = cat.textContent.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
        const hit = !q || text.includes(q);
        cat.classList.toggle('hidden', !hit);
        if (q && hit) cat.open = true;
      });
    });
    document.querySelector('[data-cat-clear]')?.addEventListener('click', () => {
      cats.querySelectorAll('input').forEach((i) => { i.checked = false; i.disabled = false; });
      update();
    });
    update();
  }

  // Pareamento do WhatsApp: consulta o status do chip e mostra QR/código ao vivo
  document.querySelectorAll('[data-pairing]').forEach((box) => {
    const url = box.dataset.pairing;
    const qr = box.querySelector('[data-qr]');
    const label = box.querySelector('[data-state]');
    const err = box.querySelector('[data-error]');
    let stopped = false;
    const tick = async () => {
      if (stopped) return;
      try {
        const s = await (await fetch(url, { cache: 'no-store' })).json();
        if (s.state === 'open') { stopped = true; location.reload(); return; }
        label.textContent = s.label;
        err.textContent = s.lastError || '';
        err.classList.toggle('hidden', !s.lastError);
        if (s.pairingCode) {
          qr.innerHTML = '<div><div class="subtle">Digite no celular</div><div class="code"></div></div>';
          qr.querySelector('.code').textContent = s.pairingCode.replace(/^(.{4})/, '$1-');
        } else if (s.qrSvg) {
          qr.innerHTML = s.qrSvg;
        } else if (s.state === 'pairing') {
          qr.textContent = 'Gerando…';
        } else {
          qr.textContent = 'Clique em “Gerar QR code”';
        }
      } catch { /* tenta de novo */ }
      setTimeout(tick, 2000);
    };
    tick();
  });

  // Prévia da legenda: atualiza o rodapé ao digitar
  const footer = document.querySelector('[data-footer-input]');
  const footerOut = document.querySelector('[data-footer-preview]');
  if (footer && footerOut) footer.addEventListener('input', () => { footerOut.textContent = footer.value.trim() ? '\n\n' + footer.value.trim() : ''; });

  // Copiar: <button data-copy="texto">
  document.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(b.dataset.copy); const t = b.textContent; b.textContent = 'Copiado!'; setTimeout(() => (b.textContent = t), 1500); } catch {}
  }));
})();
