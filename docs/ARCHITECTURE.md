# Pingtron — Arquitetura

## 1. Overview do projeto legado (`uptime-saas`)

O ponto de partida foi um backend Python (commit `Primeira versão do uptime funcionando` + WIP não-commitado em `C:\projetos\uptime-saas`):

| Componente legado | Implementação |
|---|---|
| Stack | FastAPI + SQLAlchemy + Postgres 15 + Redis (Docker Compose), Alembic, JWT com refresh token |
| Modelo de dados | `users` → `projects` (status page, `public_token`) → `monitors` → `check_logs` + `incidents` |
| Checks (`check_service.py`) | HTTP (`<400` = up), TCP (`asyncio.open_connection`), DNS (`getaddrinfo`), SSL (handshake + `notAfter`) |
| Worker (`monitor_worker.py`) | Loop infinito no startup: a cada 5s seleciona monitores vencidos pelo `interval` individual, executa em paralelo, processa resultado |
| Máquina de estados | 1ª falha → `is_down`, abre `Incident`, alerta; recuperação → resolve incidente + alerta com duração. Sem threshold de falhas |
| Alertas | Telegram (bot global), Slack e Discord por webhook no monitor |
| API | Auth, CRUD projetos/monitores, `/stats`, `/timeline`, `/incidents` (+summary), checks/logs, status pública HTML (Jinja) com timeline 24h em blocos de 5 min (288), SLA mensal por incidentes, uptime % |
| Testes | Pytest de integração contra API viva + smoke script |

**Problemas do legado que o Pingtron corrige por construção:**

1. **Infra sempre ligada**: Postgres+Redis+app 24/7 para fazer check de 5 em 5 min. Na Cloudflare isso é cron + D1, custo zero em idle.
2. **Worker acoplado ao processo web** (`asyncio.create_task` no startup do FastAPI): escalar/reiniciar a API matava o agendador; estado em memória (`_next_check_at` dict) se perdia.
3. **Segurança**: `refresh_token` em texto puro no banco; rotas duplicadas (`GET /{id}/checks` definida 2×); webhook URLs retornáveis; sem guarda SSRF nos checks (o worker buscava qualquer URL, inclusive interna).
4. **Sem frontend** no repo (o Jinja era só a status page) e sem tipos ricos (sem keyword, sem heartbeat, sem maintenance).

## 2. Referência: o que o UptimeRobot oferece (e nosso mapeamento)

Plano free atual do UptimeRobot: 50 monitores, checks a cada 5 min, tipos HTTP/keyword/ping/porta, alertas (email, app, 5 integrações), 1 status page, 3 meses de histórico. Planos pagos adicionam: heartbeat, DNS, SSL/domain expiry, UDP, mais monitores/status pages/custom domain, multi-location, SMS/voz, intervalos de 30s/1min.

| Recurso UptimeRobot | Pingtron v0.1 | Nota CF |
|---|---|---|
| HTTP(s) monitor (método, headers, auth, post data, status esperado) | ✅ | `fetch` (subrequest grátis). Auth básica: via header `Authorization` em `headers_json` |
| Keyword monitor | ✅ | Lê corpo com teto de 512 KB (stream) |
| Port monitor | ✅ TCP (com caveats) | `cloudflare:sockets` `connect()` + timeout com race. **Verificado em produção**: IPs Cloudflare são bloqueados pelo proxy de sockets; hosts HTTP atrás do proxy CF (ex. `example.com:443`) falham com "consider using fetch instead"; alvos não-CF comuns funcionam (`dns.google:853` ok, 16 ms) |
| Ping (ICMP) | ❌ impossível | Workers não têm raw socket/ICMP. TCP connect cobre alcançabilidade. ICMP real só com agent/VPS (fase 3) |
| Heartbeat (cron) | ✅ | Endpoint push `/heartbeat/:token` + sweep de staleness no cron |
| DNS monitor (pago lá) | ✅ de graça | DoH `https://cloudflare-dns.com/dns-query` (JSON) |
| SSL expiry | ✅ | `fetch` não expõe cert; via CertSpotter (CT logs), tolerante a falha (mantém estado anterior se a API cair) |
| Domain expiry | ✅ | RDAP autoritativo por TLD (`https://rdap.org/domain/<dominio>` → evento `expiration`, com fallback para o servidor da zona); HTTPS puro, viável em Workers |
| Alertas: email/Slack/Discord/Telegram/webhook | ✅ todos | Email depende do Email Service da conta (binding opcional); demais via `fetch` |
| Alertas: SMS/voz/app push | ❌ fase 3 | Cloudflare não tem telefonia; exigiria provedor externo |
| Status page (+custom domain nos pagos) | ✅ | Token por projeto, `is_public`, rotação de token. Custom domain = fase 2 (exige zona própria) |
| Maintenance windows | ✅ | Por projeto ou monitor; cron pula sem abrir incidente |
| Multi-location | ❌ | Cron roda num PoP. Mitigação futura: fila + workers por localização |
| Uptime % / response time / timeline / incidentes | ✅ | Janelas 30d (listagem), stats 1–365d, timeline 5 min, daily 30d |
| API pública | ✅ + API key | REST `/api/v1`, JWT ou `ptk_…` |
| Intervalos 30s–1min (pagos) | ✅ a partir de 60s | Limitado por writes do D1 (ver §4) |

