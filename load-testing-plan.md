# Plano de Testes de Carga — SyncFlow (Nossa Inscrição)

> Tipo: **WEB + BACKEND** · Modo: PLANEJAMENTO (nenhum script/código escrito) · Agentes: `backend-specialist` + `performance-optimizer` · Skills: `performance-profiling`, `api-patterns`, `testing-patterns`
> Alvos informados: API `https://nossa-inscricao-api.vercel.app/` · Front `https://www.nossainscricao.com.br/`

## 1. Objetivo

Descobrir **quantos usuários simultâneos o ambiente aguenta** no fluxo crítico **inscrição → pagamento → confirmação → comprovante**, em degraus **parametrizáveis** (100 → 500 → 1.000 → …), e **qual componente quebra primeiro**.

Perguntas que o teste responde:

1. Até quantos usuários simultâneos a API mantém p95 aceitável e erro < 1%?
2. Quanto tempo uma inscrição leva do clique até `CONFIRMED` (inclui fila BullMQ + Asaas)?
3. O sistema **vende vaga a mais** (overselling) sob concorrência?
4. Qual elo satura primeiro: Vercel, Supabase, Upstash, Worker (Render), Asaas, Clerk ou Resend?

---

## 2. Ferramenta recomendada

### Escolha principal: **Apache JMeter** (com `.jmx` gerado para você)

| Critério | JMeter |
|---|---|
| Sem scripts JS | ✅ Plano declarativo (GUI/XML): samplers HTTP, extratores, timers. Zero código de teste |
| Parametrização | ✅ `-Jusers=500 -Jramp=60 -Jhold=300 -Jevent_id=...` via linha de comando, sem editar o plano |
| Degraus 100/500/1000… | ✅ Mesmo `.jmx`, só muda `-Jusers` (ou *Concurrency Thread Group* para rampas) |
| Fluxo multi-etapa | ✅ Transaction Controller + extração de JSON (`registrationId`) + loop de polling |
| Dados por usuário | ✅ *CSV Data Set Config* (token/usuário por VU) |
| Escala | ✅ Modo distribuído (controller + N geradores) ou **Azure Load Testing / BlazeMeter / OctoPerf**, que rodam o mesmo `.jmx` na nuvem com IPs variados |
| Relatório | ✅ Dashboard HTML nativo (percentis, throughput, erros) + *Backend Listener* → InfluxDB/Grafana ao vivo |
| Custo | ✅ Open source |

### Complementos (cada um para um papel)

| Ferramenta | Papel |
|---|---|
| **Lighthouse CI / WebPageTest** | Core Web Vitals do front *enquanto* a carga roda (1 navegador real medindo a experiência) |
| **Playwright (já existe smoke no projeto)** | 5–10 navegadores reais no degrau de 500 para validar o fluxo de UI de ponta a ponta |
| **Painéis**: Vercel Observability, Supabase, Upstash, Render, Bull Board | Observar o lado servidor (ver §7) |

### Alternativas consideradas

| Ferramenta | Por que não é a principal |
|---|---|
| **k6 / Artillery** | Ótimas, mas cenário é escrito em JS/YAML-código — você pediu para fugir disso |
| **Locust** | UI web excelente (campo "usuários" + "spawn rate"), mas cenário é Python |
| **Gatling** | Cenário em código (Scala/Java/Kotlin) |
| **Vegeta / wrk / hey / ab** | Só martelam 1 endpoint; não fazem fluxo com login/polling |

> Se a prioridade for uma **interface web com slider de usuários ao vivo**, Locust é a melhor alternativa. Para *"parâmetro na linha de comando, sem código, relatório pronto, escala na nuvem"*, JMeter vence.

---

## 3. ⚠️ Pré-requisitos e bloqueios (achados no código)

