/**
 * Tema do cupom → categorias do ML. Os códigos do Promobit não dizem quais produtos aceitam o
 * cupom, mas dizem o tema ("Pet Shop", "Itens de Limpeza", AUTOMELI, TECHHOME…). Usamos o tema
 * para escolher ofertas da categoria certa. Cupom genérico ("produtos selecionados") → sem itens.
 */
import { CATEGORY_TREE } from '../mercadolivre/categories.js';
import { normalize } from '../offers/score.js';

/** palavra (sem acento, minúscula) → categoria(s) */
const SYNONYMS: [RegExp, string[]][] = [
  [/\bpet/, ['MLB1071']],
  [/limpeza/, ['MLB1574']],
  [/\bcasa\b|decor|\blar\b|moveis|movel|cozinha|\bcama\b|banho/, ['MLB1574']],
  [/eletrodom|geladeira|fogao|lavar/, ['MLB5726']],
  [/tech|tecnolog|eletronic|\btvs?\b|audio|\bfones?\b/, ['MLB1000']],
  [/informatica|notebook|\bpc\b|computador|gamer/, ['MLB1648']],
  [/celular|smartphone|iphone|apple/, ['MLB1051']],
  [/game|player|console|videogame/, ['MLB1144']],
  [/\bauto|carro|\bmotos?\b|veicul|pneu/, ['MLB5672']],
  [/ferrament|construcao|obra/, ['MLB263532', 'MLB1500']],
  [/esporte|fitness|academia|bike|bicicleta|camping/, ['MLB1276']],
  [/moda|roupa|calcad|tenis|bolsa|fashion/, ['MLB1430']],
  [/beleza|bem ?estar|perfum|maquiag|cabelo|skincare|elseve/, ['MLB1246']],
  [/saude|farmacia|suplement/, ['MLB264586']],
  [/supermercado|alimento|bebida|adocante/, ['MLB1403']],
  [/bebe|infantil/, ['MLB1384']],
  [/brinquedo|funko|avengers|lego/, ['MLB1132']],
  [/musica|instrumento/, ['MLB1182']],
  [/joia|relogio/, ['MLB3937']],
  [/papelaria|escolar|escritorio/, ['MLB1368']],
  [/agro|rural|campo|jardim/, ['MLB271599']],
];

const GENERIC = /produtos? (selecionados|mercado livre|participantes)|site todo|todo (o )?site|todas as categorias|itens selecionados$/;

/** Categorias do tema do cupom (vazio = genérico/desconhecido). */
export function couponCategories(c: { code: string; title: string; discountOn: string | null }): string[] {
  const text = normalize(`${c.discountOn ?? ''} ${c.title} ${c.code.replace(/\d+/g, ' ')}`).replace(/[^a-z0-9 ]/g, ' ');
  const found = new Set<string>();
  for (const [re, cats] of SYNONYMS) if (re.test(text)) cats.forEach((x) => found.add(x));
  // nome de categoria do ML escrito por extenso ("Casa, Móveis e Decoração")
  for (const top of CATEGORY_TREE) if (text.includes(normalize(top.name).replace(/[^a-z0-9 ]/g, ' ').trim())) found.add(top.id);
  if (!found.size && GENERIC.test(text)) return [];
  return [...found].slice(0, 3);
}
