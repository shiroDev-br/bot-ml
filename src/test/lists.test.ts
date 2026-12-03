import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { extractJsonArrays, matchList, parseListProducts, parseLists } from '../mercadolivre/lists.js';

const card = (id: string, price: number, prev?: number) => ({
  metadata: { id, url: `www.mercadolivre.com.br/x/p/${id}` },
  pictures: { pictures: [{ id: 'PIC' }] },
  components: [
    { type: 'title', id: 'title', title: { text: `Produto ${id}` } },
    { type: 'price', id: 'price', price: { current_price: { value: price }, ...(prev ? { previous_price: { value: prev } } : {}) } },
  ],
});

describe('listas do ML', () => {
  const html = `_n.ctx.r={"lists":[{"id":"fb17","name":"Lista Nazaré Ranch","elements":{"total":51}},{"id":"bb39","name":"Minhas recomendações"}],
    "tracks":{"lists":[{"list_id":"fb17"}]},
    "x":{"polycards":[${JSON.stringify(card('MLB1', 10, 20))},${JSON.stringify({ metadata: { id: 'MLB2', url: 'u' }, components: [] })}]},
    "y":{"polycards":[${JSON.stringify(card('MLB3', 30))}],"paging":{"total":51,"limit":32,"pageCount":2}},"s":"texto com ] e \\" no meio"}`;

  it('extrai arrays JSON balanceando colchetes e ignorando os de dentro de strings', () => {
    assert.equal(extractJsonArrays(html, 'polycards').length, 2);
    assert.deepEqual(extractJsonArrays('{"a":["x]y",["z"]]}', 'a'), [['x]y', ['z']]]);
  });

  it('lê as listas e acha pelo nome sem acento/maiúscula', () => {
    const lists = parseLists(html);
    assert.deepEqual(lists.map((l) => l.id), ['fb17', 'bb39']);
    assert.equal(lists[0].total, 51);
    assert.equal(matchList(lists, 'lista nazare ranch')?.id, 'fb17');
    assert.equal(matchList(lists, 'Nazaré')?.id, 'fb17');
    assert.equal(matchList(lists, 'outra'), null);
    assert.equal(matchList(lists, '  '), null);
  });

  it('lê os produtos da página (sem os indisponíveis) e o total de páginas', () => {
    const r = parseListProducts(html);
    assert.deepEqual(r.products.map((p) => p.itemId), ['MLB1', 'MLB3']);
    assert.equal(r.products[0].discountPct, 50);
    assert.equal(r.products[1].discountPct, 0);
    assert.equal(r.pageCount, 2);
  });
});
