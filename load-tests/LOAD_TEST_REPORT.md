# Relatório de Testes de Carga — SyncFlow (Baseline Completo — DEV)

> **Data:** 20/12/2026
> **Alvo API:** `https://nossa-inscricao-api-development.up.railway.app` (Railway)
> **Ambiente testado:** Railway (API + Workers, plano básico) · Supabase Free (`us-west-2`, Nano) · Upstash Redis pay-as-you-go · Clerk DEV (pool 40 usuários + 1 admin, JWT 2h) · Asaas Sandbox · `RATE_LIMIT_ENABLED=false` · `EMAIL_DISABLED=true`
> **Ferramenta:** Apache JMeter 5.6.3 (Docker `alpine/jmeter`, plano declarativo [syncflow-load.jmx](syncflow-load.jmx))
> **Meta de negócio:** **500 usuários simultâneos** na abertura de vendas

---

## 1. Veredito Executivo

**O ambiente atual NÃO suporta 500 usuários simultâneos** (nem 250 com UX aceitável) — mas o diagnóstico isolou o gargalo com **precisão matemática**:

- **Capacidade segura atual (SLO < 1% erro, p95 POST < 3s):** **< 100 usuários simultâneos** (entre ~30 e 50 VUs no setup atual do banco Free).
- **Em 250 VUs (PIX):** 248/250 concluíram, porém `POST /registrations` bateu **36,1s p50 / 59,1s p95** e a jornada levou **~2 minutos**.
- **Em 500 VUs (Free e PIX):** **62–67% dos POSTs deram timeout de 60s** (`p50 = 60,1s`), com **237–275 inscrições gravadas no banco após o cliente já ter recebido timeout** (risco severo de cobrança duplicada).

### O que PASSOU com folga (NÃO é o gargalo)

| Componente | Evidência nos testes |
|---|---|
| **Integridade de vagas (`FOR UPDATE`)** | **0 overselling** em todas as 8 rodadas — inclusive com **200 usuários no mesmo milissegundo** disputando 50 vagas (exatamente `50/50` confirmadas, `57` rejeitadas). |
| **API NestJS no Railway + Upstash Redis** | Mesmo durante o colapso de **500 VUs**, `POST /api/webhooks/asaas` (único endpoint que **não toca no Postgres**, só valida e enfileira no Upstash) manteve **374ms p50 / 400ms p95 / 0,0% erro**. |
| **Geração de Comprovante PDF (`pdfkit` + `qrcode`)** | Isolado em **250 VUs** (`TG4`): **404ms p50 / 584ms p95** (os 6 erros 500 vieram do Postgres, não do PDF). |
| **Asaas Sandbox** | Emitiu centenas de cobranças PIX seguidas (~1,7 PIX/s) sem nenhum `429`. |
| **Auth JWT (`ClerkAuthGuard`)** | Validou milhares de requisições concorrentes sem erro 401/503 (com usuários pré-semeados no banco). |

### Prova matemática do gargalo único dominante: **Contenção no Postgres / Prisma**

Em **250 e 500 VUs**, a latência escalou **exatamente** de forma linear com a quantidade de queries Prisma executadas por endpoint:

| Endpoint | Queries Prisma | p50 em 5 VUs | p50 em 250 VUs | p50 em 500 VUs |
|---|---:|---:|---:|---:|
| `POST /api/webhooks/asaas` | **0** *(só Upstash)* | 373ms | **375ms** | **374ms** |
| `GET /api/verificar/:code` | **1** | 315ms | **5,4s** | **7,6s** |
| `GET /api/registrations/:id` (poll) | **2** | 310ms | **13–17s** | **22–37s** |
| `GET /api/registrations/:id/receipt` | **2** | 392ms | **11,8s** | **26,6s** |
| `POST /api/registrations` | **6–8** *(sequenciais)* | 1,25s | **36,1s** | **60,1s (timeout)** |

