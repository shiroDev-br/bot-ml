/** Página do login remoto do Mercado Livre (o cliente usa um Chromium da VPS pela tela). */
import { html, type Html } from '../html.js';
import { documentShell } from './ui.js';

export function mlConnectPage(opts: { error?: string; clientName?: string }): Html {
  const body = opts.error
    ? html`<div class="auth"><div class="auth-card"><div class="brand"><span class="brand-mark">🔥</span><span>Bot de Ofertas</span></div>
        <h1>Link indisponível</h1><p class="muted">${opts.error}</p><a class="btn primary block" href="/">Ir para o painel</a></div></div>`
    : html`<div class="mlc-page">
        <header class="mlc-head"><span class="brand-mark">🔥</span><div><b>Conectar Mercado Livre</b>${opts.clientName ? html`<small>${opts.clientName}</small>` : ''}</div></header>
        <main class="mlc">
          <p id="status" class="mlc-status">Conectando…</p>
          <p class="subtle"><a id="modeSwitch" href="#"></a> · Se o Mercado Livre pedir reconhecimento facial, use o modo computador: ele costuma mostrar um QR code para você fazer a verificação no seu celular.</p>
          <div class="mlc-screen">
            <canvas id="screen" width="1280" height="800"></canvas>
            <div id="loading" class="mlc-loading">Abrindo o Mercado Livre…</div>
          </div>
          <details class="mlc-help">
            <summary>Como fazer</summary>
            <ol class="steps">
              <li>Toque nos campos e digite normalmente (se o teclado não abrir, toque em <b>Teclado</b>).</li>
              <li>Entre com <b>e-mail/telefone e senha</b> ou código. Não use “Entrar com o Google”: o Google bloqueia esse acesso.</li>
              <li>Arraste o dedo na tela para rolar a página.</li>
              <li>Quando aparecer sua conta logada, toque em <b>Salvar sessão</b>. Sua senha vai direto para o Mercado Livre; guardamos só a sessão.</li>
            </ol>
          </details>
        </main>
        <nav class="mlc-bar">
          <button id="back" type="button" class="btn">← Voltar</button>
          <button id="openKbd" type="button" class="btn">⌨️ Teclado</button>
          <button id="save" type="button" class="btn primary">✔ Salvar sessão</button>
        </nav>
        <input id="kbd" class="mlc-kbd" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-hidden="true" tabindex="-1" />
      </div>
      <script src="/assets/ml-connect.js" defer></script>`;
  return documentShell('Conectar Mercado Livre', body);
}
