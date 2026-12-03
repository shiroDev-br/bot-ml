/** Legenda da oferta no formato do WhatsApp (*negrito*, ~riscado~, _itálico_). */
const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

export type CaptionInput = {
  title: string;
  price: number;
  previousPrice: number | null;
  discountPct: number;
  bestSeller: boolean;
  rating: number | null;
  soldLabel: string | null;
};

export function formatCaption(p: CaptionInput, affiliateUrl: string, footer = ''): string {
  const lines: string[] = [`🔥 *${p.title.trim()}*`, ''];
  if (p.previousPrice) lines.push(`~${brl.format(p.previousPrice)}~`);
  lines.push(`💰 *${brl.format(p.price)}*${p.discountPct ? `  (${p.discountPct}% OFF)` : ''}`);

  const tags: string[] = [];
  if (p.bestSeller) tags.push('🏆 Mais vendido');
  if (p.rating) tags.push(`⭐ ${p.rating.toFixed(1).replace('.', ',')}`);
  if (p.soldLabel) tags.push(p.soldLabel);
  if (tags.length) lines.push(tags.join(' · '));

  lines.push('', `🛒 ${affiliateUrl}`);
  if (footer.trim()) lines.push('', footer.trim());
  return lines.join('\n');
}

export type CouponDigestItem = {
  code: string;
  discount: string | null;
  discountOn: string | null;
  conditions: string | null;
  validUntil: Date | null;
  products: { title: string; price: number | null; shortUrl: string }[];
};

const shortTitle = (t: string, max = 48) => (t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t);
const untilFmt = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

function validity(d: Date | null, now: Date): string | null {
  if (!d) return null;
  const sameDay = untilFmt.format(d).slice(0, 5) === untilFmt.format(now).slice(0, 5);
  const [day, time] = untilFmt.format(d).split(', ');
  return sameDay ? `válido hoje até ${time}` : `válido até ${day} às ${time}`;
}

/** Uma mensagem com até 10 cupons com código e os itens (link de afiliado do cliente) de cada um. */
export function formatCouponDigest(items: CouponDigestItem[], footer = '', now = new Date()): string {
  const lines: string[] = ['🎟️ *CUPONS DO MERCADO LIVRE*', 'Digite o código no carrinho, no campo *"cupom de desconto"* 👇'];
  items.forEach((c, i) => {
    const what = [c.discount, c.discountOn ? `em ${c.discountOn}` : null].filter(Boolean).join(' ');
    lines.push('', `*${i + 1}. ${c.code}*${what ? ` — ${what}` : ''}`);
    const info = [c.conditions, validity(c.validUntil, now)].filter(Boolean).join(' · ');
    if (info) lines.push(info);
    if (c.products.length) lines.push('_Alguns produtos com o cupom:_');
    for (const p of c.products) lines.push(`🛍️ ${shortTitle(p.title)}${p.price ? ` — *${brl.format(p.price)}*` : ''}`, p.shortUrl);
  });
  if (footer.trim()) lines.push('', footer.trim());
  return lines.join('\n');
}
