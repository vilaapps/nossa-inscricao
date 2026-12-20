# SyncFlow — Testes de Carga com Apache JMeter (Docker)

Plano declarativo [syncflow-load.jmx](syncflow-load.jmx) (Apache JMeter 5.6.3), 100% parametrizável via propriedades `-J` ou arquivo `data/env.properties` (ignorado pelo git).

## Cenários disponíveis no plano

| Thread Group | Parâmetro de usuários | O que testa |
|---|---|---|
| `TG1_Inscricao_PIX_Completa` | `-Jusers=N -Jramp=S` | Fluxo completo: `POST /api/registrations` (PIX) → polling até `pixQrCode` → leitura `gatewayPaymentId` (admin) → `POST /api/webhooks/asaas` (`PAYMENT_RECEIVED`) → polling até `CONFIRMED` → `GET /receipt` (PDF) → `GET /verificar/:code` |
| `TG2_Inscricao_Gratuita_Completa` | `-Jusers=0 -Jusers_free=N -Jramp_free=S` | Mesmo fluxo sem passar pelo Asaas (isola API + Postgres + BullMQ + Worker + PDF) |
| `TG3_Corrida_De_Vagas` | `-Jusers=0 -Jusers_race=N -Jramp_race=5` | Disparo simultâneo (barreira) disputando evento de 50 vagas para provar 0 overselling |
| `TG4_Comprovante_PDF_Em_Massa` | `-Jusers=0 -Jusers_receipt=N -Jramp_receipt=S` | Download concorrente de PDF (`pdfkit` + `qrcode`) |

## Como executar (exemplos)

Com `data/env.properties` e `data/tokens.csv` preparados:

```bash
# Smoke (5 usuários no fluxo PIX completo)
docker run --rm --user "$(id -u):$(id -g)" -v "$(pwd)/load-tests:/work" -w /work \
  -e JVM_ARGS="-Xms512m -Xmx2g -Djava.net.preferIPv4Stack=true -Djava.util.prefs.userRoot=/tmp" \
  alpine/jmeter -n -t syncflow-load.jmx -q data/env.properties \
  -Jusers=5 -Jramp=5 \
  -l reports/smoke-5.jtl -e -o reports/smoke-5-html

# 100 usuários simultâneos (PIX completo com Webhook REAL disparado pelo Asaas Sandbox)
docker run --rm --user "$(id -u):$(id -g)" -v "$(pwd)/load-tests:/work" -w /work \
  -e HOME=/tmp -e JVM_ARGS="-Xms1g -Xmx4g -Djava.net.preferIPv4Stack=true -Djava.util.prefs.userRoot=/tmp -Duser.home=/tmp" \
  alpine/jmeter -n -t syncflow-load.jmx -q data/env.properties \
  -Jpayment_mode=asaas_sandbox -Jusers=100 -Jramp=30 -Jpoll_max=90 \
  -l reports/pix-100-asaas.jtl -e -o reports/pix-100-asaas-html

# 100 usuários simultâneos (PIX completo — webhook direto)
docker run --rm --user "$(id -u):$(id -g)" -v "$(pwd)/load-tests:/work" -w /work \
  -e HOME=/tmp -e JVM_ARGS="-Xms1g -Xmx4g -Djava.net.preferIPv4Stack=true -Djava.util.prefs.userRoot=/tmp -Duser.home=/tmp" \
  alpine/jmeter -n -t syncflow-load.jmx -q data/env.properties \
  -Jusers=100 -Jramp=60 \
  -l reports/load-100.jtl -e -o reports/load-100-html

# 500 usuários simultâneos (PIX completo)
docker run --rm --user "$(id -u):$(id -g)" -v "$(pwd)/load-tests:/work" -w /work \
  -e JVM_ARGS="-Xms1g -Xmx4g -Djava.net.preferIPv4Stack=true -Djava.util.prefs.userRoot=/tmp" \
  alpine/jmeter -n -t syncflow-load.jmx -q data/env.properties \
  -Jusers=500 -Jramp=120 \
  -l reports/load-500.jtl -e -o reports/load-500-html

# 500 usuários simultâneos (Evento gratuito — isola Asaas)
docker run --rm --user "$(id -u):$(id -g)" -v "$(pwd)/load-tests:/work" -w /work \
  -e JVM_ARGS="-Xms1g -Xmx4g -Djava.net.preferIPv4Stack=true -Djava.util.prefs.userRoot=/tmp" \
  alpine/jmeter -n -t syncflow-load.jmx -q data/env.properties \
  -Jusers=0 -Jusers_free=500 -Jramp_free=60 \
  -l reports/free-500.jtl -e -o reports/free-500-html

# Corrida de vagas (200 usuários simultâneos para 50 vagas)
docker run --rm --user "$(id -u):$(id -g)" -v "$(pwd)/load-tests:/work" -w /work \
  -e JVM_ARGS="-Xms1g -Xmx4g -Djava.net.preferIPv4Stack=true -Djava.util.prefs.userRoot=/tmp" \
  alpine/jmeter -n -t syncflow-load.jmx -q data/env.properties \
  -Jusers=0 -Jusers_race=200 -Jramp_race=5 \
  -l reports/race-200.jtl -e -o reports/race-200-html
```

O dashboard HTML completo é gerado em `load-tests/reports/<rodada>-html/index.html`.