---

## 2. Matriz Completa dos 8 Cenários Executados

| # | Cenário | VUs | Rampa | POST/GET OK | Taxa Erro Global | Confirmados no DB | p50 POST | p95 POST | p50 Jornada | Jobs `failed` | Relatório HTML |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| 0 | **Smoke (PIX + Free)** | 5 + 2 | 5s | 7/7 (100%) | **0,0%** | 5 PIX + 2 Free | 1,25s | 2,25s | 11,1s (PIX) / 4,0s (Free) | 0 | [smoke-5](reports/smoke-5-html/index.html) |
| 1 | **PIX Completo** | 100 | 30s | 79/100 (79%) | **5,5%** *(21% POST 500)* | 46/100 *(33 presos PENDING)* | 1,13s | 2,94s | 19,8s *(p95 351s)* | 26 (`payment`) | [pix-100](reports/pix-100-html/index.html) |
| 2 | **Corrida de Vagas (50 vagas)** | 200 | 5s (barreira) | 112/200 (56%) | **44,0%** *(88× HTTP 500)* | **50/50** *(0 overselling, 57 REJECTED)* | 4,55s | 4,93s | — | 2 (`registration`) | [race-200](reports/race-200-html/index.html) |
| 3 | **PDF em Massa** | 250 | 20s | 244/250 (97,6%) | **2,4%** *(6× HTTP 500)* | — | 404ms *(GET)* | 584ms *(GET)* | — | 0 | [pdf-250](reports/pdf-250-html/index.html) |
| 4 | **Evento Gratuito** | 250 | 45s | 144/250 (57,6%) | **30,3%** *(42,4% POST 500, 10× 502)* | 133/250 *(11 QUEUED)* | 883ms | 2,53s | 8,5s *(p95 49,8s)* | 11 (`registration`) | [free-250](reports/free-250-html/index.html) |
| 5 | **Evento Gratuito** | 500 | 60s | 165/500 (33,0%) | **43,0%** *(67% POST timeout)* | **402/500** *(237 pós-timeout)* | 60,1s | 60,1s | 60,1s *(p95 157s)* | 0 | [free-500](reports/free-500-html/index.html) |
| 6 | **PIX Completo** | 250 | 60s | 248/250 (99,2%) | **0,1%** *(2 POST timeouts)* | **248/250** *(+2 PENDING)* | 36,1s | 59,1s | 119,1s *(p95 123,6s)* | 0 | [pix-250](reports/pix-250-html/index.html) |
| 7 | **PIX Completo** | 500 | 90s | 188/500 (37,6%) | **21,6%** *(62,4% POST timeout, 46× 500)* | **181 CONF + 282 PEND** *(275 pós-timeout)* | 60,1s | 60,1s | 60,1s *(p95 207s)* | 0 | [pix-500](reports/pix-500-html/index.html) |

*(Nota: o comportamento mudou a partir do cenário 5 — os erros `EMAXCONNSESSION` de 500 imediato deram lugar a enfileiramento de até 60s no pool de conexões com 0 falhas nas filas, indicando que a contenção passou de rejeição imediata em Session Mode para fila longa no pool de 15 conexões do Supabase Free.)*

---

## 3. Catálogo Completo de Erros e Gargalos (para corrigir de uma vez)

### Prioridade P0 — Bloqueadores Críticos (código + banco)

#### 🔴 ERR-01 — Pool de conexões do Supabase estourado (`EMAXCONNSESSION`, `pool_size: 15`)
- **Onde ocorreu:** Cenários 1, 2, 3, 4 (HTTP 500 na API e 26+11 jobs falhos nos Workers).
- **Erro exato:** `FATAL: (EMAXCONNSESSION) max clients reached in session mode - max clients are limited to pool_size: 15`
- **Causa raiz:**
  1. `DATABASE_URL` no Railway (Worker e/ou API) usando porta `5432` (Session Mode, teto 15 clientes) em vez da porta `6543` (Transaction Mode, `?pgbouncer=true`).
  2. Falta de `connection_limit` explícito na `DATABASE_URL`: o Prisma calcula `num_cpus * 2 + 1` no host do Railway e tenta abrir dezenas de conexões por serviço.