| # | Achado | Impacto no teste | Ação |
|---|---|---|---|
| **B1** | **Não testar em produção.** Asaas de produção gera cobrança real; Resend envia e-mails reais; banco de produção é poluído; Vercel só permite teste *volumétrico* em plano Enterprise e bloqueia IPs de testes não coordenados | Teste invalidado ou prejuízo real | Criar **ambiente `staging`** espelho: projeto Vercel (API+Web) + Supabase + Upstash + **Clerk dev instance** + **Asaas sandbox** (`ASAAS_ENVIRONMENT=sandbox`) + Worker próprio no Render + Resend isolado |
| **B2** | `RateLimitGuard` global: **60 req/min por IP por rota** (`coupons/validate` 15/min, `verificar` 20/min), em **memória por instância** | Geradores de carga (1 IP) levam **429** logo; em serverless o limite é por *lambda* (não protege de verdade) | Adicionar variável de ambiente (ex.: `RATE_LIMIT_ENABLED=false`) **só no staging**. **Nunca** usar `NODE_ENV=test` para contornar: isso ativa o bypass `x-user-id` do `ClerkAuthGuard` (falha de autenticação total). Rodar 1 cenário dedicado **com** o limite ligado para validar o 429 |
| **B3** | Auth = Clerk JWT por request (`verifyToken`); sessão expira em ~60 s | Precisa de **token por usuário virtual** | Criar N usuários no Clerk dev + **JWT template `loadtest`** (validade 1–2 h) e gerar CSV `userId,token` (ver §5). Validar no smoke test que `verifyToken` aceita o token do template |
| **B4** | 1ª inscrição de um usuário novo chama `clerkClient.users.getUser` (Backend API do Clerk: **100 req/10s em dev, 1.000/10s em prod**). Falha → API devolve **503** | 1.000 usuários "novos" simultâneos estouram o limite do Clerk dev e distorcem o resultado | Rodar **2 variantes**: (a) usuários **pré-semeados** no banco (mede a API) e (b) usuários **frios** em volume reduzido (mede a dependência do Clerk — risco real de dia de abertura de vendas) |
| **B5** | Confirmação de PIX depende do **webhook Asaas** (`/api/webhooks/asaas`, header `asaas-access-token`); `gatewayPaymentId` fica oculto p/ não-admin | O teste não "paga" sozinho | Usar um **usuário ADMIN de teste**: lê `gatewayPaymentId` em `GET /registrations/:id` (admin recebe o campo) e dispara o webhook `PAYMENT_RECEIVED` com o token do staging. Alternativa: simulação de pagamento do sandbox Asaas (limitada, validar) |
| **B6** | Inscrição única por usuário/evento (cada VU precisa de usuário distinto) | Reutilizar usuário = erro de duplicidade | Nº de usuários ≥ pico de VUs × iterações; ou vários eventos |
| **B7** | `DATABASE_URL` usa pooler (`pgbouncer=true`) **sem `connection_limit`**; Supabase em **us-west-2** | Cada lambda abre pool próprio → risco de esgotar conexões; latência alta Brasil→US | Registrar como hipótese a validar; checar região da Vercel/Render vs Supabase |
| **B8** | Quotas: Asaas **25.000 req/12 h** e 50 GETs simultâneos; Resend (plano free é baixo); Upstash (BullMQ gera muitos comandos); Clerk dev | Teste pode ser cortado no meio | Conferir planos antes. Usar endereços de teste do Resend (ex.: `delivered@resend.dev`) ou stub de e-mail no staging |
| **B9** | Login/cadastro do Clerk (`sign-in`, `sign-up`) é infraestrutura do Clerk | Carga ali viola termos do fornecedor | **Fora do escopo**: o teste parte de usuário já autenticado |

---

## 4. Cenários

Cada cenário é um **Transaction Controller** no `.jmx`, com peso configurável por parâmetro.