## 3. Arquitetura do Pingtron

```
┌──────────────────────── Cloudflare (free) ────────────────────────┐
│                                                                     │
│  Browser ──► Worker "pingtron" ──┬── Static Assets (SPA Vite)     │
│                  │               └── /api/v1/*  /heartbeat/*      │
│                  ├── Cron "* * * * *" ─► runDueChecks              │
│                  ├── Cron "30 3 * * *" ─► runCleanup               │
│                  ├── D1 (SQLite) ─ users/projects/monitors/        │
│                  │                 checks/incidents/maintenance/   │
│                  │                 refresh_tokens                  │
│                  └── fetch ─► alvos HTTP/TCP (socket)/DoH          │
│                              └► webhooks Slack/Discord/Telegram/   │
│                                 genérico · Email (opcional)        │
└─────────────────────────────────────────────────────────────────────┘
```

- **Um único Worker** serve SPA + API + heartbeat. Assets estáticos não passam pelo Worker (grátis/ilimitado); `run_worker_first` só para `/api/*` e `/heartbeat/*`.
- **Sem framework web**: router próprio (~60 linhas) para manter bundle/CPU mínimos. Sem dependências em runtime no Worker.
- **Sem Queue/Durable Objects/KV na v1**: de propósito (ver limites). Tudo é cron (1 min) + D1.
- **Frontend**: Vite + TS vanilla em `frontend/`, 3 módulos de view (públicas, app, formulários). Gráfico de resposta em canvas puro. Tokens: access em memória + refresh em cookie `HttpOnly; SameSite=Strict; Path=/api/v1/auth`, rotacionado a cada uso, com **reuse-detection** (reuso de token revogado derruba todas as sessões).

### Schema (resumo — `migrations/0001_init.sql`)

- IDs `TEXT` (UUID), timestamps **epoch ms**, booleanos 0/1.
- `monitors.user_id` desnormalizado (autorização direta, sem JOIN — legado fazia join via projeto).
- `checks` com índice `(monitor_id, checked_at DESC)`, retenção 90d.
- Segredos de webhook ficam no banco, mas a API **nunca os retorna** (só `alerts_configured: {slack: bool, ...}`); escrita é "preencher para trocar".
- `refresh_tokens.token_hash` = SHA-256 (legado guardava o token puro).

### Fluxo do cron (a cada minuto)

1. `SELECT` monitores devidos (`next_check_at <= now`, não pausados, não-heartbeat), **máx. 40/run**, ordenados por `next_check_at`.
2. Carrega janelas de manutenção ativas → pula esses alvos (reagenda).
3. Executa checks em lotes de **5 concorrentes** (limite CF: 6 conexões simultâneas esperando headers).
4. `processResult`: grava check, atualiza `last_*`, máquina de estados com `failure_threshold` (padrão 1): abre incidente + alerta na transição down; resolve + alerta com downtime na transição up. Alertas nunca derrubam o check (allSettled).
5. `next_check_at = max(agendado + intervalo, now + intervalo)` — sem drift quando o run atrasa.
6. **Heartbeat sweep**: heartbeat sem ping há mais que `periodo + graça` (desde o último ping ou desde a criação) → transição down (1 check de erro, sem spam/minuto).

### Segurança dos checks (SSRF)

Monitores podem apontar para URLs arbitrárias executadas pela nossa infra: bloquear loopback/privado/link-local/metadata (`127/8`, `10/8`, `172.16/12`, `192.168/16`, `169.254/16`, `100.64/10`, `localhost`, `.local`, `.internal`, IPv6 `::1/fe80:/fc/fd`). Resta o risco de DNS rebinding (hostname público que resolve para IP privado) — mitigado pelo fato de o edge da Cloudflare recusar destinos privados, mas documentado como risco residual.

### Senhas

PBKDF2-SHA256 com salt aleatório, iterações gravadas no hash (`pbkdf2$<n>$…`) e configuráveis por env (padrão 100k), com **rehash transparente no login** quando a política sobe — caminho de migração quando sair do free (CPU de 10 ms/invocação limita iterações no free; ver §4).

## 4. Matemática do plano free (por que estas decisões)

Limites atuais do Workers Free: 100k requests/dia · **CPU 10 ms/invocação** · 50 subrequests/invocação · 6 conexões simultâneas · 5 cron triggers/conta · D1: 5M leituras/dia, 100k escritas/dia, 5 GB.

