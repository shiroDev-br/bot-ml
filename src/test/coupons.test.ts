import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { couponCategories } from '../coupons/categories.js';
import { parsePromobit, shortConditions } from '../coupons/promobit.js';
import { formatCouponDigest } from '../offers/format.js';

const coupon = (o: Record<string, unknown>) => ({
  couponCode: 'CURTAMELI',
  couponTitle: 'Cupom Mercado Livre: 10% OFF em produtos selecionados',
  couponDiscountShort: '10% OFF',
  couponDiscountOn: 'produtos Mercado Livre',
  couponInstructions: 'Desconto de até 10% em compra a partir de R$199, com desconto máximo de R$100 válido para itens elegíveis.',
  couponStatusName: 'APPROVED',
  couponPublished: '2026-11-24T16:06:09-0300',
  couponUntil: '2026-11-24T23:59:59-0300',
  couponUrl: '/Redirect/cupom/72531',
  storeSlug: 'mercado-livre',
  visibility: 'ALL',
  ...o,
});
const page = (list: unknown[]) => `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { serverCoupons: { coupons: list } } } })}</script></html>`;
const now = new Date('2026-11-24T20:00:00-0300');

describe('cupons com código (Promobit)', () => {
  it('lê os códigos válidos e ignora expirados, não aprovados, de parceiros e de outras lojas', () => {
    const list = parsePromobit(
      page([
        coupon({}),
        coupon({ couponCode: 'curtameli' }), // duplicado
        coupon({ couponCode: 'VELHO10', couponUntil: '2026-11-23T23:59:59-0300' }),
        coupon({ couponCode: 'PENDENTE', couponStatusName: 'PENDING' }),
        coupon({ couponCode: 'MELIPROMOBIT' }),
        coupon({ couponCode: 'MAGALU10', storeSlug: 'magazine-luiza' }),
        coupon({ couponCode: null }),
        coupon({ couponCode: 'SEMDATA', couponUntil: undefined }),
      ]),
      now,
    );
    assert.deepEqual(list.map((c) => c.code), ['CURTAMELI', 'SEMDATA']);
    const c = list[0];
    assert.equal(c.title, '10% OFF em produtos selecionados');
    assert.equal(c.sourceUrl, 'https://www.promobit.com.br/Redirect/cupom/72531');
    assert.equal(c.validUntil?.toISOString(), '2026-11-25T02:59:59.000Z');
    assert.deepEqual(parsePromobit('<html>sem dados</html>'), []);
  });

  it('resume as condições', () => {
    assert.equal(shortConditions('Desconto de até 10% em compra a partir de R$199, com desconto máximo de R$100'), 'acima de R$ 199 · máx. R$ 100');
    assert.equal(shortConditions('20% em compras acima de R$ 99 em itens selecionados'), 'acima de R$ 99');
    assert.equal(shortConditions('compra mínima de R$1, limitado a R$500 de desconto'), 'máx. R$ 500');
    assert.equal(shortConditions(null), null);
  });

  it('monta a mensagem com vários cupons e os itens de cada um', () => {
    const msg = formatCouponDigest(
      [
        { code: 'CURTAMELI', discount: '10% OFF', discountOn: 'produtos Mercado Livre', conditions: 'acima de R$ 199 · máx. R$ 100', validUntil: new Date('2026-11-24T23:59:00-0300'),
          products: [{ title: 'Fone Bluetooth JBL Tune 520BT Sem Fio com Microfone Original', price: 199.9, shortUrl: 'https://meli.la/a1' }] },
        { code: 'ESQUENTA20PETSHOP', discount: '20% OFF', discountOn: null, conditions: null, validUntil: new Date('2026-12-20T23:59:00-0300'), products: [] },
      ],
      '📢 Grupo',
      now,
    );
    assert.match(msg, /^🎟️ \*CUPONS DO MERCADO LIVRE\*\nDigite o código no carrinho/);
    assert.match(msg, /\*1\. CURTAMELI\* — 10% OFF em produtos Mercado Livre\nacima de R\$ 199 · máx\. R\$ 100 · válido hoje até 23:59\n_Alguns produtos com o cupom:_\n🛍️ Fone Bluetooth JBL Tune 520BT Sem Fio com Micro… — \*R\$\s?199,90\*\nhttps:\/\/meli\.la\/a1/);
    assert.match(msg, /\*2\. ESQUENTA20PETSHOP\* — 20% OFF\nválido até 20\/12 às 23:59\n\n📢 Grupo$/);
  });

  it('acha a categoria pelo tema do cupom (genérico fica sem)', () => {
    const cat = (code: string, title: string, discountOn: string | null = null) => couponCategories({ code, title, discountOn });
    assert.deepEqual(cat('ESQUENTA20PETSHOP', '20% OFF em Pet Shop', 'Pet Shop'), ['MLB1071']);
    assert.deepEqual(cat('BLACK20LIMPEZA', '20% OFF em itens de limpeza', 'Itens de Limpeza'), ['MLB1574']);
    assert.deepEqual(cat('AUTOMELI', '15% OFF em itens selecionados'), ['MLB5672']);
    assert.ok(cat('TECHHOME', '10% OFF em tecnologia e casa').includes('MLB1000'));
    assert.deepEqual(cat('CURTAMELI', '10% OFF em produtos selecionados', 'produtos Mercado Livre'), []);
    assert.deepEqual(cat('COMPETICAO10', '10% OFF em produtos selecionados'), []);
  });
});

import { classify } from '../mercadolivre/coupon-code.js';
describe('validação do código no ML', () => {
  it('classifica as respostas do /cupons/api/input-code', () => {
    assert.equal(classify('success', 'Pronto! Você já adicionou seu cupom.'), 'valid');
    assert.equal(classify('error', 'O cupom esgotou. Há outros disponíveis na seção "Cupons".'), 'sold_out');
    assert.equal(classify('error', 'Confira se o cupom está correto'), 'invalid');
    assert.equal(classify('error', 'O cupom não está disponível.'), 'unavailable');
    assert.equal(classify('error', 'Este cupom já foi adicionado, mas ainda pode ser usado em produtos selecionados.'), 'valid');
    assert.equal(classify(undefined, 'outra coisa'), 'error');
  });
});