| ID | Cenário | Fluxo | Alvo principal |
|---|---|---|---|
| **S1** | **Navegação (front)** | `GET /`, `/eventos`, `/inscricao/{eventId}` (SSR, consulta Prisma direto) + assets | Front/Vercel + banco |
| **S2** | **Inscrição PIX (fluxo crítico)** | (opc.) `POST /api/coupons/validate` → `POST /api/registrations` (PIX) → **polling** `GET /api/registrations/{id}` a cada 2 s (igual ao front) até aparecer `pixQrCode` → webhook simulado `PAYMENT_RECEIVED` → polling até `CONFIRMED` → `GET /api/registrations/{id}/receipt` (PDF) | Tudo |
| **S3** | **Inscrição Cartão** | `POST /api/registrations` com `CREDIT_CARD` (tokenização **síncrona** no Asaas, dentro da request) → polling | API + Asaas. **Volume baixo** (≤ 10% do mix) |
| **S4** | **Evento gratuito** | Inscrição direto para `CONFIRMED`, sem Asaas | Isola API + Worker de registro |
| **S5** | **Corrida de vagas** | Evento com **50 vagas**, 500 VUs no mesmo instante | **Correção**: exatamente 50 `CONFIRMED`, 0 overselling, demais com erro "vagas esgotadas" |
| **S6** | **Rajada de webhooks** | Muitos `PAYMENT_RECEIVED` simultâneos + reentregas (idempotência) | Fila `webhook` + geração de PDF no worker |
| **S7** | **Rate limit ligado** | Mesmo usuário/IP excedendo limite | Valida 429 + `Retry-After` |
| **S8** | **Comprovante em massa** | 500 VUs baixando PDF de inscrições já confirmadas (`/api/registrations/{id}/receipt`; opc. via front com cookie `__session`) | CPU/memória do `pdfkit`+`qrcode` na função |

**Mix sugerido do degrau (padrão):** S2 70% · S4 10% · S3 5% · S1 15% (navegação), com S5–S8 em rodadas próprias.

---

## 5. Dados de teste (preparação única)

| Item | Detalhe |
|---|---|
| Usuários | 2.000+ no Clerk dev + espelhados em `User` no staging (pré-semeados) e um lote "frio" (só no Clerk) |
| Tokens | CSV `userId,token` gerado 1× via Clerk Backend API (sessão + token do template `loadtest`, validade 1–2 h) |
| Admin de teste | 1 usuário `ADMIN` com token (usado só p/ ler `gatewayPaymentId`) |
| Eventos (PUBLISHED, categorias/lotes abertos) | `LOAD-HOT` (5.000 vagas, pago) · `LOAD-FREE` (gratuito) · `LOAD-RACE` (50 vagas) · `LOAD-KIT` (com kit/tamanhos) |
| Reset entre rodadas | Rotina SQL: apagar `Registration/Payment` do tenant de teste, repor `availableSlots/totalSlots/soldQuantity`, **esvaziar filas BullMQ** |
| Dados | CPF/telefone sintéticos válidos para o sandbox Asaas |

---

## 6. Parâmetros e matriz de execução

### Parâmetros do plano (todos via `-J`, sem editar o arquivo)

| Parâmetro | Exemplo | Significado |
|---|---|---|
| `users` | `500` | VUs simultâneos no platô |
| `ramp` | `60` | Segundos para subir até `users` |
| `hold` | `300` | Segundos no platô |
| `base_api` / `base_web` | URLs | Alvo (staging) |
| `event_id` / `category_id` | ids | Evento/categoria do cenário |
| `mix_pix` / `mix_free` / `mix_card` / `mix_browse` | `70/10/5/15` | Pesos dos cenários |
| `think_time_ms` | `1500` | Pausa entre passos (humano) |
| `poll_ms` / `poll_max` | `2000` / `60` | Polling igual ao do front |
| `tokens_csv` | `tokens.csv` | Credenciais por VU |

Exemplo de execução (linha de comando, plano inalterado):

```bash
jmeter -n -t syncflow-load.jmx -Jusers=500 -Jramp=60 -Jhold=300 \
       -Jbase_api=https://<staging-api> -l results-500.jtl -e -o report-500/
```

### Degraus

