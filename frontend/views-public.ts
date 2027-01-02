import { api, esc, fmtDate, setAccessToken } from "./api";

export function logo(size = 34): string {
  return `<span class="logo"><svg width="${size}" height="${size}" viewBox="0 0 36 36" aria-hidden="true"><rect x="2" y="2" width="32" height="32" rx="8" fill="#0d1424" stroke="#38BDF8" stroke-opacity="0.35"/><path d="M6 18h5.5l2.4-6.5 3.6 13 2.6-6.5H30" stroke="#7DD3FC" stroke-width="2.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg><strong>Pingtron</strong></span>`;
}

const NAV_ICONS: Record<string, string> = {
  dash: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  new: '<circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/>',
  projects: '<path d="M12 3 3 8l9 5 9-5-9-5Z"/><path d="m3 13 9 5 9-5"/><path d="m3 18 9 5 9-5"/>',
  settings: '<path d="M4 7h16M4 12h16M4 17h16"/><circle cx="9" cy="7" r="2" fill="currentColor" stroke="none"/><circle cx="15" cy="12" r="2" fill="currentColor" stroke="none"/><circle cx="11" cy="17" r="2" fill="currentColor" stroke="none"/>',
};

/** Shell compartilhado das telas autenticadas. */
export function appShell(content: string, active: string, userEmail: string): string {
  const nav = (path: string, label: string, key: string) =>
    `<a class="side-link ${active === key ? "active" : ""}" href="${path}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${NAV_ICONS[key] ?? ""}</svg>${label}</a>`;
  const initial = (userEmail.trim()[0] ?? "?").toUpperCase();
  return `
  <div class="layout">
    <aside class="sidebar">
      ${logo(30)}
      <div class="side-label">Menu</div>
      <nav class="side-nav">
        ${nav("/app", "Dashboard", "dash")}
        ${nav("/app/monitors/new", "Novo monitor", "new")}
        ${nav("/app/projects", "Projetos &amp; Status", "projects")}
        ${nav("/app/settings", "Configurações", "settings")}
      </nav>
      <div class="side-foot">
        <div class="side-user"><span class="side-user-avatar">${esc(initial)}</span><span class="side-user-email mono" title="${esc(userEmail)}">${esc(userEmail)}</span></div>
        <button class="btn btn-ghost btn-sm" id="logout-btn" type="button">Sair</button>
      </div>
    </aside>
    <main class="content">${content}</main>
  </div>`;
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
        <div class="card feature"><h3>HTTP &amp; Keyword</h3><p>Status code configurável, método, headers, redirects e busca de texto no corpo da resposta.</p></div>
        <div class="card feature"><h3>TCP / Porta &amp; DNS</h3><p>Portas cruas via socket TCP e resolução DNS via DoH — sem servidor próprio.</p></div>
        <div class="card feature"><h3>Heartbeat</h3><p>Seus cron jobs e scripts avisam o Pingtron; se pararem de pingar, você é alertado.</p></div>
        <div class="card feature"><h3>Alertas em tempo real</h3><p>Slack, Discord, Telegram, email e webhook genérico (Zapier, n8n, seu próprio sistema…).</p></div>
        <div class="card feature"><h3>Status page pública</h3><p>Página compartilhável com uptime 30d, timeline 24h, SLA mensal e incidentes recentes.</p></div>
        <div class="card feature"><h3>Manutenção agendada</h3><p>Janelas de manutenção por projeto ou monitor: sem alertas falsos durante deploy.</p></div>
      </section>
      <section class="compare card">
        <h2>Pingtron vs. o plano free clássico</h2>
        <div class="compare-grid">
          <div><strong>✓</strong> Mesmos tipos essenciais (HTTP, keyword, porta, heartbeat) <em>+ DNS</em></div>
          <div><strong>✓</strong> Checks de <strong>1 min</strong> (vs. 5 min)</div>
          <div><strong>✓</strong> Infraestrutura gerenciada: <strong>sem servidor próprio</strong> pra manter</div>
          <div><strong>✓</strong> API REST + API key para integrações</div>
          <div><strong>✓</strong> Webhook genérico de saída em cada monitor</div>
          <div><strong>—</strong> Ping ICMP e SSL expiry: limitação da plataforma (ver docs)</div>
        </div>
      </section>
      <footer class="footer muted">Pingtron — monitoramento de uptime. Status pages, alertas em tempo real e checks a partir de 1 minuto. · <a href="/privacidade">Privacidade</a></footer>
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
       <p class="muted center small">ou</p>
       <div class="oauth-row">
         <a class="btn btn-block" href="/api/v1/auth/oauth/google/start">Continuar com Google</a>
         <a class="btn btn-block" href="/api/v1/auth/oauth/github/start">Continuar com GitHub</a>
       </div>
       <p class="muted center">Esqueceu a senha? <a href="/forgot-password">Redefinir</a></p>
       <p class="muted center">Ainda não tem conta? <a href="/register">Criar grátis</a></p>
       <p class="muted center small"><a href="/privacidade">Política de privacidade</a></p>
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
      if (data.requires_totp && data.mfa_token) {
        renderTotpStep(root, data.mfa_token);
        return;
      }
      setAccessToken(data.access_token);
      navigate("/app");
    } catch (err) {
      errBox.hidden = false;
      errBox.textContent = err instanceof Error ? err.message : "Erro ao entrar";
    }
  });
}