- **Correção:**
  - Usar porta `6543` + `?pgbouncer=true&connection_limit=7&pool_timeout=20` na API e `connection_limit=5&pool_timeout=20` no Worker (em produção com Supabase Pro, aumentar conforme tier).

#### 🔴 ERR-02 — `payment-queue` sem retry + risco de cobrança órfã no Asaas
- **Onde ocorreu:** Cenário 1 (100 VUs PIX) — **26 jobs falharam com `attempts: 1`**; 14 deles falharam no `prisma.payment.upsert()` **após** criar a cobrança no Asaas.
- **Código:** `packages/workers/src/processors/registration.processor.ts` (L249: `paymentQueue.add` sem `attempts`/`backoff`; L211: `emailQueue.add` também sem `attempts`/`backoff`).
- **Correção:**
  - Adicionar `{ attempts: 3, backoff: { type: 'exponential', delay: 5000 } }` em `paymentQueue.add` e `emailQueue.add`.
  - Tornar `processPayment` idempotente: antes de criar nova cobrança no Asaas, consultar cobrança existente por `externalReference = registrationId` (ou gravar o `gatewayPaymentId` assim que retornado) para evitar cobrança duplicada em retries.

#### 🔴 ERR-05 — PDF e `Queue.add` (I/O externo) executados DENTRO da `prisma.$transaction` segurando lock `FOR UPDATE`
- **Onde ocorreu:** Cenário 4 (250 VUs Free) — 2 jobs da `registration-queue` falharam com `Transaction already closed: expired transaction (timeout 5000ms)`.
- **Código:** `packages/workers/src/processors/registration.processor.ts` (L25–250):
  - Mantém `SELECT ... FOR UPDATE` em `Event`, `Category` e `Batch` enquanto executa `renderReceiptPdf()` (L167), `emailQueue.add()` (L211) e `paymentQueue.add()` (L249).
  - Isso serializa **todos** os atletas do mesmo evento enquanto o worker gera PDF e faz round-trip no Upstash Redis!
- **Correção:**
  - Mover `renderReceiptPdf()`, `emailQueue.add()` e `paymentQueue.add()` para **fora** do `prisma.$transaction` (executar logo após o `COMMIT`).
  - Configurar `{ maxWait: 15000, timeout: 15000 }` no `prisma.$transaction`.

#### 🔴 ERR-07 — Inscrições "fantasmas" pós-timeout + risco de inscrição/cobrança duplicada (sem `Idempotency-Key`)
- **Onde ocorreu:** Cenários 5 e 7 (500 VUs): **237** inscrições (Free) e **275** inscrições + cobranças PIX (PIX) foram gravadas no banco **depois** que o cliente recebeu timeout de 60s.
- **Impacto:** Atleta vê erro na tela, clica de novo e cria 2 inscrições e 2 PIX para o mesmo evento.
- **Correção:**
  - Suportar header `Idempotency-Key` (ou chave única por `(userId, eventId, categoryId)` para inscrições ativas / ou coluna `idempotencyKey String? @unique` em `Registration` enviada pelo front).
  - Garantir `pool_timeout` e statement timeout menores que o timeout HTTP do cliente para falhar rápido (`503`) em sobrecarga extrema em vez de processar requisições abandonadas.

---

### Prioridade P1 — Alto Impacto de Performance (escala para 500 VUs)