| Fase | Usuários | Rampa | Platô | Objetivo | Critério de passagem |
|---|---|---|---|---|---|
| **0 – Smoke** | 5 | 10 s | 2 min | Validar fluxo, tokens, webhook simulado, reset | 0 erros |
| **1 – Baseline** | 100 | 60 s | 5 min | Linha de base de latência | SLOs da §8 |
| **2 – Carga** | 500 | 120 s | 10 min | Carga esperada de abertura de vendas | SLOs da §8 |
| **3 – Carga alta** | 1.000 | 180 s | 10 min | Pico | SLOs ou ponto de degradação identificado |
| **4 – Stress** | 2.000 → 5.000 (+500 por degrau de 3 min) | — | até quebrar | Achar o **ponto de ruptura** e o modo de falha | Falha **graciosa** (429/503 controlados, sem perda de dados) |
| **5 – Spike** | 0 → 1.000 em 10 s | 10 s | 3 min | Abertura de vendas "às 10h em ponto" | Recuperação < 2 min |
| **6 – Soak** | 20–30% do pico | 5 min | 60–120 min | Vazamento de conexão/memória, crescimento de fila | Sem degradação progressiva |

> Regras de operação: 1 variável por vez · rodar cada degrau **2×** (descartar o 1º por cold start) · **resetar dados e filas** entre rodadas · anotar hora de início/fim para correlacionar com os painéis.

---

## 7. Observabilidade (o que olhar durante cada rodada)

| Camada | Onde | Métricas |
|---|---|---|
| Cliente | Dashboard JMeter / Grafana | RPS, p50/p95/p99, % erro por endpoint, 429/5xx |
| API (Vercel) | Vercel Observability + Logs | Duração, **cold start**, 5xx, concorrência de funções, timeouts |
| Banco | Supabase Reports + `pg_stat_statements` | Conexões ativas vs limite, CPU, queries lentas, **locks** (`FOR UPDATE` em event/category/batch) |
| Fila/Redis | Upstash + Bull Board | Comandos/s, latência, **jobs waiting/active/failed** por fila (`registration`, `payment`, `webhook`, `email`), idade do job mais antigo |
| Worker | Render Metrics | CPU, memória (PDF), reinícios |
| Terceiros | Painéis Asaas / Clerk / Resend | 429, cota consumida, falhas de envio |

---

## 8. SLOs propostos (ajustar com o negócio)

| Métrica | Alvo (≤ 500 VUs) | Limite aceitável (≤ 1.000 VUs) |
|---|---|---|
| `POST /registrations` p95 | < 1,5 s | < 3 s |
| `GET /registrations/:id` p95 | < 500 ms | < 1 s |
| Receipt PDF p95 | < 3 s | < 6 s |
| Páginas do front (TTFB p95) | < 800 ms | < 1,5 s |
| **Tempo até `CONFIRMED`** (POST → CONFIRMED, após webhook) p95 | < 30 s | < 90 s |
| Taxa de erro (5xx + timeouts) | < 1% | < 2% |
| Overselling | **0** | **0** |
| Jobs perdidos / em `failed` definitivo | **0** | **0** |

---

## 9. Hipóteses de gargalo (derivadas da leitura do código — validar com o teste)