function renderTotpStep(root: HTMLElement, mfaToken: string): void {
  root.innerHTML = authShell(
    "Verificação em duas etapas",
    "Digite o código de 6 dígitos do seu autenticador (ou um código de backup).",
    `<form id="totp-form" class="form">
       <label>Código<input type="text" name="code" required autocomplete="one-time-code" inputmode="text" placeholder="123456" /></label>
       <button class="btn btn-primary btn-block" type="submit">Confirmar e entrar</button>
       <p class="muted center"><a href="/login">Voltar</a></p>
     </form>`,
  );
  root.querySelector<HTMLInputElement>('input[name="code"]')?.focus();
  root.querySelector<HTMLFormElement>("#totp-form")?.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const form = ev.target as HTMLFormElement;
    const code = (form.elements.namedItem("code") as HTMLInputElement).value;
    const errBox = root.querySelector<HTMLElement>("#auth-error")!;
    try {
      const data = await api("/auth/login/totp", "POST", { mfa_token: mfaToken, code }, { auth: false });
      setAccessToken(data.access_token);
      navigate("/app");
    } catch (err) {
      errBox.hidden = false;
      errBox.textContent = err instanceof Error ? err.message : "Código inválido";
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
       <p class="muted center small">ou</p>
       <div class="oauth-row">
         <a class="btn btn-block" href="/api/v1/auth/oauth/google/start">Criar conta com Google</a>
         <a class="btn btn-block" href="/api/v1/auth/oauth/github/start">Criar conta com GitHub</a>
       </div>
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

export function renderForgotPassword(root: HTMLElement): void {
  root.innerHTML = authShell(
    "Redefinir senha",
    "Informe seu e-mail. Se a conta existir, enviaremos um link (válido por 1 hora) para criar uma nova senha.",
    `<form id="forgot-form" class="form">
       <label>Email<input type="email" name="email" required autocomplete="email" placeholder="voce@empresa.com" /></label>
       <div class="api-key-box" id="forgot-ok" hidden></div>
       <button class="btn btn-primary btn-block" type="submit">Enviar link de redefinição</button>
       <p class="muted center">Lembrou a senha? <a href="/login">Entrar</a></p>
     </form>`,
  );
  root.querySelector<HTMLFormElement>("#forgot-form")?.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const form = ev.target as HTMLFormElement;
    const email = (form.elements.namedItem("email") as HTMLInputElement).value;
    const okBox = root.querySelector<HTMLElement>("#forgot-ok")!;
    try {
      await api("/auth/password-reset/request", "POST", { email }, { auth: false });
    } catch {
      /* resposta genérica de propósito */
    }
    okBox.hidden = false;
    okBox.textContent = "Se a conta existir, você receberá um e-mail com as instruções. Confira também a caixa de spam.";
    form.reset();
  });
}