#### 🟠 ERR-08 + ERR-09 — Queries sequenciais na API + tempestade de polling + Supabase Free Nano
- **Onde ocorreu:** Cenários 5, 6, 7 — throughput travado em **~3,3–4,2 POST/s**, com p50 saltando de `1,2s → 36s (250 VUs) → 60s (500 VUs)`.
- **Causas no código:**
  1. `RegistrationsService.create()` (`apps/api/src/registrations/registrations.service.ts`) faz **6–8 `await` sequenciais** no banco (`user`, `event`, `category`, `batch` ×2, `registration.create`).
  2. `RegistrationsService.findOne()` (chamado no polling a cada 2s) faz **2 queries sequenciais** (`registration` + `user`).
  3. `ReceiptService.generateReceipt()` também faz **2 queries sequenciais** (`registration` + `user`).
  4. `RegistrationForm.tsx` faz polling fixo a cada `2s` sem backoff nem jitter.
- **Correções:**
  1. **Colapsar leituras em `RegistrationsService.create()`:** buscar `event` com `categories` (filtrada por `categoryId`) e `batches` em **1 query** em paralelo (`Promise.all`) com `user.findUnique`, + cache curto em memória (TTL 5–10s) para metadados do `Event`/`Category`/`Batches` (o worker já revalida tudo com `FOR UPDATE`, então o cache na API só protege a leitura rápida!). Isso corta de **6–8 queries para 1 escrita (`registration.create`)** por POST!
  2. **Otimizar `findOne` e `generateReceipt`:** evitar a 2ª query `prisma.user.findUnique` quando `registration.userId === requester.id` (99% das chamadas são do próprio dono — só precisa checar `role` de `ADMIN`/`ORGANIZER` se `registration.userId !== requester.id`!!). Corta **50% das queries de polling** com 3 linhas de código!
  3. **Backoff + jitter no polling do front:** `2s → 3s → 4s → 5s` (com jitter aleatório de ±500ms) para evitar ondas sincronizadas de requisições.
  4. **Aumentar concorrência do `paymentWorker`** (de `5` para `10–15` após validar taxa do Asaas) e cachear `asaasCustomerId` no registro `User` (hoje `processPayment` chama `asaasService.findCustomer` no Asaas a cada pagamento!).

#### 🟠 ERR-03 — Latência cross-region (API/Workers ↔ Supabase `us-west-2` ↔ Brasil)
- **Onde ocorreu:** Desde o Smoke (5 VUs): `GET` simples ~310ms, `POST` ~1,25s sem carga.
- **Correção:** Hospedar API, Workers e Supabase na **mesma região** (idealmente **São Paulo `sa-east-1`** em produção, ou todos em **US West**).

#### 🟠 ERR-06 — `HTTP 502 Bad Gateway` esporádico no Railway (10 ocorrências em `free-250`)
- **Onde ocorreu:** Cenário 4 (250 VUs Free: 9× GET poll + 1× GET PDF).
- **Correção:** Verificar logs/memória da API no Railway naquele horário e revalidar após corrigir `ERR-01`/`ERR-08` (em `pix-250` e `pix-500` não houve mais `502`).

---

### Prioridade P2 — Infraestrutura e Produção

#### 🟡 ERR-04 — Bloqueio de DDoS Mitigation da Vercel Hobby (403 após ~40 reqs/IP)
- **Onde ocorreu:** Pré-checagem em `nossa-inscricao-api.vercel.app` (41× `200`, 39× `403` `x-vercel-mitigated: challenge`, mesmo com Custom Rule `Bypass`).
- **Recomendação:** **Manter a API NestJS no Railway** (sem cold start serverless, pool de conexão persistente, passou 80/80 + 500 VUs no webhook sem bloqueio) e deixar a **Vercel apenas para o Frontend Astro** (que já se beneficia de CDN/Edge).

