/**
 * Valida um código de cupom no próprio Mercado Livre, como o campo "Inserir código do cupom" da
 * página de cupons: POST /cupons/api/input-code {coupon_input_code} (x-csrf-token da página).
 * Respostas: success "Pronto! Você já adicionou seu cupom." | error "O cupom esgotou…" |
 * error "Confira se o cupom está correto" | error "O cupom não está disponível."
 * Efeito colateral: código válido fica adicionado à conta usada (autorizado pelo usuário).
 */
import type { Page } from 'playwright';
import type { MlSession } from './session.js';

export type CodeStatus = 'valid' | 'sold_out' | 'invalid' | 'unavailable' | 'error';
export type CodeCheck = { code: string; status: CodeStatus; message: string; campaignId: string | null };

export function classify(type: string | undefined, text: string | undefined): CodeStatus {
  if (type === 'success') return 'valid';
  const t = (text ?? '').toLowerCase();
  // "Este cupom já foi adicionado, mas ainda pode ser usado em produtos selecionados."
  if (t.includes('já foi adicionado') || t.includes('ainda pode ser usado')) return 'valid';
  if (t.includes('esgot')) return 'sold_out';
  if (t.includes('correto') || t.includes('inválid') || t.includes('invalid')) return 'invalid';
  if (t.includes('dispon')) return 'unavailable';
  return 'error';
}

const CALL = (csrf: string, code: string) => `(async function(){
  try {
    var res = await fetch('/cupons/api/input-code', { method: 'POST', credentials: 'include',
      headers: { 'content-type': 'application/json', 'x-csrf-token': ${JSON.stringify(csrf)} },
      body: JSON.stringify({ coupon_input_code: ${JSON.stringify(code)} }) });
    return { status: res.status, text: await res.text() };
  } catch (e) { return { status: 0, text: String(e) }; }
})()`;

/**
 * Valida vários códigos numa página de cupons, um a um e devagar. O ML responde 403 depois de
 * muitas tentativas seguidas: aí recarrega a página (novo CSRF), espera e tenta uma vez; se
 * continuar 403, PARA (o resto fica para o próximo ciclo).
 */
export async function checkCodes(session: MlSession, codes: string[]): Promise<CodeCheck[]> {
  if (!codes.length) return [];
  return session.withPage(async (page: Page) => {
    const open = async () => {
      await page.goto('https://www.mercadolivre.com.br/cupons', { waitUntil: 'domcontentloaded', timeout: 45_000 });
      return (await page.evaluate(`(document.querySelector('meta[name="csrf-token"]')||{}).content || ''`)) as string;
    };
    let csrf = await open();
    const out: CodeCheck[] = [];
    for (const code of codes) {
      let r = (await page.evaluate(CALL(csrf, code))) as { status: number; text: string };
      if (r.status === 403) {
        await page.waitForTimeout(8_000);
        csrf = await open();
        r = (await page.evaluate(CALL(csrf, code))) as { status: number; text: string };
        if (r.status === 403) break; // limite do ML: continua no próximo ciclo
      }
      let j: { responseMessage?: { type?: string; text?: string }; coupon?: { campaignId?: string } } | null = null;
      try {
        j = JSON.parse(r.text);
      } catch {
        // resposta não-JSON
      }
      const id = j?.coupon?.campaignId;
      out.push({
        code,
        status: r.status === 200 ? classify(j?.responseMessage?.type, j?.responseMessage?.text) : 'error',
        message: (j?.responseMessage?.text ?? `HTTP ${r.status}`).slice(0, 200),
        campaignId: id && id !== '0' ? String(id) : null,
      });
      await page.waitForTimeout(2_000 + Math.random() * 1_500);
    }
    return out;
  });
}

/** Busca do ML com os produtos onde o cupom vale (funciona sem ativar). */
export const couponListingUrl = (campaignId: string) =>
  `https://lista.mercadolivre.com.br/_Container_${campaignId}?coupon_campaign_id=${campaignId}`;
