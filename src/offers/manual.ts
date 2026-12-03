/**
 * Envio manual ("enviar agora"): o admin cola o link de um produto do ML e ele sai na hora nos
 * grupos do cliente, com o link de afiliado DO CLIENTE. Ignora ritmo, horário e pausa (é uma ação
 * explícita), mas precisa de chip online com grupo ligado.
 *
 * Roda no processo web: abre um Chromium só durante o envio (um por vez).
 */
import { upsertProduct } from '../db/repos/catalog.js';
import { getAccountByClient, markAccountExpired } from '../db/repos/ml-accounts.js';
import { insertOffer } from '../db/repos/offers.js';
import { activeNumberIds } from '../db/repos/whatsapp.js';
import { fetchItem, resolveShortLink } from '../mercadolivre/item-page.js';
import { AffiliateLinkGenerator } from '../mercadolivre/linkgen.js';
import { normalizeProductUrl } from '../mercadolivre/product-url.js';
import { MlBrowser, SessionExpiredError } from '../mercadolivre/session.js';
import { sendWaCommand } from '../whatsapp/control.js';

export class ManualSendError extends Error {
  name = 'ManualSendError';
}

let busy = false;

export async function sendProductNow(clientId: number, input: string): Promise<{ title: string; shortUrl: string; chips: number; price: number }> {
  if (busy) throw new ManualSendError('Já tem um envio manual em andamento. Espere alguns segundos.');
  let n = normalizeProductUrl(input.trim());
  if (!n.ok && n.reason !== 'needs_resolution') throw new ManualSendError('Isso não parece um link de produto do Mercado Livre.');

  const account = await getAccountByClient(clientId);
  if (!account || account.status === 'pending') throw new ManualSendError('A conta do Mercado Livre deste cliente não está conectada.');
  const targets = await activeNumberIds(clientId);
  if (!targets.length) throw new ManualSendError('Nenhum chip online com grupo ligado para este cliente.');

  busy = true;
  const browser = await MlBrowser.launch();
  try {
    const session = await browser.open(account.id).catch(async (e) => {
      if (e instanceof SessionExpiredError) await markAccountExpired(account.id, e.message);
      throw e instanceof SessionExpiredError ? new ManualSendError('A sessão do Mercado Livre do cliente expirou. Reconecte em Conexões.') : e;
    });
    try {
      if (!n.ok) n = await resolveShortLink(session, input.trim());
      if (!n.ok || n.kind === 'page') throw new ManualSendError('O link não leva a um produto (precisa ser a página de um produto).');

      const product = await fetchItem(session, n.url, n.key);
      if (!product) throw new ManualSendError('Não consegui ler o produto (indisponível ou sem preço).');

      const tag = account.affiliateTag ?? session.tags[0];
      if (!tag) throw new ManualSendError('Etiqueta de afiliado do cliente não encontrada.');
      const [link] = await new AffiliateLinkGenerator(session, account.id, tag).generate([n.url]);
      if (!link.ok) throw new ManualSendError(`O Mercado Livre não gerou o link de afiliado: ${link.error}`);

      await upsertProduct(product, 'manual');
      const offerId = await insertOffer({
        clientId,
        productKey: product.productKey,
        price: product.price,
        previousPrice: product.previousPrice,
        discountPct: product.discountPct,
        commissionPct: null,
        score: 0,
        affiliateUrl: link.shortUrl,
        source: 'manual',
        cycleId: null,
      });
      for (const numberId of targets) await sendWaCommand({ cmd: 'send_now', numberId, offerId });
      return { title: product.title, shortUrl: link.shortUrl, chips: targets.length, price: product.price };
    } finally {
      await session.close();
    }
  } finally {
    await browser.close();
    busy = false;
  }
}
