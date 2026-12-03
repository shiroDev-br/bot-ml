import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { categoryName, withChildren } from '../mercadolivre/categories.js';
import { parseCard } from '../mercadolivre/hub-search.js';
import { normalizeProductUrl } from '../mercadolivre/product-url.js';
import { parseAffiliateTags } from '../mercadolivre/session.js';
import { DEFAULT_FILTERS, parseFilters, priorityTags, wantedTags } from '../offers/filters.js';
import { formatCaption } from '../offers/format.js';
import { scoreOffer } from '../offers/score.js';
import { offerBudget } from '../pipeline/select.js';
import { hashPassword, verifyPassword } from '../web/auth.js';
import { html, raw } from '../web/html.js';
import { Router, sameOrigin } from '../web/http.js';
import { createLoginToken, verifyLoginToken } from '../web/login-token.js';
import { sourceLabel } from '../web/views/client-pages.js';
import { parseWaCommand } from '../whatsapp/control.js';

describe('html', () => {
  it('escapa interpolações e preserva Html aninhado', () => {
    const name = '<script>alert("x")</script>';
    assert.equal(html`<b>${name}</b>`.value, '<b>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;</b>');
    assert.equal(html`<p>${html`<i>${'a&b'}</i>`}${raw('<br>')}</p>`.value, '<p><i>a&amp;b</i><br></p>');
    assert.equal(html`${[1, 2].map((n) => html`<li>${n}</li>`)}${null}${false}`.value, '<li>1</li><li>2</li>');
  });
});

describe('filtros', () => {
  it('normaliza entrada suja e descarta categorias desconhecidas', () => {
    const f = parseFilters({ categories: ['mlb1055', 'MLB999999', 'MLB1051'], keywords: [' Air Fryer ', '', 'air fryer'], minDiscountPct: '200', maxPrice: '', onlyBestSellers: 'on' });
    assert.deepEqual(f.categories, ['MLB1055', 'MLB1051']);
    assert.deepEqual(f.keywords, ['air fryer']);
    assert.equal(f.minDiscountPct, 95);
    assert.equal(f.maxPrice, null);
    assert.equal(f.onlyBestSellers, true);
    assert.deepEqual(parseFilters(null), DEFAULT_FILTERS);
  });

  it('categoria principal inclui as subcategorias; sem filtro = tudo', () => {
    assert.equal(wantedTags(DEFAULT_FILTERS), null);
    const tags = wantedTags({ ...DEFAULT_FILTERS, categories: ['MLB1051'], keywords: ['whey'] })!;
    assert.ok(tags.includes('cat:MLB1051'));
    assert.ok(tags.includes('cat:MLB1055')); // Celulares e Smartphones
    assert.ok(tags.includes('q:whey'));
    assert.ok(!tags.includes('feed:best_seller'));
    assert.ok(wantedTags({ ...DEFAULT_FILTERS, keywords: ['x'], includeFeatured: true })!.includes('feed:best_seller'));
    assert.ok(withChildren('MLB1055').length === 1);
    const pr = parseFilters({ priorityCategories: ['mlb5726', 'MLB1000', 'X'] });
    assert.deepEqual(pr.priorityCategories, ['MLB5726', 'MLB1000']);
    assert.equal(wantedTags(pr), null); // destaque não restringe quem aceita "de tudo"
    assert.ok(priorityTags(pr)!.includes('cat:MLB5726'));
    assert.equal(priorityTags(DEFAULT_FILTERS), null);
    assert.ok(wantedTags({ ...pr, categories: ['MLB1071'] })!.includes('cat:MLB1000')); // com categorias, o destaque entra junto
    assert.equal(categoryName('MLB1055', true), 'Celulares e Telefones › Celulares e Smartphones');
  });
});

