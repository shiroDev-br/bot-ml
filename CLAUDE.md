# CLAUDE.md — Bot de Ofertas Mercado Livre (WhatsApp)

> **Leia este arquivo inteiro antes de qualquer tarefa neste projeto.** Ele concentra toda a pesquisa e as decisões tomadas até agora.

## Objetivo

Bot integrado a grupos de WhatsApp que publica automaticamente ofertas do Mercado Livre com **nosso link de afiliado** e **cupons de desconto**, no mesmo modelo das grandes redes de grupos de promoção (Pechinchou, Rei da Promo, Herói da Promo etc.). Elas publicam de 90 a 170 mensagens a cada 30 min por grupo, com processo 100% automatizado.

**Requisito central: o processo é 100% automático.** Ninguém envia produtos ou links manualmente. O sistema encontra as ofertas, gera o link de afiliado, monta a mensagem e envia nos grupos sozinho. Intervenção humana só para setup e manutenção: conta de afiliado, QR code dos números, re-login no portal quando a sessão expirar, troca de número banido e ajustes opcionais pelo painel.

Premissa: custo mínimo. Já temos uma **VPS própria** (ver seção VPS) que hospeda o banco e todo o sistema.

---

## Como as redes de grupos de ofertas funcionam (engenharia reversa)