export function renderResetPassword(root: HTMLElement): void {
  const token = new URLSearchParams(window.location.search).get("token") ?? "";
  root.innerHTML = authShell(
    "Nova senha",
    "Escolha uma senha nova para sua conta.",
    token
      ? `<form id="reset-form" class="form">
           <label>Nova senha (mín. 8 caracteres)<input type="password" name="password" required minlength="8" autocomplete="new-password" placeholder="••••••••" /></label>
           <label>Confirme a nova senha<input type="password" name="confirm" required minlength="8" autocomplete="new-password" placeholder="••••••••" /></label>
           <button class="btn btn-primary btn-block" type="submit">Definir nova senha</button>
           <p class="muted center"><a href="/login">Voltar ao login</a></p>
         </form>`
      : `<p class="muted">Link inválido ou expirado. <a href="/forgot-password">Pedir um novo link</a>.</p>`,
  );
  root.querySelector<HTMLFormElement>("#reset-form")?.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const form = ev.target as HTMLFormElement;
    const password = (form.elements.namedItem("password") as HTMLInputElement).value;
    const confirmPw = (form.elements.namedItem("confirm") as HTMLInputElement).value;
    const errBox = root.querySelector<HTMLElement>("#auth-error")!;
    if (password !== confirmPw) {
      errBox.hidden = false;
      errBox.textContent = "As senhas não coincidem.";
      return;
    }
    try {
      await api("/auth/password-reset/confirm", "POST", { token, new_password: password }, { auth: false });
      toast("Senha redefinida! Entre com a nova senha.");
      navigate("/login");
    } catch (err) {
      errBox.hidden = false;
      errBox.textContent = err instanceof Error ? err.message : "Erro ao redefinir a senha";
    }
  });
}

// TODO(futuro): trocar pelo canal real do encarregado quando houver domínio
// próprio (hoje é placeholder exibido na política de privacidade).
export const PRIVACY_CONTACT = "privacidade@pingtron.dev";