describe('score', () => {
  const base = { title: 'Fone Bluetooth', imageUrl: 'x', price: 100, discountPct: 30, commissionPct: 10, bestSeller: true, minPrice30d: null, changes30d: 0 };
  it('pontua desconto, comissão e mais vendido', () => {
    const s = scoreOffer(base, DEFAULT_FILTERS);
    assert.ok('score' in s && s.score === 30 + 15 + 10);
  });
  it('aplica filtros do cliente', () => {
    assert.ok('rejected' in scoreOffer(base, { ...DEFAULT_FILTERS, maxPrice: 50 }));
    assert.ok('rejected' in scoreOffer(base, { ...DEFAULT_FILTERS, minCommissionPct: 12 }));
    assert.ok('rejected' in scoreOffer({ ...base, title: 'Fone Recondicionado' }, { ...DEFAULT_FILTERS, excludeWords: ['recondicionádo'] }));
    assert.ok('rejected' in scoreOffer({ ...base, bestSeller: false }, { ...DEFAULT_FILTERS, onlyBestSellers: true }));
  });
  it('penaliza desconto fake (já esteve mais barato)', () => {
    const s = scoreOffer({ ...base, minPrice30d: 80, changes30d: 3 }, DEFAULT_FILTERS);
    assert.ok('score' in s && s.score === 30 + 15 + 10 - 25);
  });
});

describe('legenda', () => {
  it('formata preço, selos, link e rodapé', () => {
    const c = formatCaption({ title: ' Air Fryer ', price: 299.9, previousPrice: 499, discountPct: 40, bestSeller: true, rating: 4.8, soldLabel: '+5mil vendidos' }, 'https://meli.la/abc', '📢 Grupo');
    assert.match(c, /^🔥 \*Air Fryer\*/);
    assert.match(c, /~R\$\s?499,00~/);
    assert.match(c, /💰 \*R\$\s?299,90\*  \(40% OFF\)/);
    assert.match(c, /🏆 Mais vendido · ⭐ 4,8 · \+5mil vendidos/);
    assert.match(c, /🛒 https:\/\/meli\.la\/abc\n\n📢 Grupo$/);
  });
});

describe('Mercado Livre', () => {
  it('normaliza URLs de produto', () => {
    assert.deepEqual(normalizeProductUrl('https://www.mercadolivre.com.br/x/p/MLB123456?utm=1#a'), { ok: true, url: 'https://www.mercadolivre.com.br/p/MLB123456', key: 'MLB123456', kind: 'catalog' });
    assert.equal((normalizeProductUrl('MLB-1234567') as { key: string }).key, 'MLB1234567');
    assert.equal((normalizeProductUrl('https://meli.la/abc') as { reason: string }).reason, 'needs_resolution');
    assert.equal((normalizeProductUrl('https://amazon.com.br/x') as { reason: string }).reason, 'not_mercadolivre');
  });

  it('lê as etiquetas de afiliado da página do gerador', () => {
    const page = 'x,"tags":[{"tag":"outra","in_use":false},{"tag":"principal","in_use":true,"generated_date":"2026"}],"linkAdmin":1';
    assert.deepEqual(parseAffiliateTags(page), ['principal', 'outra']);
    assert.deepEqual(parseAffiliateTags('<html>'), []);
  });

  it('interpreta um polycard da vitrine', () => {
    const p = parseCard({
      metadata: { id: 'MLB1', user_product_id: 'MLBU9', url: 'www.mercadolivre.com.br/x/p/MLB5?y=1', extra_commission: 'true' },
      pictures: { pictures: [{ id: 'PIC' }] },
      components: [
        { type: 'title', id: 'title', title: { text: 'Produto' } },
        { type: 'price', id: 'price', price: { current_price: { value: 80 }, previous_price: { value: 100 }, discount_label: { text: '20% OFF' } } },
        { type: 'affiliates_commission_chip', id: 'affiliates_commission_chip', chip: { label: { text: '12,5%' } } },
        { type: 'highlight', id: 'highlight', highlight: { text: 'MAIS VENDIDO' } },
        { type: 'review_compacted', id: 'review_compacted', review_compacted: { values: [{ label: { text: '4.6' } }, { label: { text: '| +1mil vendidos' } }] } },
      ],
    })!;
    assert.equal(p.productKey, 'MLBU9');
    assert.equal(p.url, 'https://www.mercadolivre.com.br/x/p/MLB5');
    assert.equal(p.discountPct, 20);
    assert.equal(p.commissionPct, 12.5);
    assert.equal(p.bestSeller, true);
    assert.equal(p.rating, 4.6);
    assert.equal(p.soldLabel, '+1mil vendidos');
    assert.equal(p.imageUrl, 'https://http2.mlstatic.com/D_NQ_NP_2X_PIC-F.jpg');
  });

  it('rótulo de origem das ofertas', () => {
    assert.equal(sourceLabel('cat:MLB1055'), 'Celulares e Smartphones');
    assert.equal(sourceLabel('q:air fryer'), 'busca: air fryer');
    assert.equal(sourceLabel('feed:extra_commission'), 'comissão extra');
    assert.equal(sourceLabel('category:MLB1051'), 'Celulares e Telefones');
  });
});

