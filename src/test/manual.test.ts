import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cleanTitle, jpgImage, rawToProduct } from '../mercadolivre/item-page.js';
import { parseWaCommand } from '../whatsapp/control.js';

describe('envio manual: leitura da página do produto', () => {
  it('limpa o título e converte a foto para JPG', () => {
    assert.equal(cleanTitle('Par Guia Para-choque Peugeot 208 - R$ 91,78'), 'Par Guia Para-choque Peugeot 208');
    assert.equal(cleanTitle('Motosserra Makita - R$ 2.110'), 'Motosserra Makita');
    assert.equal(
      jpgImage('https://http2.mlstatic.com/D_NQ_NP_985602-MLB75752620319_042024-O-par-guia.webp'),
      'https://http2.mlstatic.com/D_NQ_NP_2X_985602-MLB75752620319_042024-F.jpg',
    );
    assert.equal(jpgImage(null), null);
  });

  it('monta o produto e calcula o desconto', () => {
    const base = { final: 'https://www.mercadolivre.com.br/up/MLBU1?wid=MLB4598352904', canonical: null, title: 'Item - R$ 80', image: null, discount: null };
    const p = rawToProduct({ ...base, price: 80, previous: 100 }, 'https://www.mercadolivre.com.br/up/MLBU1', 'MLBU1')!;
    assert.equal(p.discountPct, 20);
    assert.equal(p.itemId, 'MLB4598352904');
    assert.equal(p.title, 'Item');
    assert.equal(rawToProduct({ ...base, price: 80, previous: null, discount: '15% OFF' }, 'u', 'K')!.discountPct, 15);
    assert.equal(rawToProduct({ ...base, price: null, previous: null }, 'u', 'K'), null); // indisponível
  });

  it('comando send_now validado', () => {
    assert.deepEqual(parseWaCommand('{"cmd":"send_now","numberId":2,"offerId":10}'), { cmd: 'send_now', numberId: 2, offerId: 10 });
    assert.equal(parseWaCommand('{"cmd":"send_now","numberId":2,"offerId":"x"}'), null);
  });
});