export function renderPrivacy(root: HTMLElement): void {
  root.innerHTML = `
    <header class="topbar">${logo()}<nav class="topbar-actions"><a class="btn btn-ghost" href="/">Início</a></nav></header>
    <main class="landing narrow privacy-doc">
      <h1 class="status-title">Política de Privacidade</h1>
      <p class="muted">Última atualização: 2 de janeiro de 2027. O Pingtron é um serviço de monitoramento de uptime operado como projeto pessoal, sem fins comerciais neste momento.</p>

      <section class="card">
        <h2>Dados que coletamos</h2>
        <ul>
          <li><strong>Conta:</strong> seu email, hash da senha (nunca a senha em texto), e — se você ativar — o segredo do 2FA criptografado e códigos de backup hashed. No login social (Google/GitHub), o identificador da conta no provedor e o email verificado por ele.</li>
          <li><strong>Configuração:</strong> projetos, monitores (nomes, alvos, intervalos) e as URLs/chaves de integração de alerta que você cadastra (tratadas como segredo: nunca exibidas de volta pela API).</li>
          <li><strong>Uso do serviço:</strong> resultados dos checks (status, tempo de resposta, erros) e incidentes — é o histórico que o produto exibe. Checks são apagados após 90 dias.</li>
          <li><strong>Segurança:</strong> tentativas de login são contadas por IP com hash (janela de 1 minuto) para limitar abusos; logs técnicos da infraestrutura (Cloudflare) podem conter seu IP e horários de acesso.</li>
        </ul>
      </section>

      <section class="card">
        <h2>Finalidades e bases legais</h2>
        <ul>
          <li>Operar o monitoramento e entregar alertas/status pages que você configurou — <strong>execução de contrato</strong> (art. 7º, V, LGPD).</li>
          <li>Autenticação, prevenção de abuso e segurança da plataforma — <strong>legítimo interesse</strong> (art. 7º, IX).</li>
          <li>Emails transacionais (confirmação, reset de senha, relatório semanal) — parte da execução do serviço.</li>
        </ul>
        <p>Não vendemos dados pessoais nem usamos cookies de rastreamento/publicidade. O único cookie é o de sessão (refresh token, HttpOnly), estritamente necessário.</p>
      </section>

      <section class="card">
        <h2>Compartilhamento e transferências internacionais</h2>
        <ul>
          <li><strong>Cloudflare</strong> (hospedagem, banco D1, logs e — quando configurado — envio de email): processa os dados em sua infraestrutura global, predominantemente fora do Brasil.</li>
          <li><strong>Resend</strong> (transporte temporário de emails): recebe destinatário, assunto e conteúdo dos emails transacionais/alertas.</li>
          <li><strong>Google/GitHub</strong>: apenas se você escolher entrar com essas contas — recebem o fluxo de autorização OAuth do respectivo provedor.</li>
          <li><strong>Destinatários dos seus alertas</strong>: as URLs/Slack/Discord/Telegram/PagerDuty que você mesmo configurou nos monitores.</li>
        </ul>
        <p>Esses fornecedores tratam dados como operadores, sob suas próprias políticas e cláusulas contratuais padrão para transferência internacional.</p>
      </section>

      <section class="card">
        <h2>Retenção</h2>
        <ul>
          <li>Checks: 90 dias. Incidentes e entregas de alerta acompanham a mesma janela de limpeza.</li>
          <li>Tokens (sessão, reset, confirmação) e contadores de rate-limit: expiram e são apagados automaticamente.</li>
          <li>Conta e suas configurações: mantidos enquanto a conta existir; exclua a conta em Configurações para apagar tudo.</li>
        </ul>
      </section>

      <section class="card">
        <h2>Seus direitos (art. 18)</h2>
        <ul>
          <li><strong>Acesso e portabilidade:</strong> em Configurações → “Exportar meus dados” baixa um JSON com sua conta, projetos, monitores, incidentes e janelas.</li>
          <li><strong>Correção:</strong> troque o email da conta em Configurações (confirmação enviada ao novo endereço).</li>
          <li><strong>Eliminação:</strong> “Excluir conta” em Configurações apaga sua conta e todos os dados vinculados, sem irreversibilidade mitigada — é definitivo.</li>
          <li><strong>Informação</strong> sobre compartilhamento: esta página.</li>
        </ul>
        <p>Para qualquer pedido sobre seus dados, fale com o encarregado em <strong>${esc(PRIVACY_CONTACT)}</strong>. Respondemos dentro dos prazos da LGPD e você pode peticionar à ANPD a qualquer momento.</p>
      </section>

      <section class="card">
        <h2>Segurança</h2>
        <p>Senhas com PBKDF2-SHA256, tokens opacos com hash em repouso, sessão rotativa com detecção de reuso, 2FA TOTP opcional, rate-limit persistido, headers de segurança/CSP, senhas e tokens nunca registrados em log. Nenhum sistema é invulnerável: se houver incidente relevante, comunicaremos titulares e ANPD conforme o art. 48.</p>
      </section>

      <footer class="footer muted">Pingtron · <a href="/">Voltar ao início</a></footer>
    </main>`;
}

export function renderVerifyEmailChange(root: HTMLElement): void {
  const token = new URLSearchParams(window.location.search).get("token") ?? "";
  root.innerHTML = authShell(
    "Troca de email",
    token ? "Confirmando a troca…" : "Link inválido.",
    `<div class="api-key-box" id="verify-ok" hidden></div>
     <p class="muted center" id="verify-msg">${token ? "" : "Sem token na URL. Faça login e peça a troca em Configurações."}</p>
     <p class="center"><a class="btn btn-primary" href="/login">Ir para o login</a></p>`,
  );
  if (!token) return;
  void api("/auth/email-change/confirm", "POST", { token }, { auth: false })
    .then(() => {
      const ok = root.querySelector<HTMLElement>("#verify-ok");
      const msg = root.querySelector<HTMLElement>("#verify-msg");
      if (ok) { ok.hidden = false; ok.textContent = "Email trocado com sucesso! Use o novo endereço nos próximos logins."; }
      if (msg) msg.textContent = "";
    })
    .catch((err) => {
      const msg = root.querySelector<HTMLElement>("#verify-msg");
      if (msg) msg.textContent = err instanceof Error ? err.message : "Não foi possível confirmar a troca.";
    });
}

