/**
 * Templates HTML com escape automático: tudo que é interpolado em html`…` é escapado,
 * a menos que já seja Html (outro template) — assim não dá para esquecer o escape.
 */
export class Html {
  constructor(readonly value: string) {}
  toString() {
    return this.value;
  }
}

type Part = Html | string | number | boolean | null | undefined | Part[];

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c]);

function render(p: Part): string {
  if (p === null || p === undefined || p === false || p === true) return '';
  if (p instanceof Html) return p.value;
  if (Array.isArray(p)) return p.map(render).join('');
  return escapeHtml(String(p));
}

export function html(strings: TemplateStringsArray, ...values: Part[]): Html {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += render(values[i]) + strings[i + 1];
  return new Html(out);
}

/** Conteúdo já confiável (ex.: SVG gerado pela biblioteca de QR). Use com parcimônia. */
export const raw = (s: string) => new Html(s);

/** Atributo opcional: attr('checked', cond) */
export const attr = (name: string, on: boolean) => (on ? raw(` ${name}`) : '');