Sinais observados nos grupos concorrentes:
- **Nomes numerados** (#231, #835, A 914): rede de centenas de grupos (limite de ~1.024 membros por grupo). A mesma oferta sai em todos.
- **Remetentes dedicados** ("~Ori3", "~pechinchou postagens"): **pool de números** só para envio, com rodízio e reserva para quando há ban.
- **Mensagens temporárias ativadas**: as ofertas somem sozinhas e o grupo fica leve.
- **Copy padronizada em caixa alta**: template e/ou IA.
- **Grupo "somente admins enviam"** e silenciado: funciona como canal de transmissão.

### Esteira (pipeline)
1. **Captura**
   - Scraper das páginas públicas do ML (ofertas do dia, relâmpago, cupons, mais vendidos).
   - Monitor de preço de um catálogo grande de produtos (dispara na queda).
   - Leitura de grupos e canais concorrentes (WhatsApp/Telegram): extrai o link ML, identifica o produto (MLB…), gera o nosso link de afiliado e reposta.
   - Curadoria humana para os destaques.
2. **Filtro**: dedup, desconto mínimo, comparação com histórico (falso desconto), score por categoria.
3. **Geração do link de afiliado**: não existe API pública. Usa-se a sessão logada do portal de afiliados (cookies/Playwright) chamando o gerador do próprio portal. Referência: https://www.tabnews.com.br/marcuth/criei-uma-cli-para-gerar-links-de-afiliados-de-marketplaces
4. **Texto**: template (emoji + headline + DE/POR + cupom + link + foto) e, opcionalmente, um LLM barato para a headline.
5. **Distribuição**: fila central, N números (Baileys) e M grupos, com rate-limit por número e por grupo e intervalos aleatórios.

---

## Integração Mercado Livre

- **Programa de Afiliados**: afiliados.mercadolivre.com.br. Comissão de até ~16%, variável por categoria.
- Link gerado em *Ferramentas → Gerador de link*, pela extensão oficial ou pelo "Compartilhar" do app. **O link comum do produto não gera comissão.**
- **Não há API pública para gerar link de afiliado nem para cupons.** Automação só via sessão do portal (zona cinzenta dos termos; risco de perder a conta e as comissões).
- **API pública do ML** (developers.mercadolivre.com.br, app grátis, OAuth2): `GET https://api.mercadolibre.com/items/{MLB...}` traz título, preço, preço original e fotos. Desde 2025 vários endpoints (principalmente `/sites/MLB/search`) exigem token ou estão restritos. Sempre usar access token e checar a documentação atual. Plano B: meta tags `og:*` da página do produto.
- **Regra do ML**: conteúdo com link de afiliado deve sinalizar publicidade claramente (https://www.mercadolivre.com.br/l/boas-praticas-links).

## Integração WhatsApp

- **Cloud API oficial (Meta)**: a Groups API exige Official Business Account e tem limite de ~8 participantes por grupo, além de cobrar por mensagem. **Inviável** para este caso.
- **Não oficial (decisão do projeto)**: **Baileys** (pacote `baileys`, Node/TS, WebSocket, leve). Alternativas: Evolution API e WAHA (servidores REST sobre Baileys); whatsapp-web.js (pesado, usa Chrome).
- **Risco**: viola os termos do WhatsApp e pode levar a **ban do número**. Mitigação:
  - chips dedicados e aquecidos por 1–2 semanas;
  - pool de números com reserva;
  - volume subindo aos poucos;
  - grupo "somente admins";
  - entrada só por link de convite;
  - backup da lista de grupos, dos convites e da pasta de auth.
- Alternativa e canal secundário: **Telegram** (API oficial grátis, sem risco de ban). Reaproveita o mesmo pipeline.

---

## Arquitetura (implementada; multi-cliente desde 2026-11-19)

**Uma instalação, vários clientes.** Cada cliente tem:
- a própria conta de afiliado do ML (a comissão é dele);
- os próprios chips e grupos;
- filtros de categoria, palavras e preço próprios;
- ritmo de envio e rodapé de mensagem próprios.

Cliente novo = cadastro no painel. **Nunca copiar código ou instâncias por cliente.**

```
web       # src/web: painel (admin master + painel de cada cliente) + login remoto do ML (HTTP+WS). 127.0.0.1:8080 → nginx/HTTPS
worker    # src/pipeline: coletor. 1 Chromium por ciclo; descoberta compartilhada + seleção/links por cliente
sender    # src/whatsapp: TODOS os chips num processo (Baileys); uma fila RabbitMQ por chip
postgres  # tudo (clientes, usuários, sessões do painel, catálogo, ofertas, chips, grupos, envios)
rabbitmq  # filas wa.send.<chipId> (TTL 6h, máx 300)
```

- **Stack**: Node 22 + TypeScript (tsx), Postgres (`postgres`), **RabbitMQ** (decisão do usuário; não usar Redis/BullMQ), Playwright 1.64.1, Baileys 7.0.0-rc14, Docker Compose. Sem framework web: router próprio e HTML server-side.
- **Fluxo:**
  1. O worker descobre produtos com a sessão de qualquer conta válida.
  2. Para cada cliente: filtra, pontua e escolhe até o **orçamento** (quantas ofertas o ritmo do cliente consegue enviar até o próximo ciclo, menos o que já está na fila).
  3. Gera os links **na conta do cliente**, grava em `offers` e publica `{offerId}` em `wa.send.<chip>` de cada chip online do cliente que tenha grupo ligado.
  4. O sender consome com prefetch 1 e monta a legenda **na hora do envio**, com o rodapé atual.
- **Painel ↔ sender:**
  - comandos via Postgres `LISTEN/NOTIFY` (canal `wa_control`: `pair`, `logout`, `sync_groups`, `reconcile`);
  - o sender também reconcilia `wa_numbers` a cada 30 s;
  - o estado do chip (QR, código, conectado, heartbeat) fica em `wa_numbers`.
- **Migrações versionadas:**
  - ficam em `src/db/migrations/NNN_nome.sql`;
  - rodam sozinhas no start de qualquer serviço, numa transação, com advisory lock;
  - a tabela `schema_migrations` registra as aplicadas;
  - **nunca editar uma migração já aplicada**: criar a próxima.
- **Código:**
  - `src/db/repos/*` (acesso a dados por domínio);
  - `src/offers` (filtros, score, legenda);
  - `src/mercadolivre` (sessão, vitrine, links, categorias);
  - `src/pipeline` (coletor);
  - `src/whatsapp` (conexão, worker por chip, sender);
  - `src/web` (servidor, auth, rotas, views, assets);
  - `src/shared` (config, log, tempo).
- **Testes:** `npm test` (node:test, sem banco). `npm run typecheck`.

## Roteiro por fases

| Fase | Captura | Volume/grupo | Números |
|---|---|---|---|
| 1 (MVP) | Automática: scraper de ofertas do dia, relâmpago e cupons + linkgen automático + envio automático. O comando `/oferta` existe só como atalho opcional | 1 post a cada 5–10 min | 1 + 1 reserva |
| 2 | Monitor de preço + leitura de grupos fonte, envio automático por score | 1 a cada 1–3 min | 2–3 |
| 3 | Rede de vários grupos, rodízio de números, IA na copy | Nível dos concorrentes | Pool com reposição |

Subir o volume gradualmente. Número novo com alto volume é o principal gatilho de ban.

## Riscos e regras

- Ban de números no WhatsApp: inevitável em alto volume; planejar reposição.
- Termos do Programa de Afiliados do ML: automação de links e repostagem de concorrentes podem violá-los. Ler os termos antes da fase 2.
- Sinalizar publicidade (CONAR/CDC e regra do ML).
- LGPD: guardar só o necessário sobre membros.
- Preço muda rápido: revalidar o preço no momento do envio.

---

## Painel — https://bot.primeauto.solutions

- **Login com e-mail e senha.**
  - Senha com scrypt; sessão em `sessions`, que guarda só o hash do token.
  - Cookie `__Host-sid` HttpOnly/Secure/SameSite=Lax, válido por 30 dias.
  - Limite de tentativas: 10 por e-mail e 30 por IP a cada 15 min.
  - Todo POST exige Origin/Referer da própria origem (CSRF).
  - CSP sem inline: os scripts ficam em `src/web/assets`.
- **Admin master** (`role=admin`):
  - `/admin`: visão geral e alertas;
  - `/admin/clientes`: lista e "Novo cliente", que cria o cliente, a conta ML pendente, o "Chip 1" e o usuário com senha gerada, mostrada uma vez;
  - `/admin/coletor`: ciclos e ofertas por cliente;
  - em cada cliente, também as abas **Ritmo de envio** e **Usuários**.
- **Cliente** (`role=client`, vê só o próprio `/c/<id>`):
  - **Visão geral**: próximas ofertas (com "Pular"), switch por grupo, envios recentes, pausar/retomar;
  - **Ofertas e filtros**: categorias e subcategorias, palavras-chave, palavras bloqueadas, desconto/preço/comissão mínimos, só mais vendidos, destaques gerais e rodapé, com prévia da mensagem e contagem de "quantos produtos passariam agora";
  - **Conexões**: conectar a conta ML e conectar o chip por QR ou por código.
- **Criar ou redefinir admin:** `docker compose exec web npm run admin:create -- email "Nome"`. A senha é mostrada uma vez. O admin atual é o e-mail do usuário, criado em 2026-11-19.
- Visual: `src/web/assets/app.css` (claro/escuro automático, responsivo). Ícones SVG em `src/web/views/ui.ts`. Templates com `html\`…\`` (escape automático em `src/web/html.ts`; usar `raw()` só para conteúdo confiável).

## Login remoto da conta de afiliado (por cliente)

A conta de afiliado é do cliente. **Nunca pedir nem armazenar e-mail ou senha do ML.**

1. No painel: Conexões → "Conectar conta". Isso gera um link `/conectar-ml?t=` assinado com HMAC, com o id da conta, válido por 15 min e de uso único.
2. O cliente usa um **Chromium com janela real dentro do Xvfb** na VPS, transmitido via CDP screencast. Ele faz login (com 2FA) e clica em "Salvar sessão".
3. A sessão vai para `secrets/ml/<contaId>.json` (chmod 600). O sistema **lê a etiqueta de afiliado sozinho** do HTML do gerador de links (`"tags":[{"tag":…,"in_use":true}]`).
4. Uma sessão de navegador por vez (RAM do container `web`).
   - Um **link novo da mesma conta substitui** a sessão anterior (página esquecida aberta).
   - Um link de outra conta só pega a vaga se a página da sessão atual já estiver fechada.
   - Para mandar a alguém: gerar com validade maior via `createLoginToken(contaId, 24*60)`. O prazo do token conta da criação, e os 30 min da sessão contam da abertura.
5. Se a página for fechada, o navegador remoto fecha sozinho depois de 2 min. Isso libera a RAM e o aviso "login em andamento".

**Pelo celular (2026-11-19):**
- No modo desktop, a página de login do ML tem largura mínima de **920px**. Numa tela estreita fica cortada, mesmo com a janela estreita.
- Por isso, quando quem acessa está num celular (`pointer: coarse`), o navegador remoto abre como **celular**: janela do tamanho da tela, UA de Chrome Android com a mesma versão, `isMobile`/`hasTouch`, DPR 2.
- Toque = `tap`, que usa `touchscreen.tap`. Arrastar = rolar. Depois do toque, o servidor responde `kbd:on/off` e o teclado do celular abre sozinho quando o toque cai num campo de texto; o campo é rolado para perto do topo.
- **"Salvar sessão" testa a sessão num contexto de DESKTOP novo** (abre `/afiliados/linkbuilder`) antes de aceitar. Se o ML não aceitar a sessão fora do celular, ela é descartada e a pessoa é orientada a usar um computador. Ainda não foi validado com um login real pelo celular.
- Todas as telas do painel foram auditadas em 375px, sem rolagem lateral. As regras de celular ficam no **fim** do `app.css`.

**Contas em que o ML exige confirmação no app/QR "na mesma rede" ou reconhecimento facial** (2026-11-21, conta #2):
- Pelo login remoto **não passa**. Para o ML o "computador" é a VPS, numa rede diferente da do celular. **Não tentar contornar essa verificação.**
- Primeiro tentar código por SMS/e-mail ("Voltar" até a lista de métodos).
- Se não houver, usar o **login local**: `npm run ml:login-local -- <contaId>` no Mac do usuário.
  - Abre um Chrome local; o dono da conta faz o login com o celular dele na mesma rede.
  - Ao apertar Enter, a sessão vai por `scp` para `secrets/ml/<id>.json.new`.
  - Na VPS roda `ml:install` num container avulso (`docker compose run --rm --no-deps -T web xvfb-run …`), sem reiniciar o painel. Ele testa a sessão **a partir do IP da VPS** e só então instala e detecta a etiqueta; se o ML recusar, descarta.
  - Risco: o ML pode derrubar mais cedo a sessão criada em outro IP. O worker marca `expired` e o painel avisa.
  - Exige o Chromium do Playwright no Mac (`npx playwright install chromium`).
- O link do login remoto tem "modo computador/celular" (`?modo=pc|celular`). Notebook touch é tratado como computador. Com facial/QR, o modo computador é o que tem mais chance de oferecer o QR.

Quando a sessão expira, o worker marca `ml_accounts.status = expired` e o painel mostra o alerta "Reconectar".

**Lições (2026-11-11):**
- O ML bloqueia login em Chromium headless. Por isso: Xvfb, `--disable-blink-features=AutomationControlled`, sem `--enable-automation` (`browserLaunchOptions()`).
- `xvfb-run` como PID 1 trava. Por isso existe `init: true` no compose.
- Sem foco no Xvfb as teclas não chegam aos campos. Solução: `Emulation.setFocusEmulationEnabled` + `bringToFront`, digitando com `keyboard.type`.
- Só aceita "Salvar" numa página do ML fora das telas de login.
- **Login com Google não funciona.**
- Os logs registram só host+path.
- Manter o Playwright **1.64.1** igual à imagem `mcr.microsoft.com/playwright:v1.64.1-noble`.

## Mercado Livre: APIs internas usadas (via fetch dentro da página do portal, com `x-csrf-token` do `<meta name="csrf-token">`)

- **Vitrine:** `POST /affiliate-program/api/hub/search?is_affiliate=true&device=desktop`
  - Body: `{search, sort, filters:[extra_commission|best_seller|{id:'category',value:'MLB…'}], offset}`.
  - Retorna 18 cards por página.
  - **O filtro de categoria aceita subcategorias** (testado com MLB1055).
  - **Os cards NÃO informam a categoria do produto.** O sistema grava em `product_tags` a consulta que achou o produto (`cat:MLB…`, `q:termo`, `feed:extra_commission|best_seller`). É assim que cada cliente filtra.
  - A resposta traz `filters` com as 24 categorias principais.
- **Árvore de categorias:** `src/mercadolivre/categories.json`, com 24 principais + 336 subcategorias, gerada de `api.mercadolibre.com/categories/{id}`, que é pública. Escolher a categoria principal inclui as subcategorias.
- **Gerador de links:** `POST /affiliate-program/api/v2/affiliates/linkbuilder/createLink`
  - Body: `{urls:[…≤10], tag}`. Retorna `short_url` meli.la, sempre o mesmo por produto e conta.
  - Só aceita ITEM, PRODUCT e USER_PRODUCT. Uma URL inválida faz o lote inteiro dar 400; nesse caso refaz uma a uma.
  - Cache em `affiliate_links (account_id, link_key)`.
- Sem login, o IP da VPS cai em `/gz/account-verification`. Tudo passa por sessão logada.
- Imagem: `https://http2.mlstatic.com/D_NQ_NP_2X_{pictureId}-F.jpg`.

## Coletor (`src/pipeline/`)

- Roda a cada `COLLECT_INTERVAL_MIN` (30, ±15%) dentro de `COLLECT_ACTIVE_HOURS` (7–23, horário de Brasília).
- **Descoberta** (`discovery.ts`), por ciclo:
  - comissão extra: 2 páginas;
  - mais vendidos: 1 página;
  - até `COLLECT_TARGETED_QUERIES_PER_CYCLE` (8) consultas das categorias e palavras escolhidas pelos clientes, em rodízio, mudando a página a cada volta;
  - 2 categorias gerais em rodízio, se algum cliente aceita "todas".
- **Seleção** (`select.ts`):
  - catálogo visto nos últimos `COLLECT_POOL_FRESH_MIN` (90 min), filtrado pelas tags do cliente;
  - filtros SQL e TS;
  - score: desconto + 1,5×comissão + 10 (mais vendido) + 10 (menor preço em 30d) − 25 (desconto fake);
  - cooldown por cliente: `repost_cooldown_days`, salvo queda de preço ≥ 5%.
  - **"Não repetir no mesmo dia"** (`clients.no_same_day_repeat`, migração 009, checkbox em Ritmo de envio): bloqueia o que saiu, foi pulado ou está na fila HOJE (horário de Brasília), por produto, anúncio (`item_id`) ou título igual, **sem** a exceção da queda de preço. Ligado para o Nazaré Ranch (2026-12-01).
  - No mesmo ciclo, a lista e a vitrine não geram duplicata (produto, anúncio ou título).
- **Orçamento** = `ceil(30 min ÷ intervalo médio) + 1` − fila atual, com teto `MAX_OFFERS_PER_CYCLE`. Resolve o problema do MVP, em que as ofertas sobravam e expiravam.
- Cliente sem chip online com grupo ligado, pausado ou fora do horário de envio: nada é gerado.
- **Categorias em destaque** (`filters.priorityCategories`, card em "Ofertas e filtros"):
  - Buscadas **todo ciclo** (página 1, fora do rodízio) e com **+25 no score**, sem excluir as outras categorias.
  - Motivo: com "de tudo", moda e beleza (comissão de 15–20%) ganhavam de eletrônicos e eletrodomésticos.
  - Cliente 1: Eletrodomésticos, Eletrônicos/Áudio/Vídeo, Celulares e Informática (2026-11-27).
- **Lista do ML do cliente** (`clients.ml_list_name`, campo em "Ofertas e filtros"):
  - Os produtos da lista da conta do cliente (Favoritos → listas; ex.: "Lista Nazaré Ranch", tipo AFFILIATE) entram na fila **mesmo sem desconto**.
  - **Até 2 por ciclo** (`LIST_PER_CYCLE` em `cycle.ts`), os com desconto primeiro, respeitando o cooldown. O resto do orçamento é das ofertas normais.
  - Leitura em `src/mercadolivre/lists.ts`:
    - `myaccount…/bookmarks/list` traz `"lists":[{id,name}]`;
    - `…/bookmarks/wishlist/hub/detail/<id>?page=N` traz os itens, 32 por página, no mesmo formato **polycards** da vitrine (`parseCard`).
  - Itens sem preço (pausados/esgotados) são ignorados. Tag `list:<clientId>`. O resultado da última leitura fica em `ml_list_items/_synced_at/_error` (painel).
  - Cliente 2: "Lista Nazaré Ranch", 43 de 51 disponíveis em 2026-11-21.
  - Obs.: dentro de `page.evaluate` usar string de JS puro (o tsx injeta `__name` em funções nomeadas e quebra).
- `npm run collect:vps -- --dry-run` roda um ciclo sem gerar links e sem publicar.

## Envio no WhatsApp (`src/whatsapp/`)

- Baileys `7.0.0-rc14`. O número entra como **aparelho conectado**: o chip precisa estar ativo num celular com WhatsApp, e o celular precisa abrir o app pelo menos a cada ~14 dias.
- **Versão do WhatsApp Web (incidente 2026-12-01):** a versão anunciada vem de `fetchLatestWaWebVersion` (o próprio web.whatsapp.com), com reserva no repositório do Baileys. A do repositório ficou velha e, após um restart, **todas as conexões caíram com 405 (Connection Failure)** e o QR não aparecia. Um 405 limpa o cache da versão. Se voltar a dar 405 em todos os chips, a causa é essa.
- Credenciais em `secrets/wa/<chipId>/`. Pareamento pelo painel, por QR ou código, com janela de 3 min.
- **Por chip** (`number-worker.ts`): consome `wa.send.<id>` com prefetch 1. Antes de enviar, confere:
  - conectado;
  - cliente ativo e não pausado;
  - horário `send_hour_from`–`send_hour_to`;
  - `daily_limit` por chip;
  - pelo menos 1 grupo ligado;
  - ritmo (`delay_min_sec`–`delay_max_sec`).
- **Envio:** "digitando…", foto + legenda (só texto se a foto falhar), 15–45 s entre grupos.
- **Nunca segura uma mensagem sem ack por mais de 15 min** (o RabbitMQ derruba o canal com 30 min). Reentrega não duplica, por causa de `wa_sends`.
- Oferta `skipped`/`expired` é descartada. Oferta mais velha que `max_offer_age_min` expira.
- Com vários chips, cada um envia para os próprios grupos.
- Grupo "só admins" sem o bot admin é pulado.
- O sender reconcilia chips novos e removidos, faz heartbeat a cada 30 s e sincroniza os grupos a cada 30 min ou pelo botão.
- **Número do Cliente 1:** chip ativado em 2026-11-13, **sem aquecimento**. O usuário desligou o envio em 2026-11-13 para aquecer o número manualmente. Recomendado: 1–2 semanas de uso normal, depois religar com volume baixo (10–20/dia) e subir aos poucos.

## Cupons de desconto COM CÓDIGO (opcional por cliente) — desde 2026-11-24

- **Ativação:** pelo cliente, em "Ofertas e filtros → Cupons de desconto": liga e escolhe a frequência (30 min a 6 h; padrão 1 h). Colunas `clients.coupons_enabled` / `coupon_interval_min`.
- **Fonte: Promobit** (`promobit.com.br/cupons/loja/mercado-livre/`). Os dados vêm prontos em `__NEXT_DATA__ → props.pageProps.serverCoupons.coupons`: `couponCode`, `couponDiscountShort`, `couponDiscountOn`, `couponInstructions`, `couponUntil`, `couponPublished`, `couponStatusName`, `couponUrl`. São ~40 por vez.
  - Filtros: só `APPROVED`, `storeSlug=mercado-livre`, ainda válidos, e sem códigos de parceiros (PROMOBIT, MELIUZ, PELANDO…).
  - `couponUrl` (`/Redirect/cupom/<id>`) é o **link de afiliado do Promobit** e cai no perfil deles no ML (`/social/promobit`), **sem os produtos do cupom**. **Não seguir.**
- **Pelando** tem o mesmo conteúdo, mas **bloqueia IP de datacenter (Cloudflare 403)**. **Não contornar.** Cuponomia e Méliuz abrem e servem de alternativa se o Promobit falhar.
- **Por que não os cupons da página do ML (`/cupons`):** são de "Aplicar", **personalizados por conta**, sem código. Quem está no grupo não via o cupom para aplicar (removidos na migração 006).
- **Itens de cada cupom:** a fonte não diz quais produtos aceitam o código.
  - `coupons/categories.ts` converte o **tema** do cupom (texto + código: "Pet Shop", "Itens de Limpeza", AUTOMELI, TECHHOME…) em categorias do ML.
  - O coletor busca essas categorias na vitrine (até 5 por ciclo) e, por cliente, escolhe as 3 melhores ofertas da categoria (`rankCandidates`) com o link de afiliado **do cliente** (`coupon_products`, 24 h).
  - Cupom genérico ("produtos selecionados") fica **sem itens**.
  - Na mensagem, os itens vêm como "Ofertas da categoria (o desconto vale nos itens participantes)".
- **Validação no ML (migração 008):** o Promobit continua listando códigos **esgotados**. Em 27/11, durante a Black Friday, só 4 de 25 valiam.
  - A cada ciclo o coletor testa os códigos em `POST /cupons/api/input-code {coupon_input_code}` (x-csrf-token da página `/cupons`). As respostas são: success "Pronto! Você já adicionou seu cupom." / "O cupom esgotou" / "Confira se o cupom está correto" / "O cupom não está disponível".
  - Só códigos `ml_status='valid'` checados nos últimos 90 min são reservados e postados.
  - **Efeito colateral:** o código válido fica adicionado à conta usada (autorizado pelo usuário).
  - **Limite do ML:** muitas tentativas seguidas numa conta → **HTTP 403** por um tempo (aconteceu na conta 1 em 27/11). O teste vai devagar (2–3,5 s), testa no máximo 15 por ciclo, em 403 recarrega e tenta 1 vez, e **reveza entre as contas** (`refreshCouponCodes`). O que sobra fica para o próximo ciclo.
  - "Este cupom já foi adicionado, mas ainda pode ser usado" = válido.
  - A resposta traz o `campaignId`. Com ele, os **itens do cupom vêm da busca real da campanha** (`_Container_<id>?coupon_campaign_id=<id>`), e o tema/categoria vira só reserva.
- **Cupons diferentes por cliente** (migração 007, `coupon_claims`):
  - Cada código fica reservado para **um** cliente por 24 h.
  - Parte justa = códigos válidos ÷ clientes com cupons ligados (máx. 10). Prefere os códigos do tema do cliente (categorias dele × `couponCategories`).
  - A reserva é feita pelo coletor (`claimCodesForClient`, com advisory lock, um cliente por vez). O sender só posta códigos reservados para o cliente.
- **Sender (`couponTick`, a cada 30 s):** quando passa o intervalo do chip, manda **UMA mensagem de texto com até 10 códigos** que o cliente não recebeu nas últimas 12 h, cada um com condições, validade e itens. Sem códigos novos, pula. Respeita pausa e horário.
- Formato em `formatCouponDigest` (`offers/format.ts`): "Digite o código no carrinho, no campo 'cupom de desconto'".
- A página de produtos de um cupom do ML (`lista.mercadolivre.com.br/_Container_<id>?coupon_campaign_id=<id>`) funciona sem ativar, mas não é usada no modelo atual.

## Envio manual ("Enviar produto agora")

- **Onde:** na visão geral de cada cliente, para o admin **e para o dono do cliente** (só nos próprios grupos; liberado em 2026-11-30). Cola-se o link de um produto do ML: produto, anúncio, `/up/` ou compartilhamento com `matt_tool` de outra conta.
- **O que acontece:**
  1. O processo `web` abre um Chromium (um envio por vez), lê título/foto/preço da página do produto (`item-page.ts`: og:title/og:image + bloco de preço; foto convertida para JPG) e gera o link **na conta do cliente**.
  2. Grava a oferta (`source='manual'`) e manda `send_now` via NOTIFY para cada chip online do cliente com grupo ligado.
- **No sender:** `NumberWorker.sendNow` envia **na hora, fora da fila**, ignorando ritmo, horário e pausa. Depois empurra o próximo envio da fila para manter o intervalo mínimo.
- **Links curtos** (meli.la) **não caem no produto**: redirecionam para a página de afiliado de quem gerou (`/social/<etiqueta>?ref=…`), que mostra o produto compartilhado como **primeiro card**. `resolveShortLink` pega esse primeiro link de produto.

## Deploy e operação

- `npm run deploy`: typecheck, testes, rsync para `/opt/bot-mercadolivre`, `docker compose up -d --build --remove-orphans`. As migrações rodam sozinhas.
- `npm run logs:vps` mostra os logs.
- **Backup antes de mudança grande:** `pg_dump -Fc` + tar da pasta com `secrets/` em `/root/bot-mercadolivre-backups/<nome>/`. O de antes do multi-cliente fica no caminho indicado em `/root/bot-mercadolivre-backups/LATEST`.
- **Mudanças arriscadas:** testar antes em staging: clone do banco (`bot_staging`) + imagem separada + web em `127.0.0.1:8090`, **sem** o sender, para não disputar a conexão do chip. Foi assim na migração multi-cliente.
- `.env` só com infraestrutura (ver `.env.example`). `PANEL_USER`/`PANEL_PASSWORD` são do painel antigo e não são mais usados.

## Site do DESCONTAÇO (catálogo público) — desde 2026-12-02

- Projeto separado: `/Users/shiro/orca/projects/descontaco-site` → VPS `/opt/descontaco-site` (`npm run deploy` lá).
- Containers próprios (`descontaco-site`): app Hono+TS (127.0.0.1:8095, 220 MB), Postgres 17 (160 MB) e Redis 7.4 (só cache, 48 MB, sem persistência).
- **Lê o banco do bot** pela rede `bot-mercadolivre_default` com o role **`site_ro`** (só `SELECT` em `offers`, `products` e `product_tags`; máx. 3 conexões). Ofertas `sent` do cliente 1 a cada 5 min. **Mudou o esquema dessas tabelas? Conferir `src/sync.ts` do site.**
- **Domínio próprio: https://usedescontaco.shop** (Hostinger; vhost nginx `usedescontaco`, HTTPS via certbot, `www` → domínio). No vhost do bot, `location ^~ /descontaco` só redireciona (301) para o domínio: **`bot.primeauto.solutions` é só o painel de admin.** Backups do vhost do bot em `/root/bot-mercadolivre-backups/nginx-bot-mercadolivre.*.bak`.

## VPS

- **IP**: `187.127.38.71`
- **Chave SSH (pública)** usada para acessar a VPS **somente quando o usuário solicitar**:
  ```
  ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAOsGpclaM6XqM1jmXmMQpP9xH43oVXcyJX+NNZio+MG github-actions@vps
  ```
- **Acesso que funciona:** `ssh root@187.127.38.71`, com a chave local `~/.ssh/id_ed25519`. A chave `github-actions@vps` acima não está nesta máquina; provavelmente é a usada pelo CI.
- **Não acessar a VPS por iniciativa própria.** Só quando for pedido.

### Estado da VPS (levantado em 2026-11-09)
- Debian 13, x86_64, **2 vCPU, 7.8 GB de RAM (só ~1.7 GB livres)**, 73 GB de disco livres.
- **Servidor compartilhado com outros projetos:** servidor Minecraft (Java, ~3 GB de RAM), `api-pryma` (API + worker + Postgres em Docker), `iptv-front`, MariaDB, Redis, nginx com sites `dmveiculos.cloud` e `*.primeauto.solutions`. **Não mexer em nada disso.**
- Docker 29 + Compose v5. Nginx + certbot no host (portas 80/443). UFW inativo.
- **RabbitMQ não está instalado.** Subir no nosso `docker-compose`, com limite de memória.
- **Memória é a restrição principal.** Usar `mem_limit` em todos os serviços e evitar mais de um Chromium aberto ao mesmo tempo. O `ml-login` usa ~570 MB com o navegador aberto e ~60 MB parado.

### ⚠️ INCIDENTE 2026-11-11 18:39 UTC — OOM derrubou o Minecraft
- Rodar um ciclo do coletor (Chromium) com Postgres + RabbitMQ + ml-login já no ar esgotou a RAM do host. **O kernel matou o `java` do `minecraft.service`** (~3,5 GB). O systemd o reiniciou.
- Causa: a VPS **não tem swap**; havia ~850 MB livres; o `mem_limit` dos containers **não impede OOM do host** quando a soma excede a RAM livre.
- **Correção aplicada (autorizada pelo usuário):**
  - swapfile de **4 GB** em `/swapfile`, persistido no `/etc/fstab`;
  - `vm.swappiness=10` em `/etc/sysctl.d/99-swap.conf`, para o swap só ser usado sob pressão.
- Mesmo assim: checar `free -m` antes de subir algo que abra navegador e manter só **um** Chromium por vez. O Minecraft tem `-Xmx3G` (RSS ~3,5 GB).
- Médio prazo, recomendado ao usuário: **VPS separada para o bot** quando entrar em produção.

### Sites desativados a pedido do usuário (2026-11-11), para liberar RAM ("não vamos mexer neles por agora")
- **primeauto.solutions** e **integra.primeauto.solutions** estão fora do ar:
  - links removidos de `sites-enabled` (configs intactas em `sites-available`);
  - site `offline-primeauto-integra` responde 503 com os certificados de cada um.
- Workers `primeauto-worker` do supervisor parados, com `autostart=false`.
- Cron `schedule:run` do primeauto comentado. Backup do crontab em `/root/bot-mercadolivre-backups/`.
- **staging.primeauto.solutions continua no ar** (é o site `default`). PHP-FPM, MariaDB e Redis seguem rodando, porque o staging usa.
- **Para reativar:**
  1. Remover `sites-enabled/offline-primeauto-integra` e recriar os links `primeauto` e `integra`.
  2. `nginx -t && systemctl reload nginx`.
  3. Voltar `autostart=true` e rodar `supervisorctl update`.
  4. Descomentar o cron.
- Economia real: pequena (~50–300 MB). Os maiores consumidores são Minecraft (~3,5 GB), `warp-svc` (~830 MB) e `api-pryma` uvicorn (~720 MB).

### Deploy deste projeto
- Pasta: `/opt/bot-mercadolivre` (enviada via `rsync`, sem `node_modules`, `.git`, `secrets` e `.env`).
- `.env` criado na própria VPS, com `LOGIN_LINK_SECRET` gerado lá (chmod 600).
- Comandos: `cd /opt/bot-mercadolivre && docker compose up -d --build`.
- `ml-login` escuta só em `127.0.0.1:8080` e é publicado em **https://bot.primeauto.solutions**:
  - site nginx próprio em `/etc/nginx/sites-available/bot-mercadolivre`, com proxy + WebSocket;
  - certificado via `certbot --nginx`, com renovação automática;
  - `PUBLIC_URL` já configurado no `.env`.
- **Gerar link de login para o dono da conta (a partir do Mac):** `npm run ml:link:vps`.
- Nunca editar os arquivos nginx dos outros sites. Sempre rodar `nginx -t` antes de `systemctl reload nginx`.
- Observação: `curl` para `127.0.0.1:80` com Host header cai em outro serviço. Testar sempre pelo domínio público.