export function renderVerifyEmail(root: HTMLElement): void {
  const token = new URLSearchParams(window.location.search).get("token") ?? "";
  root.innerHTML = authShell(
    "Confirmar email",
    token ? "Confirmando seu email…" : "Link inválido.",
    `<div class="api-key-box" id="verify-ok" hidden></div>
     <p class="muted center" id="verify-msg">${token ? "" : "Sem token de confirmação na URL. Faça login e peça um novo link em Configurações."}</p>
     <p class="center"><a class="btn btn-primary" href="/login">Ir para o login</a></p>`,
  );
  if (!token) return;
  void api("/auth/verify-email", "POST", { token }, { auth: false })
    .then(() => {
      const ok = root.querySelector<HTMLElement>("#verify-ok");
      const msg = root.querySelector<HTMLElement>("#verify-msg");
      if (ok) { ok.hidden = false; ok.textContent = "Email confirmado! Sua conta está ativa."; }
      if (msg) msg.textContent = "";
    })
    .catch((err) => {
      const msg = root.querySelector<HTMLElement>("#verify-msg");
      if (msg) msg.textContent = err instanceof Error ? err.message : "Não foi possível confirmar o email.";
    });
}

/** Agrupa os 288 blocos de 5min da API em 72 barras de 20min legíveis
 *  (precedência: falha no grupo > operacional > sem dados). */
function timelineBars(values: unknown): string {
  const vals = Array.isArray(values) ? values.map(String) : [];
  const GROUP = 4;
  const startMs = Date.now() - 24 * 60 * 60 * 1000;
  const labels: Record<string, string> = { up: "operacional", down: "falha registrada", none: "sem dados" };
  let html = "";
  for (let i = 0; i < vals.length; i += GROUP) {
    const chunk = vals.slice(i, i + GROUP);
    const st = chunk.includes("down") ? "down" : chunk.includes("up") ? "up" : "none";
    const at = new Date(startMs + i * 5 * 60 * 1000).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
    html += `<span class="tl tl-${st}" title="${at} — ${labels[st]}"></span>`;
  }
  return html;
}

/** Card compacto de monitor (modo TV e status page normal compartilham). */
function statusCardHtml(m: any): string {
  const isDown = m.status === false;
  const state = m.is_paused ? "paused" : isDown ? "down" : m.status === true ? "up" : "none";
  const stateLabel = state === "up" ? "ONLINE" : state === "down" ? "OFFLINE" : state === "paused" ? "PAUSADO" : "SEM DADOS";
  const pct = Number(m.uptime_30d ?? 0);
  const resp = m.avg_response_ms ?? m.response ?? m.last_response_time_ms;
  const lastIncident = m.recent_incidents?.[0];
  return `
          <section class="tv-card tv-st-${state}">
            <div class="tv-card-top"><span class="tv-dot"></span><span class="tv-state">${stateLabel}</span></div>
            <h2 class="tv-name">${esc(m.name)}</h2>
            <p class="tv-url">${TV_GLOBE}<span>${esc(m.target || m.url || "")}</span></p>
            <div class="timeline tv-bars" role="img" aria-label="Checks das últimas 24 horas">${timelineBars(m.timeline_24h)}</div>
            <div class="tv-metrics">
              <div><span class="tv-label">Uptime</span><strong class="mono ${tvUptimeClass(pct, isDown)}">${pct.toFixed(2)}%</strong></div>
              <div class="tv-metric-r"><span class="tv-label">Resposta</span><strong class="mono">${resp != null ? `${Math.round(Number(resp))}ms` : "—"}</strong></div>
            </div>
            ${lastIncident ? `<p class="tv-incident" title="Incidente em ${esc(fmtDate(lastIncident.started_at))}">Último incidente: ${esc(fmtDate(lastIncident.started_at))}${lastIncident.duration_seconds ? ` (${Math.round(lastIncident.duration_seconds / 60)} min)` : ""}</p>` : ""}
          </section>`;
}

/** Modo TV: mural fullscreen pra telão de NOC (modelo: cards compactos,
 *  relógio grande, status numa linha só). Auto-refresh de 15s. */
const TV_GLOBE =
  '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.7 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.7-3.8-9S9.5 5.6 12 3Z"/></svg>';