| # | Hipótese | Evidência no código | Como confirmar |
|---|---|---|---|
| H1 | **Worker de pagamento é o teto de vazão**: concorrência 5 × ~4 chamadas Asaas sequenciais (`findCustomer`, `createCustomer`, `createPayment`, `getPixQrCode`) ≈ 2–3 pagamentos/s → **1.000 inscrições levam ~6–7 min** só para gerar o PIX | `packages/workers/src/index.ts` (`concurrency: 5`), `payment.processor.ts` | Idade do job mais antigo na fila `payment`; tempo até `pixQrCode` |
| H2 | **Contenção de linha quente**: `registration` worker (concorrência 10) trava `Event/Category/Batch` com `FOR UPDATE` → serializa quando todos disputam o mesmo evento | `registration.processor.ts` | Locks no Postgres; tempo da fila `registration` no S5 |
| H3 | **Esgotamento de conexões**: Prisma por lambda sem `connection_limit` + pgbouncer | `DATABASE_URL` | Conexões no Supabase vs limite; erros `P2024`/timeout |
| H4 | **Polling storm**: 1.000 usuários × 1 req/2 s = ~500 RPS em `GET /registrations/:id` (2 queries cada) | `RegistrationForm.tsx` (`setTimeout 2000`) | RPS por endpoint; custo no banco |
| H5 | **Clerk `getUser` no 1º cadastro** limita usuários novos simultâneos (503) | `registrations.service.ts` L80–114 | Variante "usuários frios" (B4) |
| H6 | **Latência cross-region**: Supabase us-west-2 × Vercel/Render × usuários no Brasil; `POST` faz ~6–8 queries sequenciais | `registrations.service.ts` | Decompor duração da função; comparar regiões |
| H7 | **Webhook + PDF no worker** (CPU/memória do `pdfkit`) com concorrência 5 | `webhook.processor.ts` | S6; CPU/RAM do Render |
| H8 | **Upstash**: BullMQ consome muitos comandos; cota/latência | `workers/src/index.ts` | Painel Upstash por rodada |
| H9 | **Cold start do NestJS na Vercel** infla p99 nos primeiros segundos do spike | API serverless | S5 Spike; separar 1º minuto na análise |

---

## 10. Plano de execução (etapas)

| Etapa | Entrega | Responsável sugerido |
|---|---|---|
| **E1** | Provisionar **staging** isolado (B1) + variável de rate limit (B2) | DevOps / backend |
| **E2** | Semear usuários, JWT template, CSV de tokens, eventos e rotina de reset (§5) | Backend |
| **E3** | Construir `syncflow-load.jmx` parametrizado (cenários S1–S8) + extração de `registrationId`/`gatewayPaymentId` | QA / performance |
| **E4** | Dashboards de observabilidade (§7) + Backend Listener → Grafana | DevOps |
| **E5** | Fase 0 (smoke) e Fase 1 (baseline) | QA |
| **E6** | Fases 2–3 (500/1.000), análise, 1 correção por vez, reteste | Time |
| **E7** | Fases 4–6 (stress, spike, soak) | Time |
| **E8** | Relatório final: capacidade comprovada, gargalos, recomendações e SLOs definitivos | QA |

### Critério de conclusão

- [ ] Smoke passou com 0 erros e confirmou o fluxo completo até o PDF
- [ ] Degraus 100/500/1.000 executados 2× com relatório HTML arquivado
- [ ] Ponto de ruptura e modo de falha documentados
- [ ] Overselling = 0 e nenhum job perdido
- [ ] Gargalos H1–H9 confirmados ou descartados com evidência
- [ ] Capacidade máxima segura registrada (ex.: "suporta N inscrições simultâneas com p95 X")

---

## 11. Decisões confirmadas (dezembro/2026)

| Tema | Decisão |
|---|---|
| Ambiente | **DEV atual** (`nossa-inscricao-api.vercel.app` + front). Produção ainda não existe → não há risco para clientes, mas há risco de poluir o DEV |
| Planos | Vercel **Free (Hobby)** · Supabase **Free** · Upstash **pay-as-you-go** · Resend **Free** · Clerk **Free (só DEV)** · Workers no **Railway** (plano mais básico) · Asaas sandbox |
| Meta de negócio | **~500 inscritos simultâneos** |
| Gerador de carga | **Máquina local** (JMeter) |

### Degraus ajustados à meta de 500

| Fase | VUs | Observação |
|---|---|---|
| 0 – Smoke | 5 | valida fluxo completo |
| 1 – Baseline | 50 → 100 | |
| 2 – Carga | 250 | metade da meta |
| 3 – **Meta** | **500** | critério de aceite do projeto |
| 4 – Margem | 750 → 1.000 | só para saber a folga (1,5–2× a meta) |
| 5 – Spike | 0 → 500 em 10 s | abertura de vendas |
| 6 – Soak | 100 por 60 min | só se o 500 passar |

