import { api, esc, fmtDate, setAccessToken } from "./api";

export function logo(size = 34): string {
  return `<span class="logo"><svg width="${size}" height="${size}" viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="13" fill="#10b981"/><path d="M7 16h5l2-6 3 12 2-6h6" stroke="#0b1220" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg><strong>Pingtron</strong></span>`;
}

export function toast(message: string, kind: "ok" | "err" = "ok"): void {
  const root = document.getElementById("toast-root");
  if (!root) return;
  const el = document.createElement("div");
  el.className = `toast toast-${kind}`;
  el.textContent = message;
  root.appendChild(el);
  setTimeout(() => el.classList.add("show"), 10);
  setTimeout(() => {
    el.classList.remove("show");
    setTimeout(() => el.remove(), 300);
  }, 4200);
}

export function navigate(path: string): void {
  if (window.location.pathname !== path) window.history.pushState({}, "", path);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

export function renderLanding(root: HTMLElement): void {
  root.innerHTML = `
    <header class="topbar">
      ${logo()}
      <nav class="topbar-actions">
        <a class="btn btn-ghost" href="/login">Entrar</a>
        <a class="btn btn-primary" href="/register">Criar conta grátis</a>
      </nav>
    </header>
    <main class="landing">
      <section class="hero">
        <span class="badge">⚡ Hospedado na Cloudflare · 50 monitores grátis · checks a partir de 1 min</span>
        <h1>Seu site caiu?<br /><span class="accent">Você sabe antes dos seus clientes.</span></h1>
        <p class="hero-sub">O Pingtron monitora sites, APIs, portas, DNS e jobs (heartbeat) com checks de 1 a 5 minutos,
        alertas em tempo real no Slack, Discord, Telegram, email e webhook — e uma status page pública para compartilhar.</p>
        <div class="hero-cta">
          <a class="btn btn-primary btn-lg" href="/register">Começar agora — é grátis</a>
          <a class="btn btn-ghost btn-lg" href="/login">Já tenho conta</a>
        </div>
        <div class="hero-mock card">
          <div class="mock-row"><span class="dot dot-up"></span><span class="mono">https://meusite.com</span><span class="pill pill-up">Up</span><span class="muted">142ms</span><span class="mono accent">99,98%</span></div>
          <div class="mock-row"><span class="dot dot-up"></span><span class="mono">https://api.meusite.com/health</span><span class="pill pill-up">Up</span><span class="muted">88ms</span><span class="mono accent">100%</span></div>
          <div class="mock-row"><span class="dot dot-down"></span><span class="mono">db.meusite.com:5432</span><span class="pill pill-down">Down</span><span class="muted">timeout</span><span class="mono danger">97,4%</span></div>
          <div class="mock-bars">${Array.from({ length: 48 }, (_, i) => `<span class="bar ${i === 41 ? "bar-down" : ""}"></span>`).join("")}</div>
        </div>
      </section>
      <section class="features">
        <div class="card feature"><h3>🌐 HTTP &amp; Keyword</h3><p>Status code configurável, método, headers, redirects e busca de texto no corpo da resposta.</p></div>
        <div class="card feature"><h3>🔌 TCP / Porta &amp; DNS</h3><p>Portas cruas via socket TCP e resolução DNS via DoH — sem servidor próprio.</p></div>
        <div class="card feature"><h3>💓 Heartbeat</h3><p>Seus cron jobs e scripts avisam o Pingtron; se pararem de pingar, você é alertado.</p></div>
        <div class="card feature"><h3>🔔 Alertas em tempo real</h3><p>Slack, Discord, Telegram, email e webhook genérico (Zapier, n8n, seu próprio sistema…).</p></div>
        <div class="card feature"><h3>📊 Status page pública</h3><p>Página compartilhável com uptime 30d, timeline 24h, SLA mensal e incidentes recentes.</p></div>
        <div class="card feature"><h3>🛠️ Manutenção agendada</h3><p>Janelas de manutenção por projeto ou monitor: sem alertas falsos durante deploy.</p></div>
      </section>
      <section class="compare card">
        <h2>Pingtron vs. o plano free clássico</h2>
        <div class="compare-grid">
          <div><strong>✓</strong> Mesmos tipos essenciais (HTTP, keyword, porta, heartbeat) <em>+ DNS</em></div>
          <div><strong>✓</strong> Checks de <strong>1 min</strong> (vs. 5 min)</div>
          <div><strong>✓</strong> Roda na <strong>Cloudflare</strong>: Workers + D1, custo zero de servidor</div>
          <div><strong>✓</strong> API REST + API key para integrações</div>
          <div><strong>✓</strong> Webhook genérico de saída em cada monitor</div>
          <div><strong>—</strong> Ping ICMP e SSL expiry: limitação da plataforma (ver docs)</div>
        </div>
      </section>
      <footer class="footer muted">Pingtron — monitoramento de uptime open-core. Feito para rodar 100% no plano free da Cloudflare.</footer>
    </main>`;
}

function authShell(title: string, subtitle: string, inner: string): string {
  return `
    <header class="topbar">${logo()}<nav class="topbar-actions"><a class="btn btn-ghost" href="/">Início</a></nav></header>
    <main class="auth-wrap">
      <div class="card auth-card">
        <h1>${title}</h1>
        <p class="muted">${subtitle}</p>
        <div class="alert-error" id="auth-error" hidden></div>
        ${inner}
      </div>
    </main>`;
}

export function renderLogin(root: HTMLElement): void {
  root.innerHTML = authShell(
    "Entrar no Pingtron",
    "Acesse seu painel de monitoramento.",
    `<form id="login-form" class="form">
       <label>Email<input type="email" name="email" required autocomplete="email" placeholder="voce@empresa.com" /></label>
       <label>Senha<input type="password" name="password" required autocomplete="current-password" placeholder="••••••••" /></label>
       <button class="btn btn-primary btn-block" type="submit">Entrar</button>
       <p class="muted center">Ainda não tem conta? <a href="/register">Criar grátis</a></p>
     </form>`,
  );
  root.querySelector<HTMLFormElement>("#login-form")?.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const form = ev.target as HTMLFormElement;
    const email = (form.elements.namedItem("email") as HTMLInputElement).value;
    const password = (form.elements.namedItem("password") as HTMLInputElement).value;
    const errBox = root.querySelector<HTMLElement>("#auth-error")!;
    try {
      const data = await api("/auth/login", "POST", { email, password }, { auth: false });
      setAccessToken(data.access_token);
      navigate("/app");
    } catch (err) {
      errBox.hidden = false;
      errBox.textContent = err instanceof Error ? err.message : "Erro ao entrar";
    }
  });
}