function tvUptimeClass(pct: number, isDown: boolean): string {
  if (isDown || pct < 95) return "tv-up-red";
  if (pct < 99) return "tv-up-amber";
  return "tv-up-green";
}

function renderTvWall(root: HTMLElement, token: string, data: any): void {
  const monitors = [...data.monitors].sort((a: any, b: any) => {
    const rank = (m: any) => (m.status === false ? 0 : m.is_paused ? 2 : m.status === true ? 1 : 3);
    return rank(a) - rank(b) || String(a.name).localeCompare(String(b.name));
  });
  const down = monitors.filter((m: any) => m.status === false).length;
  const up = monitors.filter((m: any) => m.status === true).length;
  const total = Number(data.total_monitors ?? monitors.length);
  const health = down > 0 ? "bad" : total > 0 && up === total ? "ok" : "none";
  const statusText =
    health === "bad"
      ? `${down} serviço(s) fora do ar`
      : health === "ok"
        ? "Todos os serviços operacionais"
        : "Sem dados ainda";

  root.innerHTML = `
    <main class="tv-wall">
      <header class="tv-head">
        <div class="tv-head-left">
          <svg class="tv-pulse tv-${health}" width="38" height="38" viewBox="0 0 36 36" fill="none" aria-hidden="true"><path d="M3 18h7l3-8 5 17 3-9h12" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
          <div>
            <h1>${esc(data.project.name)}</h1>
            <p class="tv-status tv-${health}"><span class="tv-status-dot"></span>${esc(statusText)}</p>
          </div>
        </div>
        <div class="tv-head-right">
          <span class="mono tv-clock" id="tv-clock"></span>
          <p class="tv-sub">${up}/${total} online · atualiza a cada 15s</p>
        </div>
      </header>
      <div class="tv-grid">
        ${monitors.map(statusCardHtml).join("")}
        ${monitors.length === 0 ? `<div class="card"><p class="muted">Nenhum monitor neste projeto ainda.</p></div>` : ""}
      </div>
    </main>`;
  const clock = root.querySelector<HTMLElement>("#tv-clock");
  const tick = () => {
    if (!clock || !document.body.contains(clock)) { clearInterval(iv); return; }
    clock.textContent = new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  };
  const iv = setInterval(tick, 1000);
  tick();
  // Sem link "sair" ocupando o mural: Esc volta pra status page normal.
  const onKey = (ev: KeyboardEvent) => {
    if (!document.body.contains(root.querySelector(".tv-wall"))) {
      document.removeEventListener("keydown", onKey);
      return;
    }
    if (ev.key === "Escape") navigate(`/status/${encodeURIComponent(token)}`);
  };
  document.addEventListener("keydown", onKey);
}

export async function renderPublicStatus(root: HTMLElement, token: string, tv = false): Promise<void> {
  root.innerHTML = `<main class="auth-wrap"><p class="muted">Carregando status…</p></main>`;
  try {
    const data = await api(`/public/projects/${encodeURIComponent(token)}`, "GET", undefined, { auth: false });
    if (tv) {
      renderTvWall(root, token, data);
      // Auto-refresh do mural; para sozinho quando o usuário navega pra outra tela.
      const iv = setInterval(() => {
        if (!document.body.contains(root.querySelector(".tv-wall"))) { clearInterval(iv); return; }
        void api(`/public/projects/${encodeURIComponent(token)}`, "GET", undefined, { auth: false })
          .then((fresh) => renderTvWall(root, token, fresh))
          .catch(() => undefined);
      }, 15_000);
      return;
    }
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
      <main class="landing status-page">
        <h1 class="status-title">${esc(data.project.name)}</h1>
        ${data.project.description ? `<p class="muted">${esc(data.project.description)}</p>` : ""}
        <div class="card status-banner ${data.status_global === "all_operational" ? "is-ok" : data.status_global === "issues_detected" ? "is-down" : "is-none"}"><span class="pill ${overallClass} pill-lg">${esc(overallLabel)}</span>
          <span class="muted">${data.monitors_online}/${data.total_monitors} online · atualizado ${fmtDate(data.last_update_at)}</span>
        </div>
        <div class="status-grid">${data.monitors.map(statusCardHtml).join("")}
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