Um notebook roda 500–1.000 VUs de JMeter (heap ≥ 4 GB, rede estável). Acima disso, usar nuvem.

## 12. Riscos novos por causa do ambiente escolhido (free tiers + DEV)

| # | Risco | Detalhe | Mitigação |
|---|---|---|---|
| **R1** 🔴 | **Possível Asaas de PRODUÇÃO no DEV** | `syncflow/.env.prod` tem `ASAAS_ENVIRONMENT` **duas vezes** (`sandbox` e `production`). Se o valor errado estiver na Vercel/Railway, o teste cria cobranças reais | **Antes de qualquer teste**, conferir `ASAAS_ENVIRONMENT=sandbox` e a `ASAAS_API_KEY` (sandbox) nas variáveis da Vercel **e** do Railway. Não rodar sem essa confirmação |
| **R2** 🔴 | **Resend Free ≈ 100 e-mails/dia** (e limite de ~2 req/s) | Cada inscrição gera até 2 e-mails (PIX pendente + confirmação com PDF). 500 inscrições ≈ 1.000 e-mails → falhas, retentativas e fila poluída | Modo de teste no worker que **não envia e-mail** (ex.: `EMAIL_DISABLED=true` no Railway durante o teste), ou domínio de teste; reativar depois |
| **R3** 🟠 | **Vercel Hobby** (uso não comercial) e proteção anti-DDoS | Tráfego de um único IP residencial pode ser **desafiado/bloqueado**; regras de bypass de firewall exigem plano pago. Resultado seria 403/429 da Vercel, não da sua API | Subir a carga devagar (rampas longas); se bloquear, upgrade **temporário** para Pro (1 mês) + regra de bypass para o seu IP |
| **R4** 🟠 | **Resultado do free tier não prova capacidade de produção** | Limites de conexão do Supabase Free, cold start e quotas da Vercel Hobby vão aparecer antes do código | Tratar o teste como **baseline do DEV**. Repetir a fase 3 (500) quando a infra de produção (Vercel Pro, Supabase pago) existir |
| **R5** 🟠 | **Supabase Free**: limite de conexões/clientes do pooler, CPU compartilhada e pausa por inatividade | Pode ser o primeiro gargalo (H3) | Acordar o projeto antes; monitorar conexões; documentar o limite como achado |
| **R6** 🟡 | **Clerk DEV**: Backend API 100 req/10 s e limite de usuários da instância dev | Criar 500+ usuários e tokens leva alguns minutos; `getUser` para usuários frios (B4) estoura fácil | Gerar usuários/tokens com antecedência e em ritmo controlado; priorizar usuários **pré-semeados** no banco; confirmar limite de usuários do dev |
| **R7** 🟡 | **Upstash pay-as-you-go**: custo por comando | BullMQ é "falador"; 500 inscrições + retentativas geram muitos comandos | Definir teto de gasto no Upstash e conferir o consumo após cada rodada (custo esperado baixo, mas medir) |
| **R8** 🟡 | **DEV compartilhado**: o worker do Railway e o banco atendem outros testes seus | Fila e dados misturados | Usar tenant/eventos exclusivos `LOAD-*`, avisar o time e pausar o uso do DEV durante o teste |
| **R9** 🟡 | `RateLimitGuard` bloqueia o gerador de carga (B2) | 60 req/min/IP | Flag de ambiente **só no DEV** durante o teste (nunca `NODE_ENV=test`) |

### Mudanças mínimas necessárias no código/infra (pedem sua autorização)

1. `RATE_LIMIT_ENABLED=false` lido pelo `RateLimitGuard` (padrão = ligado).
2. `EMAIL_DISABLED=true` lido pelo `email.processor` do worker (padrão = envia).
3. (Opcional) `connection_limit` na `DATABASE_URL` do Prisma, se o teste mostrar esgotamento de conexões.