| Decisão | Conta |
|---|---|
| Cron `* * * * *` | 1.440 invocações/dia (dentro dos 100k; o resto é API/status) |
| Teto 40 checks/run + concorrência 5 | Respeita 50 subrequests (checks + alertas raros) e 6 conexões simultâneas |
| Intervalo padrão 300s, 50 monitores | 50 × 288 = 14.400 checks/dia ≈ ~43k row-writes/dia no D1 (check+índice+update) — OK |
| Se todos a 60s | 72.000 checks/dia ≈ >200k writes → **estoura** o D1 free. Por isso 60s existe, mas o padrão/UX empurra 300s e quotas são por conta |
| Sem Queues | Queue = 3 ops/mensagem (write+read+delete); 14k checks/dia = 43k ops > 10k/dia free. Inline no cron é mais barato aqui |
| Sem Durable Objects/KV | Não precisávamos; D1 resolve com folga |
| Status page como SPA + JSON | Assets grátis/ilimitados; só o fetch `/public/...` conta request |

CPU de 10 ms: o handler de cron faz I/O (espera de rede não conta CPU). Os pontos de CPU são JSON, PBKDF2 e HMAC — por isso PBKDF2 tem iterações configuráveis e o código evita trabalho pesado em escopo global (startup < 1s).

## 5. Mapa legado → Pingtron

| Legado (Python) | Pingtron (TS/Worker) |
|---|---|
| `app/main.py` (FastAPI + startup task) | `src/index.ts` (fetch + scheduled) |
| `models/*` (SQLAlchemy) | `migrations/0001_init.sql` + `src/db.ts` (row types/mappers) |
| `services/check_service.py` | `src/checks.ts` (+keyword, +SSRF, +DoH; −SSL) |
| `workers/monitor_worker.py` | `src/cron.ts` (cron 1 min em vez de loop 5s; +threshold; +maintenance) |
| `services/alert_service.py` | `src/alerts.ts` (+webhook genérico, +email opcional, mensagens pt-BR) |
| `core/security.py` + refresh em texto puro | `src/auth.ts` (PBKDF2 c/ iterações no hash, refresh hashado+rotativo, API key) |
| `api/routes/*` | `src/routes/*` (mesma semântica: projects, monitors, stats, timeline, incidents, public) |
| `templates/public_status.html` (Jinja) | SPA `frontend/views-public.ts` + `/public/projects/:token` |
| Docker/Postgres/Redis | Descartados: D1 + Cron |

## 6. Roadmap

- **Fase 2 (feita)**: domain expiry via RDAP autoritativo; SSL expiry via CertSpotter tolerante a falha; reset de senha + confirmação de email (token hashed, 7d; bloqueio de login opcional via `REQUIRE_EMAIL_VERIFICATION=1`); log+retry de alertas com fila em `alert_deliveries`; relatório de SLA (CSV por monitor/projeto + resumo semanal por email no cron de segunda); alerta de lentidão (limiar de resposta, edge-triggered) e lembrete de queda persistente (cadência configurável); modo TV (`/status/:token/tv`, mural de NOC com refresh de 15s).
- **Fase 2 (pendente)**: status page com domínio customizado/branding.
- **Fase 3**: Ping ICMP multi-location com agent leve (VPS/container — aí sim o plano deixa de ser "só Cloudflare"), regiões múltiplas via filas, planos pagos (monitores/status pages extras, intervalos 30s), billing.

## 7. Pendências operacionais (fora do código)

1. ✅ **Feito no deploy inicial (29/12/2026)**: `wrangler d1 create pingtron` (id em `wrangler.toml`), migrations remotas aplicadas, `JWT_SECRET` gerado e enviado via `wrangler secret put`, `npm run deploy` → https://pingtron.henrique-sampaio.workers.dev (smoke remoto verde; propagação de cron/triggers pode levar alguns minutos).
2. `gh auth login` → criar repo remoto `henriqcallegari/pingtron` (`gh repo create henriqcallegari/pingtron --public --source=. --push`) — o repo local já existe e está commitado; o `gh` desta máquina não estava autenticado.
3. (Opcional) `wrangler secret put TELEGRAM_BOT_TOKEN`. Transporte de email atual: **Resend** via `RESEND_API_KEY` (secret) — sem domínio próprio, remetente `onboarding@resend.dev` entrega só pro dono da conta Resend.
4. **TODO (próxima versão — troca de provedor de email):** quando houver domínio próprio, verificá-lo no Resend (ou habilitar o Email Sending numa zona da Cloudflare; o binding `send_email` já está no `wrangler.toml`), apontar `EMAIL_FROM` pra esse domínio e remover o fallback `onboarding@resend.dev` em `src/mail.ts` (marcado com `TODO(futuro — troca de provedor)`).