describe('segurança', () => {
  it('senha: hash verifica a certa e recusa a errada', async () => {
    const h = await hashPassword('senha-muito-boa');
    assert.ok(await verifyPassword('senha-muito-boa', h));
    assert.ok(!(await verifyPassword('senha-errada', h)));
    assert.ok(!(await verifyPassword('x', 'lixo')));
  });

  it('link de login do ML: assinado, com conta, e recusa adulteração', () => {
    const t = createLoginToken(42);
    assert.equal(verifyLoginToken(t)?.accountId, 42);
    const parts = t.split('.');
    parts[1] = '43';
    assert.equal(verifyLoginToken(parts.join('.')), null);
    assert.equal(verifyLoginToken(createLoginToken(1, -1)), null); // expirado
  });

  it('POST só da própria origem', () => {
    const req = (h: Record<string, string>) => ({ headers: { host: 'bot.x.com', ...h } }) as never;
    assert.ok(sameOrigin(req({ origin: 'https://bot.x.com' })));
    assert.ok(sameOrigin(req({ origin: 'null', referer: 'https://bot.x.com/c/1' })));
    assert.ok(!sameOrigin(req({ origin: 'https://evil.com' })));
    assert.ok(!sameOrigin(req({})));
  });

  it('comandos do sender são validados', () => {
    assert.deepEqual(parseWaCommand('{"cmd":"pair","numberId":3,"phone":"+55 (11) 9"}'), { cmd: 'pair', numberId: 3, phone: '55119' });
    assert.equal(parseWaCommand('{"cmd":"rm -rf","numberId":1}'), null);
    assert.equal(parseWaCommand('lixo'), null);
  });
});

describe('roteador e orçamento', () => {
  it('casa parâmetros', () => {
    const r = new Router().get('/c/:id/chips/:nid/status', () => {});
    assert.deepEqual(r.match('GET', '/c/7/chips/2/status')?.params, { id: '7', nid: '2' });
    assert.equal(r.match('POST', '/c/7/chips/2/status'), null);
    assert.equal(r.match('GET', '/c/7/chips'), null);
  });

  it('orçamento por ciclo segue o ritmo de envio e desconta a fila', () => {
    // ciclo de 30 min, 1 oferta a cada ~6 min → 6 por ciclo
    assert.equal(offerBudget({ delayMinSec: 240, delayMaxSec: 480 }, 0), 6);
    assert.equal(offerBudget({ delayMinSec: 240, delayMaxSec: 480 }, 4), 2);
    assert.equal(offerBudget({ delayMinSec: 30, delayMaxSec: 30 }, 0), 12); // teto MAX_OFFERS_PER_CYCLE
    assert.equal(offerBudget({ delayMinSec: 240, delayMaxSec: 480 }, 50), 0);
  });
});