export function renderRegister(root: HTMLElement): void {
  root.innerHTML = authShell(
    "Criar sua conta",
    "50 monitores, checks de 1 min e status page — grátis, sem cartão.",
    `<form id="register-form" class="form">
       <label>Email<input type="email" name="email" required autocomplete="email" placeholder="voce@empresa.com" /></label>
       <label>Senha (mín. 8 caracteres)<input type="password" name="password" required minlength="8" autocomplete="new-password" placeholder="••••••••" /></label>
       <button class="btn btn-primary btn-block" type="submit">Criar conta</button>
       <p class="muted center">Já tem conta? <a href="/login">Entrar</a></p>
       <div id="api-key-box" hidden class="api-key-box"></div>
     </form>`,
  );
  root.querySelector<HTMLFormElement>("#register-form")?.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const form = ev.target as HTMLFormElement;
    const email = (form.elements.namedItem("email") as HTMLInputElement).value;
    const password = (form.elements.namedItem("password") as HTMLInputElement).value;
    const errBox = root.querySelector<HTMLElement>("#auth-error")!;
    const keyBox = root.querySelector<HTMLElement>("#api-key-box")!;
    try {
      const data = await api("/auth/register", "POST", { email, password }, { auth: false });
      setAccessToken(data.access_token);
      if (data.api_key) {
        keyBox.hidden = false;
        keyBox.innerHTML = `<strong>Sua API key (guarde agora, não será exibida de novo):</strong><code>${esc(data.api_key)}</code>`;
      }
      toast("Conta criada! Bem-vindo ao Pingtron 🎉");
      setTimeout(() => navigate("/app"), data.api_key ? 1200 : 0);
    } catch (err) {
      errBox.hidden = false;
      errBox.textContent = err instanceof Error ? err.message : "Erro ao criar conta";
    }
  });
}

