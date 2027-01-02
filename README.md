# ⚡ Pingtron

**Monitoramento de uptime** — uma recriação melhorada do [UptimeRobot](https://uptimerobot.com), rodando **100% na Cloudflare (plano free)**: Workers + D1 + Cron Triggers + Static Assets. Sem servidor, sem Docker, sem banco para administrar.

> Nasceu a partir do projeto legado `uptime-saas` (FastAPI + Postgres + Redis, ver `docs/ARCHITECTURE.md` para o overview e o mapeamento completo). O legado continua intocado em `C:\projetos\uptime-saas`; o Pingtron é um repositório novo.

**🟢 No ar:** https://pingtron.henrique-sampaio.workers.dev (Worker + D1 `pingtron` + crons de 1 min, deploy v0.1.0)

## O que já funciona (v0.1 — MVP)

| Área | Recursos |
|---|---|
| **Tipos de monitor** | 🌐 HTTP(s) (método, headers, body, status esperado configurável, redirects) · 🔤 Keyword (contém/não-contém, case-sensitive opcional) · 🔌 TCP/porta (`cloudflare:sockets`) · DNS (via DoH `cloudflare-dns.com`) · 💓 Heartbeat/push (jobs e cron) · Expiração de domínio (RDAP) e de certificado SSL (CertSpotter) |
| **Agendamento** | Cron Trigger **a cada minuto**; intervalo por monitor de 1 min a 1 dia (padrão 5 min, igual ao free do UptimeRobot) |
| **Alertas** | Slack, Discord, Telegram, **webhook genérico** (POST JSON p/ n8n/Zapier/seu sistema), email via Cloudflare Email Service. Threshold de falhas configurável, alertas em transições (down/recovery) com retry agendado e log de entregas; **alerta de lentidão** (resposta acima do limite configurado, edge-triggered) e **lembrete de queda persistente** (re-alerta a cada N min enquanto fora do ar) |
| **Status page** | Pública por projeto em grade compacta (4–5 cards/linha): uptime 30d, timeline 24h (288 blocos de 5 min), SLA mensal, incidentes recentes. Token rotacionável. **Modo TV** (`/status/:token/tv`) pra telão de NOC, com refresh de 15s (Esc volta ao normal) |
| **Histórico** | Checks com retenção de 90 dias (limpeza diária), stats 1–365d, timeline, incidentes com duração/downtime. **Relatório SLA** em CSV por monitor/projeto (até 90d) + resumo semanal por email |
| **Manutenção** | Janelas por projeto ou monitor — pula checks, sem alerta falso |
| **Contas** | Email/senha (PBKDF2-SHA256), JWT 15 min + refresh rotativo em cookie HttpOnly (com reuse-detection), **API key pessoal** (`ptk_…`) para integrações, confirmação de email (token 7d; bloqueio de login opcional via `REQUIRE_EMAIL_VERIFICATION=1`), reset de senha, troca de senha e exclusão de conta |
| **Quotas (plano Pingtron free = paridade UptimeRobot free)** | 50 monitores/conta (configurável), intervalo mínimo 60s |
| **Frontend** | SPA (Vite + TS vanilla, zero deps de UI) servida como Static Asset do próprio Worker; dashboard, detalhe com gráfico, projetos, settings |

## Limites honestos da plataforma (por que não é 1:1)

Detalhado em `docs/ARCHITECTURE.md`. Resumo:

- **Ping (ICMP) é impossível** em Workers (sem raw sockets). O monitor TCP/porta cobre "host responde na porta X".
- **TCP tem pegadinhas da plataforma** (verificado em produção): o proxy de sockets da Cloudflare bloqueia conexões para **IPs da própria Cloudflare** (ex.: `1.1.1.1`) e falha em hosts de HTTP através do proxy CF (ex.: `example.com:443` diz "consider using fetch instead"). Para alvos comuns não-CF funciona (ex.: `dns.google:853` → ok). Para portas web (80/443) de sites atrás da Cloudflare, prefira o monitor HTTP.
- **SSL/domain expiry**: domínio via RDAP (servidor autoritativo por TLD, com fallback); SSL via CertSpotter (API externa de Certificate Transparency) — tolerante a falha: se a API externa cair, o estado anterior é mantido. O `fetch` não expõe o certificado, daí a dependência externa.
- **Free da Cloudflare**: 100k requests/dia, **10 ms de CPU/invocação**, 50 subrequests/invocação, 6 conexões simultâneas, 5 cron triggers/conta, D1 com 5M leituras e 100k escritas/dia. O código foi desenhado para isso (teto de 40 checks/run, concorrência 5, checks em lote).
- **Localização única**: o cron roda num PoP só (sem multi-location como no UptimeRobot pago).

## Rodar localmente

Pré-requisitos: Node 20+.

```bash
npm install
cp .dev.vars.example .dev.vars   # segredos locais (dev only)
npm run db:migrate:local         # D1 local (Miniflare/SQLite)
npm run build                    # build do frontend -> dist/
npm run dev:worker               # Worker em http://localhost:8787 (API + SPA)
```

Opcional (hot-reload do frontend): `npm run dev` (Vite :5173, proxy `/api` → :8787).

Testar o cron localmente (o trigger não roda sozinho em dev):

```bash
curl "http://localhost:8787/cdn-cgi/local/scheduled?cron=*+*+*+*+*"
```

Smoke test completo (auth, CRUD, check-now, heartbeat, status pública, SPA):

```bash
npm run smoke                                   # contra :8787
node scripts/smoke.mjs --base-url https://pingtron.…workers.dev --monitor-url https://example.com
```

Testes unitários (auth/JWT/API key, checks HTTP/keyword/DNS mockados, guarda SSRF):

```bash
npm test
npm run typecheck
```

## Deploy na Cloudflare (free)

```bash
npx wrangler login
npx wrangler d1 create pingtron          # copie o database_id para wrangler.toml
npm run db:migrate:remote
npx wrangler secret put JWT_SECRET       # segredo aleatório longo (nunca commitar)
# opcionais:
npx wrangler secret put TELEGRAM_BOT_TOKEN
npm run deploy                           # build + wrangler deploy
```

E-mail (transporte atual temporário — Resend): crie uma conta no [Resend](https://resend.com) e rode `npx wrangler secret put RESEND_API_KEY`. Com a chave presente, reset/confirmação e alertas de email saem via Resend; sem domínio verificado no Resend, o remetente é `onboarding@resend.dev`, que **só entrega para o email da própria conta Resend** (suficiente pra uso próprio/teste). Sem chave nem binding, os envios degradam pra log.

> **TODO (próxima versão — troca de provedor):** quando houver domínio próprio, (1) verificar o domínio no Resend (ou habilitar o Email Sending da Cloudflare numa zona), (2) apontar `EMAIL_FROM` (var no `wrangler.toml`) pra um endereço desse domínio, (3) remover o fallback `onboarding@resend.dev` de `src/mail.ts` (marcado com `TODO(futuro — troca de provedor)`). O binding `send_email` já está no `wrangler.toml` como alternativa.

## Operação (produção)

**Backup do D1** (manual, recomendado mensal — único ponto de estado do produto):

```bash
npx wrangler d1 export pingtron --remote --output=backup-$(date +%F).sql
```

Restore: crie um banco D1 novo, aplique-o como `pingtron` no `wrangler.toml` (ou execute o SQL exportado sobre um banco vazio via `npx wrangler d1 execute pingtron --remote --file=backup.sql` em ambiente descartável primeiro). Teste o restore num banco descartável antes de confiar nele.

**Rollback de deploy**: `npx wrangler rollback` volta à versão anterior do Worker (código; o schema D1 não volta — migrations são forward-only, por isso toda migration 0006+ é aditiva/nullable ou rebuild com cópia de dados).

**Incidente de segurança/dados (LGPD art. 48)**: (1) contenha — rotacione o `JWT_SECRET` (`wrangler secret put JWT_SECRET` invalida sessões) e revogue a API key afetada; (2) preserve evidências — exporte logs com `npx wrangler tail` para arquivo e tire um backup do D1 antes de corrigir; (3) avalie o escopo (quais contas/dados, quando, vetor provável); (4) comunique a ANPD e os titulares afetados **sem demora injustificada** (prazo regulamentar: 3 dias úteis) pelo canal de privacidade; (5) registre a linha do tempo e as ações neste README (data, escopo, correção). Página pública: `/privacidade`.

**Health/observabilidade**: `GET /api/v1/health`; logs em tempo real com `npx wrangler tail` (observability ligado no `wrangler.toml`); erros do cron aparecem como invocações `scheduled` com erro.

**Variáveis/secrets** (`wrangler secret put NAME` para secrets; `[vars]` no `wrangler.toml` para o resto):

| Nome | Obrigatório | Uso |
|---|---|---|
| `JWT_SECRET` | sim | Assinatura de JWT + derivação da chave do TOTP. Sem ele a API falha fechada. |
| `GOOGLE_CLIENT_ID/SECRET`, `GITHUB_CLIENT_ID/SECRET` | não | Login social; sem eles os endpoints respondem 503. |
| `TELEGRAM_BOT_TOKEN` | não | Canal Telegram (secret). |
| `EMAIL_FROM` | não | Remetente (domínio verificado no provedor). Com Resend e remetente placeholder, usa `onboarding@resend.dev` (só entrega pro dono da conta Resend). |
| `RESEND_API_KEY` | não | Chave do Resend (secret) — transporte de email atual, temporário até haver domínio próprio. |
| `REQUIRE_EMAIL_VERIFICATION` | não | `"1"` bloqueia login de contas não verificadas. |
| `ALLOWED_ORIGINS` | não | Origens extras liberadas no CORS (mesma origem sempre liberada). |
| `PASSWORD_PBKDF2_ITERATIONS` | não | Custo do hash de senha (default 100k, rehash transparente no login). |
| `CHECK_RETENTION_DAYS` | não | Retenção de checks (default 90). |
| `MAX_MONITORS_PER_USER` | não | Quota por conta (default 50). |

**Limites do free pra acompanhar**: 100k requests/dia e 100k writes/dia no D1 dominam o custo — com 50 monitores/conta a 5 min são ~14k checks/dia; o cron processa no máx. 40 checks/min somando todas as contas (intervalo de 60s sustenta ~40 monitores no total, 5 min sustenta ~200).

## Login social (Google/GitHub)

Opcional: sem credenciais, os botões sociais respondem 503 (“não configurado”) e nada quebra.

- **Google**: Google Cloud Console → APIs e serviços → Credenciais → ID do cliente OAuth (tipo “Aplicativo da Web”). Redirect URI autorizada: `https://SEU-WORKER/api/v1/auth/oauth/google/callback` (mais a versão `http://localhost:8787/...` pra dev local).
- **GitHub**: Settings → Developer settings → OAuth Apps → New OAuth App. Authorization callback URL: `https://SEU-WORKER/api/v1/auth/oauth/github/callback` (+ localhost pra dev).
- Configurar: `npx wrangler secret put GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` (e as mesmas chaves no `.dev.vars` local).

Fluxo: state assinado (JWT, 10 min) → code exchange → perfil; email verificado do provedor vincula à conta existente com o mesmo email ou cria conta nova. Vínculo/desvinculo e definir senha (contas só-sociais) em Configurações → Contas vinculadas.

## API (resumo)

Base `/api/v1`. Auth: `Authorization: Bearer <jwt>` **ou** `Authorization: Bearer ptk_…` (API key).

```
POST /auth/register | /auth/login | /auth/refresh | /auth/logout
POST /auth/password-reset/request|confirm · POST /auth/verify-email
GET  /me | POST /me/api-key/rotate | POST /me/resend-verification | POST /me/change-password | DELETE /me
GET  /me/usage
GET|POST /projects · PUT|DELETE /projects/:id
PUT  /projects/:id/status-page · POST /projects/:id/status-page/rotate-token
GET  /projects/:id/report.csv?days=30                      (relatório SLA)
GET|POST /monitors · GET|PUT|DELETE /monitors/:id
POST /monitors/:id/pause|resume|check-now
GET  /monitors/:id/checks|stats|timeline|incidents|incidents/summary|heartbeat-info
GET  /monitors/:id/alert-deliveries|report.csv?days=30
POST /monitors/:id/heartbeat/rotate-token                  (rotação do token de push)
GET|POST /maintenance · DELETE /maintenance/:id
GET  /public/projects/:token        (status page JSON)
GET  /public/monitors/:token
POST|GET /heartbeat/:token           (sem auth — token é o segredo)
GET  /health
```

Exemplo:

```bash
curl -X POST https://SEU-WORKER/api/v1/monitors \
  -H "Authorization: Bearer ptk_…" -H "Content-Type: application/json" \
  -d '{"name":"Meu site","type":"http","target":"https://example.com","interval_seconds":300}'
```

## Estrutura

```
src/            Worker (TS, sem framework)
  index.ts      router + fetch/scheduled handlers
  cron.ts       due checks, máquina de estados, incidentes, cleanup
  checks.ts     HTTP/keyword/TCP/DNS + guarda SSRF
  alerts.ts     Slack/Discord/Telegram/webhook/email
  auth.ts       PBKDF2, JWT, refresh rotativo, API keys
frontend/       SPA Vite (views públicas + app)
migrations/     schema D1
tests/          vitest (lógica de auth e checks)
scripts/smoke.mjs
docs/ARCHITECTURE.md
```

## Roadmap

- **Fase 2 (feita)**: domain expiry (RDAP) + SSL expiry (CertSpotter), alertas com retry/log, confirmação por email + reset de senha, relatório de SLA (CSV + resumo semanal), alerta de lentidão e lembrete de queda persistente, modo TV pra telões.
- **Fase 2 (pendente)**: status page com domínio customizado/branding.
- **Fase 3**: planos pagos (componentes de status page, integrações SMS/voz via provedor), billing, multi-região via fila/localizações do cron, "agent" para Ping ICMP multi-location.