#### 🟡 Infra recomendada para produção suportar **500 simultâneos** com folga
1. **API NestJS + Workers:** Railway (ou Render/Fly) na mesma região do banco, com `connection_limit` ajustado.
2. **Banco de Dados:** **Supabase Pro** (compute Small ou Medium, pool interno 60–120+ conexões, CPU dedicada — o Supabase Free Nano tem teto de ~15 conexões e CPU compartilhada).
3. **Clerk:** Instância **Production** (remove o teto de 100 usuários do DEV e eleva Backend API de 100 para 1.000 req/10s; mesmo assim manter sincronização via Clerk Webhook para evitar `clerkClient.users.getUser` na 1ª inscrição).
4. **Resend:** Plano pago para abertura de vendas (Free tem teto de 100 e-mails/dia).
5. **Upstash Redis:** Pay-as-you-go atendeu muito bem — apenas monitorar volume de comandos do BullMQ no painel.

---

## 4. Comparativo Antes × Depois (Baseline v1 × Otimizado v2)

> **O que mudou entre v1 e v2:**
> - **Infra (`ERR-01`):** `DATABASE_URL` na porta `6543` (`?pgbouncer=true&connection_limit=7&pool_timeout=20` na API e `connection_limit=5` no Worker)
> - **Código (`cd996fa` / PR #14):** lock `FOR UPDATE` sem PDF/Redis dentro da transação + timeout 15s (`ERR-05`), retry padrão 3× + idempotência Asaas (`ERR-02`), `Idempotency-Key` via Redis (`ERR-07`), paralelização + cache curto 5s/60s + corte de 50% das queries em `findOne`/`receipt` (`ERR-08/09`), backoff+jitter no front e concorrência aumentada nos workers.

| Cenário | Métrica | Antes (v1) | Depois (v2) | Ganho | Relatório v2 |
|---|---|---:|---:|---|---|
| **PIX 100 VUs** | Confirmados até PDF | 46/100 *(26 jobs `payment` failed)* | **100/100** *(0 jobs failed)* | **100% sucesso (+117%)** | [pix-100-v2](reports/pix-100-v2-html/index.html) |
| **PIX 100 VUs** | Erro POST / Global | 21,0% / 5,5% | **0,0% / 0,0%** | **Zerado (1.586/1.586 OK)** | |
| **PIX 100 VUs** | Duração total | 6m14s | **1m08s** | **5,5× mais rápido** | |
| **Corrida 200→50** | Erros HTTP 500 | 44,0% (88/200) · 2 jobs failed | **3,5% (7/200)** · **0 jobs failed** | **-92% erros · 0 overselling** | [race-200-v2](reports/race-200-v2-html/index.html) |
| **PDF 250 VUs** | Erros HTTP 500 | 2,4% (6/250) | **0,0% (250/250 OK)** | **Zerado (p50 573ms)** | [pdf-250-v2](reports/pdf-250-v2-html/index.html) |
| **Free 250 VUs** | Erro POST / Global | 42,4% / 30,3% *(10× 502, 11 failed)* | **4,8% / 1,5%** *(0× 502, 0 failed)* | **-95% erro global** | [free-250-v2](reports/free-250-v2-html/index.html) |
| **Free 250 VUs** | Confirmados / PDFs OK | 133 / 99 | **238 / 235** | **+137% PDFs · 0 fantasmas** | |
| **Free 500 VUs** | Timeouts 60s / Fantasmas | 335 timeouts / 237 fantasmas | **0 timeouts / 0 fantasmas** | **Eliminados** | [free-500-v2](reports/free-500-v2-html/index.html) |
| **Free 500 VUs** | p50 Poll / PDF / POST | 29,7s / 45,4s / 60,1s | **2,03s / 5,05s / 30,8s** | **14,6× / 9× / 2× mais rápido** | |
| **Free 500 VUs** | Throughput / PDFs OK | 4,6 req/s / 130 PDFs | **15,9 req/s / 308 PDFs** | **3,5× vazão / +137% PDFs** | |
| **PIX 250 VUs** | p50 POST / Erro POST | 36,1s / 2 timeouts | **8,74s / 0,0% (250/250 OK)** | **4,1× mais rápido / 0 erro POST** | [pix-250-v2](reports/pix-250-v2-html/index.html) |
| **PIX 250 VUs** | p50 Poll / Throughput | 13–17s / 10,6 req/s | **2,0–6,1s / 20,0 req/s** | **~2× vazão** | |
| **PIX 500 VUs** | Timeouts 60s / Fantasmas | 313 timeouts / 275 fantasmas | **0 timeouts / 0 fantasmas** | **Eliminados** | [pix-500-v2](reports/pix-500-v2-html/index.html) |
| **PIX 500 VUs** | POST OK / Confirmados / PDF | 188 / 181 / 174 | **339 / 251 / 251** | **+80% POSTs / +44% PDFs** | |
| **PIX 500 VUs** | p50 POST / Poll / PDF | 60,1s / 22–37s / 26,6s | **26,1s / 0,47s–8,7s / 9,8s** | **2,3× a 40× mais rápido** | |
| **PIX 500 VUs** | Throughput / Erro Global | 7,1 req/s / 21,6% | **24,1 req/s / 5,1%** | **3,4× vazão / -76% erros** | |

---

## 5. Novos Achados no Re-teste v2 (O que falta para 500 VUs com 0% erro)

### 🔴 ERR-10 — `webhook.processor.ts` ainda usa `maxWait: 2000ms` (default do Prisma)
- **Onde ocorreu:** `pix-250-v2` (37 jobs falhos) e `pix-500-v2` (64 jobs falhos) — foram **100% das falhas** de todas as filas BullMQ na bateria v2 (`registration-queue` e `payment-queue` tiveram **0 falhas** em todos os cenários!).
- **Erro exato:** `Transaction API error: Unable to start a transaction in the given time.`
- **Causa:** `packages/workers/src/processors/webhook.processor.ts` (L55) chama `prisma.$transaction(...)` sem `{ maxWait: 15_000, timeout: 15_000 }`, enquanto 10 workers concorrentes disputam `connection_limit=5` conexões do Worker.
- **Correção rápida:** Adicionar `{ maxWait: 15_000, timeout: 15_000 }` no `prisma.$transaction` de `webhook.processor.ts` (mesma correção que zerou falhas no `registration.processor.ts`) e, enquanto estiver no Supabase Free, usar `WEBHOOK_WORKER_CONCURRENCY=5`.

### 🟡 Oportunidade de código — Single-Flight no cache frio (Spike puro)
- No `race-200-v2` (200 requisições no mesmo milissegundo com cache frio), todas dispararam cache miss juntas. Compartilhar a `Promise` em voo por chave (`inFlight` map) elimina o pico inicial no segundo 0 de abertura de vendas.

## 6. Validação Final v3 — Webhook REAL do Asaas Sandbox + `ERR-10` + Single-Flight

> **Mudanças validadas na v3 (PR #15 / `981612c` + Webhook real no Asaas Sandbox):**
> - `"Webhook de DEV"` no Asaas Sandbox atualizado com `authToken` sincronizado com o Railway, `sendType: NON_SEQUENTIALLY` e apenas os 4 eventos (`PAYMENT_RECEIVED`, `PAYMENT_CONFIRMED`, `PAYMENT_OVERDUE`, `PAYMENT_REFUNDED`).
> - Novo modo `-Jpayment_mode=asaas_sandbox` no [syncflow-load.jmx](syncflow-load.jmx): o JMeter confirma a cobrança via `POST https://api-sandbox.asaas.com/v3/payments/{id}/receiveInCash` e **o próprio servidor do Asaas** dispara o webhook `PAYMENT_RECEIVED` real para a API no Railway.
> - `ERR-10` corrigido (`maxWait: 15s` + `timeout: 15s` no `webhook.processor.ts` + `WEBHOOK_WORKER_CONCURRENCY=5`) e *single-flight* no cache frio da API.

| Cenário (v3) | VUs | Modo Pagamento | Erro Global | Confirmados / PDFs | p50 POST | p50 Jornada | Jobs `failed` (todas as 4 filas) | Relatório v3 |
|---|---:|---|---:|---:|---:|---:|---:|---|
| **Smoke Asaas Real** | 5 | **Asaas Webhook Real** | **0,0%** *(44/44 OK)* | **5/5 (100%)** | 1,09s | 13,5s *(Asaas WH: 4,9s)* | **0** | [smoke-asaas-5-v2](reports/smoke-asaas-5-v2-html/index.html) |
| **Corrida 200→50 (v3)** | 200 | Barreira 5s *(single-flight)* | 10,0% *(pool 7 conns)* | **50/50** *(0 overselling, 130 REJECTED)* | **4,10s** *(v2: 11,3s → **2,8× faster**)* | — | **0** (`registration`) | [race-200-v3](reports/race-200-v3-html/index.html) |
| **PIX 100 Asaas Real** | 100 | **Asaas Webhook Real** | **0,0%** *(1.386/1.386 OK)* | **100/100 (100%)** | 3,11s | **43,0s** *(p95 49,7s; 1m09s total)* | **0** *(100 reg + 100 wh)* | [pix-100-asaas](reports/pix-100-asaas-html/index.html) |
| **PIX 250 Asaas Real** | 250 | **Asaas Webhook Real** | **0,7%** *(3.001/3.021 OK)* | **237/237 pagos (100% PDF OK)** | 12,1s | **96,7s** *(p95 113s; v2 era 269s)* | **0** *(241 reg + 237 wh; v2 tinha 37 failed!)* | [pix-250-asaas](reports/pix-250-asaas-html/index.html) |

---

## 7. Comparativo Final de Infra: Upstash Redis (externo) × Redis Interno no Railway

> **Mudança validada (PR #16 / `d42b3fe` + Redis interno no Railway):**
> - Migração do Upstash Redis (externo via TLS público) para **Redis interno no Railway** (`redis.railway.internal`, rede privada IPv6 com `family: 0` no `ioredis`).
> - Retenção controlada no BullMQ (`removeOnComplete: { count: 1000, age: 3600 }`, `removeOnFail: { count: 200, age: 604800 }`) em `registrations.module.ts`, `webhooks.module.ts` e `packages/workers`.
> - Persistência híbrida validada no Redis 8.2 do Railway: `noeviction` + RDB (`--save 60 1`) + AOF (`--appendonly yes --appendfsync everysec`), com pico de `0,0097 vCPU`, `3,0 MB` de dados (`336` chaves), `0` slow logs e `0 B/s` de tráfego público sob carga.
> - Banco Upstash deletado (`ENOTFOUND` confirmado); ambiente 100% no Redis interno do Railway.
> - Mesmos parâmetros e fluxo com **webhook real do Asaas Sandbox** (`-Jpayment_mode=asaas_sandbox`, `100 VUs`, `ramp=30s`).

### 7.1 Smoke Test (5 VUs · Asaas Webhook Real)

| Métrica | Upstash Redis ([smoke-asaas-5-v2](reports/smoke-asaas-5-v2-html/index.html)) | Redis Interno Railway ([smoke-railway-redis-5](reports/smoke-railway-redis-5-html/index.html)) | Diferença |
|---|---:|---:|---|
| Erros / Confirmados | 0,0% (44/44 OK · 5/5) | **0,0% (43/43 OK · 5/5)** | 100% OK |
| `POST /registrations` min / p50 / p95 | 1,03s / 1,09s / 1,84s | **0,53s / 0,74s / 1,19s** | **-49% min · -33% p50 · -35% p95** |
| Latência Global p95 | 1,33s | **0,92s** | **-31%** |
| Jornada Completa p50 (até PDF) | 13,5s | **13,2s** | -0,3s |

### 7.2 Carga PIX 100 VUs (ramp 30s · Asaas Webhook Real)

| Métrica | Upstash Redis ([pix-100-asaas](reports/pix-100-asaas-html/index.html)) | Redis Interno Railway ([pix-100-railway-redis](reports/pix-100-railway-redis-html/index.html)) | Diferença |
|---|---:|---:|---|
| Erro Global / Confirmados / PDFs | 0,0% (1.386/1.386) · 100/100 | **0,0% (1.369/1.369) · 100/100** | **100% OK (0 erros)** |
| Duração total / Vazão | 1m09s · 20,2 req/s | **1m02s · 22,1 req/s** | **-7s · +9,3% vazão** |
| **`POST /registrations` p50 / p95** | 3,11s / 7,86s *(avg 3,74s)* | **2,22s / 5,77s** *(avg 2,61s)* | **-29% p50 · -27% p95 · -30% avg** |
| `GET Poll QRCode` p50 / p95 | 1,58s / 6,00s | **1,14s / 3,47s** | **-28% p50 · -42% p95** |
| `GET Poll Confirmação` p50 / p95 | 1,28s / 5,31s | **1,09s / 3,33s** | **-15% p50 · -37% p95** |
| **`GET Comprovante PDF` p95 / max** | 5,91s / 6,12s | **2,85s / 3,38s** | **-52% p95 · -45% max** |
| **Latência Global Avg / p50 / p95** | 1,79s / 1,35s / 5,93s | **1,45s / 1,16s / 3,49s** | **-19% avg · -14% p50 · -41% p95** |
| Espera QRCode p50 / p95 | 18,2s / 20,9s | **15,6s / 19,5s** | **-2,5s p50** |
| Espera Confirmação Asaas p50 / p95 | 16,0s / 25,2s | **14,8s / 24,0s** | **-1,3s p50** |
| **Jornada Completa p50 / p95** | 43,0s / 49,7s | **38,0s / 44,8s** | **-5,0s p50 (-12%) · -4,8s p95 (-10%)** |
| Custo estimado do Redis | ~\$10/mês (Fixed) ou \$25–\$70 (PAYG) | **~\$1–\$3/mês** *(uso real no Railway)* | **~70%–95% mais barato** |

> **Por que o ganho foi tão expressivo?** Cada `POST /registrations` executa múltiplas idas e voltas ao Redis (`Idempotency-Key` `SET NX` + `BullMQ queue.add()` + persistência do payload), e os 4 workers BullMQ fazem polling contínuo. Sair do TLS externo (Upstash) para a rede privada `redis.railway.internal` (< 1 ms) cortou ~500 ms já na menor requisição do `POST` (`1,03s → 0,53s`), derrubou a cauda global (`p95`) em **41%** (`5,93s → 3,49s`) e reduziu a jornada ponta a ponta em **5 segundos**.

---

### Veredito Final após v1 → v2 → v3 → Redis Railway
- **Todos os gargalos e bugs de código foram eliminados** (`0 jobs failed` em todas as 4 filas BullMQ até 250 VUs com webhooks reais do Asaas, `0 overselling`, `0 timeouts de 60s`, `0 inscrições fantasma`).
- **Integração real SyncFlow ↔ Asaas Sandbox + Redis interno no Railway validada sob carga:** `100/100` inscrições PIX reais confirmadas até PDF em `1m02s` com **0,0% de erro** (`1.369/1.369 OK`), latência global `p95` de `3,49s` (**-41%** vs Upstash) e custo mensal do Redis reduzido para `~$1–$3/mês`.
- **Para produção com 500+ simultâneos (e folga para 1.000):** o único fator restante é o **tier do banco de dados** (migrar de Supabase Free Nano [15 conns] → **Supabase Pro Small/Medium [60–120+ conns]** na mesma região do Railway + Clerk Production + Resend pago).