export async function renderPublicStatus(root: HTMLElement, token: string): Promise<void> {
  root.innerHTML = `<main class="auth-wrap"><p class="muted">Carregando status…</p></main>`;
  try {
    const data = await api(`/public/projects/${encodeURIComponent(token)}`, "GET", undefined, { auth: false });
    const overallLabel =
      data.status_global === "all_operational"
        ? "Todos os sistemas operacionais"
        : data.status_global === "issues_detected"
          ? "Problemas detectados"
          : "Sem dados ainda";
    const overallClass = data.status_global === "all_operational" ? "pill-up" : data.status_global === "issues_detected" ? "pill-down" : "pill-none";
    root.innerHTML = `
      <header class="topbar">${logo()}
        <nav class="topbar-actions"><a class="btn btn-ghost" href="/app">Meu painel</a></nav>
      </header>
      <main class="landing narrow">
        <h1 class="status-title">${esc(data.project.name)}</h1>
        ${data.project.description ? `<p class="muted">${esc(data.project.description)}</p>` : ""}
        <div class="card status-banner"><span class="pill ${overallClass} pill-lg">${esc(overallLabel)}</span>
          <span class="muted">${data.monitors_online}/${data.total_monitors} online · atualizado ${fmtDate(data.last_update_at)}</span>
        </div>
        <div class="status-list">
        ${data.monitors
          .map(
            (m: any) => `
          <section class="card monitor-card">
            <div class="monitor-head">
              <div>
                <strong>${esc(m.name)}</strong>
                <div class="mono muted">${esc(m.target || m.url || "")}</div>
              </div>
              <span class="pill ${m.status ? "pill-up" : m.status === false ? "pill-down" : "pill-none"}">${m.status ? "Up" : m.status === false ? "Down" : "Sem dados"}</span>
            </div>
            <div class="timeline" title="Últimas 24h (blocos de 5min)">${(m.timeline_24h as string[])
              .map((s) => `<span class="tl tl-${s}"></span>`)
              .join("")}</div>
            <div class="monitor-meta">
              <span>Uptime 30d: <strong>${Number(m.uptime_30d ?? 0).toFixed(2)}%</strong></span>
              <span>SLA mês: <strong>${Number(m.sla ?? m.sla_30d ?? 100).toFixed(2)}%</strong></span>
              <span>Resp. média: <strong>${m.avg_response_ms ?? m.response ?? 0}ms</strong></span>
              <span>Último check: <strong>${fmtDate(m.last_checked_at)}</strong></span>
            </div>
            ${m.recent_incidents?.length ? `<div class="incidents-mini"><h4>Incidentes recentes</h4>${m.recent_incidents
              .map((i: any) => `<div class="muted">🔴 ${fmtDate(i.started_at)} → ${fmtDate(i.ended_at)}${i.duration_seconds ? ` (${Math.round(i.duration_seconds / 60)} min)` : ""}</div>`)
              .join("")}</div>` : ""}
          </section>`,
          )
          .join("")}
        </div>
        ${data.monitors.length === 0 ? `<div class="card"><p class="muted">Nenhum monitor neste projeto ainda.</p></div>` : ""}
        <footer class="footer muted">Powered by Pingtron · gerado em ${fmtDate(data.generated_at)}</footer>
      </main>`;
  } catch (err) {
    root.innerHTML = `
      <header class="topbar">${logo()}</header>
      <main class="auth-wrap"><div class="card auth-card">
        <h1>Página não encontrada</h1>
        <p class="muted">${esc(err instanceof Error ? err.message : "Status indisponível")}</p>
        <a class="btn btn-primary" href="/">Ir para o Pingtron</a>
      </div></main>`;
  }
}
