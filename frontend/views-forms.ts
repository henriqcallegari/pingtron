import { api, downloadCsv, esc, fmtDate, logout, setAccessToken } from "./api";
import { formatHeaderLines, parseHeaderLines } from "../src/headers";
import { appShell as shell, navigate, toast } from "./views-public";

/** Métodos que enviam corpo; GET/HEAD ignoram o body no check (checks.ts). */
const BODY_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function bindShell(root: HTMLElement): void {
  root.querySelector("#logout-btn")?.addEventListener("click", async () => {
    await logout();
    navigate("/");
  });
}

const TARGET_HELP: Record<string, string> = {
  http: "URL completa, ex.: https://meusite.com/health",
  keyword: "URL completa; responderemos verificando se o texto aparece na resposta.",
  tcp: "Host e porta, ex.: db.meusite.com:5432 (ou preencha a porta abaixo)",
  dns: "Hostname, ex.: meusite.com",
  heartbeat: "Sem destino: seu job chama a URL de ping gerada após salvar.",
  domain_expiry: "Domínio registrado, ex.: exemplo.com.br (consulta RDAP)",
  ssl_expiry: "Domínio do site, ex.: meusite.com (consulta certificado no CertSpotter)",
};

export async function renderMonitorForm(root: HTMLElement, me: any, monitor: any | null): Promise<void> {
  const projects = await api("/projects").catch(() => []);
  const isEdit = !!monitor;
  const v = monitor ?? {
    name: "",
    type: "http",
    target: "",
    interval_seconds: 300,
    timeout_seconds: 10,
    http_method: "GET",
    headers_json: "{}",
    body_text: "",
    expected_status_min: 200,
    expected_status_max: 399,
    keyword: "",
    keyword_negated: false,
    keyword_case_sensitive: false,
    port: null,
    dns_record_type: "A",
    heartbeat_period_seconds: 300,
    heartbeat_grace_seconds: 60,
    expiry_threshold_days: 30,
    failure_threshold: 1,
    alert_enabled: true,
    alert_email: "",
    telegram_chat_id: "",
    project_id: projects[0]?.id ?? "",
    alerts_configured: { slack: false, discord: false, telegram: false, webhook: false, email: false },
  };

  const content = `
    <a class="muted back-link" href="${isEdit ? `/app/monitors/${monitor.id}` : "/app"}"><span class="btn-icon" aria-hidden="true">←</span>Voltar</a>
    <div class="page-head"><div><h1>${isEdit ? "Editar monitor" : "Novo monitor"}</h1>
    <p class="muted">Checks a cada minuto. No plano free do Pingtron: até 50 monitores.</p></div></div>

    <form id="monitor-form" class="card form form-wide">
      <label>Nome<input name="name" required maxlength="120" value="${esc(v.name)}" placeholder="Meu site principal" /></label>

      <label>Tipo
        <select name="type" id="type-select">
          <option value="http" ${v.type === "http" ? "selected" : ""}>HTTP(s)</option>
          <option value="keyword" ${v.type === "keyword" ? "selected" : ""}>Keyword</option>
          <option value="tcp" ${v.type === "tcp" ? "selected" : ""}>TCP / Porta</option>
          <option value="dns" ${v.type === "dns" ? "selected" : ""}>DNS</option>
          <option value="heartbeat" ${v.type === "heartbeat" ? "selected" : ""}>Heartbeat (push)</option>
          <option value="domain_expiry" ${v.type === "domain_expiry" ? "selected" : ""}>Expiração de domínio (RDAP)</option>
          <option value="ssl_expiry" ${v.type === "ssl_expiry" ? "selected" : ""}>Expiração de SSL (CertSpotter)</option>
        </select>
      </label>

      <label id="target-label"><span class="label-head">Destino <span class="muted" id="target-help">${esc(TARGET_HELP[v.type] ?? "")}</span></span>
        <input name="target" id="target-input" value="${esc(v.target ?? "")}" placeholder="https://…" />
      </label>

      <div class="form-row" id="http-fields">
        <label>Método
          <select name="http_method" id="method-select">
            ${["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"].map((m) => `<option ${v.http_method === m ? "selected" : ""}>${m}</option>`).join("")}
          </select>
        </label>
        <label>Status mín.<input name="expected_status_min" type="number" min="100" max="599" value="${v.expected_status_min}" /></label>
        <label>Status máx.<input name="expected_status_max" type="number" min="100" max="599" value="${v.expected_status_max}" /></label>
      </div>

      <div id="headers-fields">
        <label><span class="label-head">Headers da requisição <span class="muted">(um por linha: Nome: Valor — ex.: Authorization, X-Api-Key)</span></span>
          <textarea name="request_headers" id="headers-input" rows="3" spellcheck="false" placeholder="Authorization: Bearer seu-token&#10;X-Api-Key: sua-chave"></textarea>
        </label>
        <div class="alert-error" id="headers-error" hidden></div>
        <label id="body-field-wrap"><span class="label-head">Body da requisição <span class="muted" id="body-help"></span></span>
          <textarea name="body_text" id="body-input" rows="4" maxlength="8000" spellcheck="false" placeholder='{"ping":true}'></textarea>
        </label>
      </div>

      <div class="form-row" id="keyword-fields" hidden>
        <label>Texto esperado<input name="keyword" value="${esc(v.keyword ?? "")}" placeholder="OK, login, sucesso…" /></label>
        <label class="check-label"><input type="checkbox" name="keyword_negated" ${v.keyword_negated ? "checked" : ""} /> Proibido (alerta se aparecer)</label>
        <label class="check-label"><input type="checkbox" name="keyword_case_sensitive" ${v.keyword_case_sensitive ? "checked" : ""} /> Case-sensitive</label>
      </div>

      <div class="form-row" id="tcp-fields" hidden>
        <label>Porta (opcional, se não estiver no destino)<input name="port" type="number" min="1" max="65535" value="${v.port ?? ""}" placeholder="443" /></label>
      </div>

      <div class="form-row" id="dns-fields" hidden>
        <label>Tipo de registro
          <select name="dns_record_type">
            ${["A", "AAAA", "CNAME", "MX", "NS", "TXT", "SOA", "SRV", "CAA"].map((t) => `<option ${v.dns_record_type === t ? "selected" : ""}>${t}</option>`).join("")}
          </select>
        </label>
      </div>

      <div class="form-row" id="heartbeat-fields" hidden>
        <label>Período esperado (s)<input name="heartbeat_period_seconds" type="number" min="60" value="${v.heartbeat_period_seconds}" /></label>
        <label>Tolerância / graça (s)<input name="heartbeat_grace_seconds" type="number" min="0" value="${v.heartbeat_grace_seconds}" /></label>
      </div>

      <div class="form-row" id="expiry-fields" hidden>
        <label>Alertar com antecedência (dias)<input name="expiry_threshold_days" type="number" min="0" max="3650" value="${v.expiry_threshold_days ?? 30}" /></label>
        <p class="muted small" style="flex:2">O monitor fica “fora do ar” quando faltar menos que esse número de dias para vencer (e volta ao ar ao renovar).</p>
      </div>

      <div class="form-row">
        <label>Intervalo entre checks
          <select name="interval_seconds">
            ${[60, 300, 600, 1800, 3600].map((s) => `<option value="${s}" ${Number(v.interval_seconds) === s ? "selected" : ""}>${s === 60 ? "1 minuto" : s === 300 ? "5 minutos" : s === 600 ? "10 minutos" : s === 1800 ? "30 minutos" : "1 hora"}</option>`).join("")}
          </select>
        </label>
        <label>Timeout (s)<input name="timeout_seconds" type="number" min="1" max="30" value="${v.timeout_seconds}" /></label>
        <label>Alertar após N falhas<input name="failure_threshold" type="number" min="1" max="20" value="${v.failure_threshold}" /></label>
      </div>

      <div class="form-row">
        <label>Alertar se resposta passar de (ms) <span class="muted">vazio = nunca</span><input name="response_threshold_ms" type="number" min="50" max="600000" step="50" value="${v.response_threshold_ms ?? ""}" placeholder="ex.: 2000" /></label>
        <label>Repetir alerta se continuar fora do ar a cada (min) <span class="muted">0 = nunca</span><input name="reminder_minutes" type="number" min="0" max="10080" value="${v.reminder_minutes ?? 0}" /></label>
      </div>

      <label>Projeto (status page)
        <select name="project_id">
          ${projects.map((p: any) => `<option value="${p.id}" ${v.project_id === p.id ? "selected" : ""}>${esc(p.name)}</option>`).join("")}
        </select>
      </label>

      <label>Tags <span class="muted">(separadas por vírgula — filtrar no dashboard)</span>
        <input name="tags" type="text" maxlength="500" value="${esc(v.tags ?? "")}" placeholder="produção, cliente-x" />
      </label>

      <fieldset class="fieldset">
        <legend>Alertas</legend>
        <label class="check-label"><input type="checkbox" name="alert_enabled" ${v.alert_enabled ? "checked" : ""} /> Ativar alertas de queda/recuperação</label>
        <label><span class="label-head">Email para alertas <span class="muted">(separados por vírgula; requer Email Service configurado)</span></span>
          <input name="alert_email" type="text" value="${esc(v.alert_email ?? "")}" placeholder="ops@empresa.com" /></label>
        <label><span class="label-head">Slack — webhook URL ${v.alerts_configured?.slack ? '<span class="pill pill-up">configurado</span>' : ""}<span class="muted">(deixe vazio/edite só se for trocar)</span></span>
          <input name="slack_webhook_url" type="password" autocomplete="new-password" placeholder="https://hooks.slack.com/services/…" /></label>
        <label><span class="label-head">Discord — webhook URL ${v.alerts_configured?.discord ? '<span class="pill pill-up">configurado</span>' : ""}<span class="muted">(deixe vazio/edite só se for trocar)</span></span>
          <input name="discord_webhook_url" type="password" autocomplete="new-password" placeholder="https://discord.com/api/webhooks/…" /></label>
        <label><span class="label-head">Telegram — chat_id ${v.alerts_configured?.telegram ? '<span class="pill pill-up">configurado</span>' : ""}</span>
          <input name="telegram_chat_id" type="text" value="${esc(v.telegram_chat_id ?? "")}" placeholder="-1001234567890" /></label>
        <label><span class="label-head">Webhook genérico (POST JSON) ${v.alerts_configured?.webhook ? '<span class="pill pill-up">configurado</span>' : ""}<span class="muted">(deixe vazio/edite só se for trocar)</span></span>
          <input name="webhook_url" type="url" autocomplete="new-password" placeholder="https://seu-sistema.com/hooks/pingtron" /></label>
        <label><span class="label-head">PagerDuty — routing key (Events API v2) ${v.alerts_configured?.pagerduty ? '<span class="pill pill-up">configurado</span>' : ""}<span class="muted">(Services → Integrations → Events API)</span></span>
          <input name="pagerduty_routing_key" type="password" autocomplete="new-password" placeholder="chave de integração do serviço" /></label>
        <p class="muted small">URLs de webhook são segredos: nunca são exibidas de volta pela API. Para remover um canal na edição, limpe o campo e salve com o campo explicitamente vazio via API.</p>
      </fieldset>

      <div class="alert-error" id="form-error" hidden></div>
      <button class="btn btn-primary btn-block" type="submit">${isEdit ? "Salvar alterações" : "Criar monitor"}</button>
    </form>`;

  root.innerHTML = shell(content, isEdit ? "" : "new", me.email);
  bindShell(root);

  // Headers salvos (JSON no banco) viram linhas "Nome: Valor" para edição.
  const headersInput = root.querySelector<HTMLTextAreaElement>("#headers-input")!;
  const headersError = root.querySelector<HTMLElement>("#headers-error")!;
  try {
    const savedHeaders: unknown = JSON.parse(v.headers_json || "{}");
    if (savedHeaders && typeof savedHeaders === "object" && !Array.isArray(savedHeaders)) {
      headersInput.value = formatHeaderLines(
        Object.fromEntries(
          Object.entries(savedHeaders as Record<string, unknown>).filter(
            ([, val]) => typeof val === "string",
          ) as Array<[string, string]>,
        ),
      );
    }
  } catch {
    /* headers salvos ilegíveis: campo começa vazio */
  }
  const bodyInput = root.querySelector<HTMLTextAreaElement>("#body-input")!;
  bodyInput.value = v.body_text ?? "";

  const typeSelect = root.querySelector<HTMLSelectElement>("#type-select")!;
  const methodSelect = root.querySelector<HTMLSelectElement>("#method-select")!;
  const toggleFields = () => {
    const t = typeSelect.value;
    const show = (id: string, on: boolean) => {
      const el = root.querySelector<HTMLElement>(`#${id}`);
      if (el) el.hidden = !on;
    };
    show("http-fields", t === "http" || t === "keyword");
    show("headers-fields", t === "http" || t === "keyword");
    show("keyword-fields", t === "keyword");
    show("tcp-fields", t === "tcp");
    show("dns-fields", t === "dns");
    show("heartbeat-fields", t === "heartbeat");
    show("expiry-fields", t === "domain_expiry" || t === "ssl_expiry");
    const help = root.querySelector<HTMLElement>("#target-help");
    if (help) help.textContent = TARGET_HELP[t] ?? "";
    const targetInput = root.querySelector<HTMLInputElement>("#target-input");
    if (targetInput) targetInput.required = t !== "heartbeat";
    updateBodyField();
  };
  const updateBodyField = () => {
    const withBody = BODY_METHODS.has((methodSelect.value || "GET").toUpperCase());
    const wrap = root.querySelector<HTMLElement>("#body-field-wrap");
    const bodyHelp = root.querySelector<HTMLElement>("#body-help");
    if (wrap) wrap.hidden = !withBody;
    if (bodyHelp) bodyHelp.textContent = withBody ? "" : "";
  };
  typeSelect.addEventListener("change", toggleFields);
  methodSelect.addEventListener("change", updateBodyField);
  toggleFields();

  // Validação ao vivo das linhas de header (mesma regra do backend).
  headersInput.addEventListener("input", () => {
    try {
      parseHeaderLines(headersInput.value);
      headersError.hidden = true;
      headersError.textContent = "";
    } catch (err) {
      headersError.hidden = false;
      headersError.textContent = err instanceof Error ? err.message : "Header inválido";
    }
  });

  root.querySelector<HTMLFormElement>("#monitor-form")?.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const form = ev.target as HTMLFormElement;
    const data = new FormData(form);
    const get = (k: string) => String(data.get(k) ?? "").trim();
    const int = (k: string, fallback: number) => {
      const n = Number(get(k));
      return Number.isFinite(n) && get(k) !== "" ? Math.floor(n) : fallback;
    };

    const payload: Record<string, unknown> = {
      name: get("name"),
      type: get("type"),
      target: get("target"),
      interval_seconds: int("interval_seconds", 300),
      timeout_seconds: int("timeout_seconds", 10),
      failure_threshold: int("failure_threshold", 1),
      response_threshold_ms: get("response_threshold_ms") === "" ? null : int("response_threshold_ms", 0),
      reminder_minutes: int("reminder_minutes", 0),
      tags: get("tags"),
      alert_enabled: form.elements.namedItem("alert_enabled") instanceof HTMLInputElement && (form.elements.namedItem("alert_enabled") as HTMLInputElement).checked,
      project_id: get("project_id") || undefined,
    };
    const type = get("type");
    const errBox = root.querySelector<HTMLElement>("#form-error")!;
    if (type === "http" || type === "keyword") {
      payload.http_method = get("http_method");
      payload.expected_status_min = int("expected_status_min", 200);
      payload.expected_status_max = int("expected_status_max", 399);
      // Linhas "Nome: Valor" -> objeto JSON (validado aqui e no servidor).
      try {
        payload.headers_json = parseHeaderLines(headersInput.value);
      } catch (err) {
        errBox.hidden = false;
        errBox.textContent = err instanceof Error ? err.message : "Headers inválidos";
        return;
      }
      // Body só vale para métodos com corpo; GET/HEAD: limpa para não acumular lixo.
      payload.body_text = BODY_METHODS.has((payload.http_method as string).toUpperCase())
        ? bodyInput.value || null
        : null;
    }
    if (type === "keyword") {
      payload.keyword = get("keyword");
      payload.keyword_negated = (form.elements.namedItem("keyword_negated") as HTMLInputElement)?.checked ?? false;
      payload.keyword_case_sensitive = (form.elements.namedItem("keyword_case_sensitive") as HTMLInputElement)?.checked ?? false;
    }
    if (type === "tcp") {
      const p = get("port");
      payload.port = p ? Number(p) : null;
    }
    if (type === "dns") payload.dns_record_type = get("dns_record_type");
    if (type === "heartbeat") {
      payload.heartbeat_period_seconds = int("heartbeat_period_seconds", 300);
      payload.heartbeat_grace_seconds = int("heartbeat_grace_seconds", 60);
    }
    if (type === "domain_expiry" || type === "ssl_expiry") {
      payload.expiry_threshold_days = int("expiry_threshold_days", 30);
    }
    payload.alert_email = get("alert_email") || null;
    payload.telegram_chat_id = get("telegram_chat_id") || null;
    // Secrets: only send when filled (blank = keep existing on edit).
    const slack = get("slack_webhook_url");
    if (slack) payload.slack_webhook_url = slack;
    const discord = get("discord_webhook_url");
    if (discord) payload.discord_webhook_url = discord;
    const webhook = get("webhook_url");
    if (webhook) payload.webhook_url = webhook;
    const pdKey = get("pagerduty_routing_key");
    if (pdKey) payload.pagerduty_routing_key = pdKey;

    try {
      const saved = isEdit
        ? await api(`/monitors/${encodeURIComponent(monitor.id)}`, "PUT", payload)
        : await api("/monitors", "POST", payload);
      toast(isEdit ? "Monitor atualizado" : "Monitor criado — primeiro check no próximo minuto");
      navigate(`/app/monitors/${saved.id}`);
    } catch (err) {
      errBox.hidden = false;
      errBox.textContent = err instanceof Error ? err.message : "Erro ao salvar";
    }
  });
}

export async function renderProjects(root: HTMLElement, me: any): Promise<void> {
  const projects = await api("/projects").catch(() => []);
  const origin = window.location.origin;
  const membersByProject: Record<string, any[]> = {};
  await Promise.all(
    projects.map(async (p: any) => {
      try {
        membersByProject[p.id] = await api(`/projects/${encodeURIComponent(p.id)}/members`);
      } catch {
        membersByProject[p.id] = [];
      }
    }),
  );

  const content = `
    <div class="page-head"><div><h1>Projetos &amp; Status Pages</h1>
    <p class="muted">Cada projeto é uma status page pública compartilhável.</p></div></div>

    <form id="project-form" class="card form">
      <div class="form-row">
        <label style="flex:1">Novo projeto<input name="name" required maxlength="120" placeholder="Ex.: Site institucional" /></label>
        <button class="btn btn-primary" type="submit">Criar projeto</button>
      </div>
      <label>Descrição <span class="muted">(opcional — aparece na status page pública)</span>
        <input name="description" maxlength="500" placeholder="Ex.: Sistemas críticos do tribunal — PJe, eproc…" />
      </label>
    </form>

    <div class="project-list">
      ${projects.map((p: any) => `
      <section class="card" data-project="${p.id}">
        <div class="monitor-head">
          <div><strong>${esc(p.name)}</strong><div class="muted small">${esc(p.description ?? "")} · ${p.monitors_count ?? 0} monitores${p.my_role && p.my_role !== "owner" ? ` · meu papel: ${esc(p.my_role)}` : ""}</div></div>
          <span class="pill ${p.is_public ? "pill-up" : "pill-none"}">${p.is_public ? "Pública" : "Privada"}</span>
        </div>
        <div class="copy-row">
          <code class="copy-box">${esc(`${origin}/status/${p.public_token}`)}</code>
          <button class="btn btn-ghost btn-sm" data-copy="${esc(`${origin}/status/${p.public_token}`)}" type="button">Copiar</button>
          <a class="btn btn-ghost btn-sm" href="/status/${esc(p.public_token)}">Abrir</a>
        <a class="btn btn-ghost btn-sm" href="/status/${esc(p.public_token)}/tv" target="_blank" rel="noopener">Modo TV</a>
        </div>
        <form class="project-edit form" data-edit-project="${p.id}" hidden>
          <div class="form-row">
            <label style="flex:1">Nome<input name="name" required maxlength="120" value="${esc(p.name)}" /></label>
          </div>
          <label>Descrição <span class="muted">(opcional — aparece na status page pública)</span>
            <input name="description" maxlength="500" value="${esc(p.description ?? "")}" placeholder="Ex.: Sistemas críticos…" />
          </label>
          <div class="head-actions">
            <button class="btn btn-primary btn-sm" type="submit">Salvar</button>
            <button class="btn btn-ghost btn-sm" type="button" data-cancel-edit="${p.id}">Cancelar</button>
          </div>
        </form>
        <div class="head-actions">
          ${p.is_owner || p.my_role === "editor" ? `<button class="btn btn-ghost btn-sm" data-edit-toggle="${p.id}" type="button">Editar nome/descrição</button>` : ""}
          ${p.is_owner ? `<button class="btn btn-ghost btn-sm" data-toggle-public="${p.id}" type="button">${p.is_public ? "Tornar privada" : "Tornar pública"}</button>
          <button class="btn btn-ghost btn-sm" data-rotate="${p.id}" type="button">Rotacionar token</button>` : ""}
          <button class="btn btn-ghost btn-sm" data-report-project="${p.id}" type="button">Relatório SLA (CSV)</button>
          ${p.is_owner ? `<button class="btn btn-danger btn-sm" data-delete-project="${p.id}" type="button">Excluir projeto</button>` : ""}
        </div>
        ${(membersByProject[p.id]?.length || p.is_owner) ? `
        <div class="members-block">
          <strong class="small">Equipe</strong>
          ${(membersByProject[p.id] ?? []).map((mm: any) => `<span class="member-row"><span class="mono">${esc(mm.email)}</span><span class="pill ${mm.role === "editor" ? "pill-upd" : "pill-none"}">${mm.role}</span>${p.is_owner ? `<button class="btn btn-ghost btn-sm" data-remove-member="${p.id}:${mm.user_id}" type="button">Remover</button>` : ""}</span>`).join("")}
          ${p.is_owner ? `<form class="form-row" data-invite-form="${p.id}"><input type="email" name="email" required placeholder="email@empresa.com" aria-label="Email do convidado" /><select name="role" aria-label="Papel"><option value="viewer">Visualizador</option><option value="editor">Editor</option></select><button class="btn btn-ghost btn-sm" type="submit">Convidar</button></form>` : ""}
        </div>` : ""}
      </section>`).join("")}
    </div>`;

  root.innerHTML = shell(content, "projects", me.email);
  bindShell(root);

  root.querySelector<HTMLFormElement>("#project-form")?.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const form = ev.target as HTMLFormElement;
    const name = ((form.elements.namedItem("name") as HTMLInputElement)?.value ?? "").trim();
    const description = ((form.elements.namedItem("description") as HTMLInputElement)?.value ?? "").trim();
    try {
      await api("/projects", "POST", { name, description });
      toast("Projeto criado");
      await renderProjects(root, me);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Erro ao criar projeto", "err");
    }
  });

  // Editar nome/descrição (toggle por card; salva via PUT /projects/:id)
  root.querySelectorAll<HTMLElement>("[data-edit-toggle]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const form = root.querySelector<HTMLFormElement>(`form[data-edit-project="${btn.dataset.editToggle}"]`);
      if (!form) return;
      form.hidden = !form.hidden;
      if (!form.hidden) form.querySelector<HTMLInputElement>('input[name="name"]')?.focus();
    });
  });
  root.querySelectorAll<HTMLElement>("[data-cancel-edit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const form = root.querySelector<HTMLFormElement>(`form[data-edit-project="${btn.dataset.cancelEdit}"]`);
      if (form) form.hidden = true;
    });
  });
  root.querySelectorAll<HTMLFormElement>("form[data-edit-project]").forEach((form) => {
    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const id = form.dataset.editProject!;
      const name = ((form.elements.namedItem("name") as HTMLInputElement)?.value ?? "").trim();
      const description = ((form.elements.namedItem("description") as HTMLInputElement)?.value ?? "").trim();
      try {
        await api(`/projects/${encodeURIComponent(id)}`, "PUT", { name, description });
        toast("Projeto atualizado");
        await renderProjects(root, me);
      } catch (err) {
        toast(err instanceof Error ? err.message : "Erro ao atualizar projeto", "err");
      }
    });
  });

  root.querySelectorAll<HTMLElement>("[data-copy]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(btn.dataset.copy ?? "");
        toast("Link copiado");
      } catch {
        toast("Copie manualmente o link exibido", "err");
      }
    });
  });
  root.querySelectorAll<HTMLElement>("[data-toggle-public]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.togglePublic!;
      const project = projects.find((p: any) => p.id === id);
      await api(`/projects/${encodeURIComponent(id)}/status-page`, "PUT", { is_public: !project?.is_public });
      toast("Status page atualizada");
      await renderProjects(root, me);
    });
  });
  root.querySelectorAll<HTMLElement>("[data-rotate]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!confirm("Rotacionar o token público invalida links/status embeds antigos. Continuar?")) return;
      await api(`/projects/${encodeURIComponent(btn.dataset.rotate!)}/status-page/rotate-token`, "POST", {});
      toast("Token rotacionado");
      await renderProjects(root, me);
    });
  });
  root.querySelectorAll<HTMLElement>("[data-report-project]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await downloadCsv(`/projects/${encodeURIComponent(btn.dataset.reportProject!)}/report.csv?days=30`, "pingtron-sla-projeto-30d.csv");
      } catch (err) {
        toast(err instanceof Error ? err.message : "Erro ao gerar relatório", "err");
      }
    });
  });
  root.querySelectorAll<HTMLFormElement>("[data-invite-form]").forEach((form) => {
    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const projectId = form.dataset.inviteForm!;
      const email = (form.elements.namedItem("email") as HTMLInputElement).value.trim();
      const role = (form.elements.namedItem("role") as HTMLSelectElement).value;
      try {
        await api(`/projects/${encodeURIComponent(projectId)}/members`, "POST", { email, role });
        toast("Membro convidado");
        await renderProjects(root, me);
      } catch (err) {
        toast(err instanceof Error ? err.message : "Erro ao convidar", "err");
      }
    });
  });
  root.querySelectorAll<HTMLElement>("[data-remove-member]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const [projectId, userId] = (btn.dataset.removeMember ?? "").split(":");
      if (!confirm("Remover este membro do projeto?")) return;
      try {
        await api(`/projects/${encodeURIComponent(projectId!)}/members/${encodeURIComponent(userId!)}`, "DELETE");
        toast("Membro removido");
        await renderProjects(root, me);
      } catch (err) {
        toast(err instanceof Error ? err.message : "Erro ao remover membro", "err");
      }
    });
  });
  root.querySelectorAll<HTMLElement>("[data-delete-project]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!confirm("Excluir este projeto e todos os monitores dele? Não dá para desfazer.")) return;
      await api(`/projects/${encodeURIComponent(btn.dataset.deleteProject!)}`, "DELETE");
      toast("Projeto excluído");
      await renderProjects(root, me);
    });
  });
}

export async function renderSettings(root: HTMLElement, me: any): Promise<void> {
  const [usage, windows] = await Promise.all([
    api("/me/usage").catch(() => null),
    api("/maintenance").catch(() => []),
  ]);
  const projects = await api("/projects").catch(() => []);
  const monitors = await api("/monitors").catch(() => []);
  const oauthAccounts = await api("/me/oauth").catch(() => []);

  const content = `
    <div class="page-head"><div><h1>Configurações</h1><p class="muted">Conta, API key e manutenção agendada.</p></div></div>

    <section class="card">
      <h2>Conta</h2>
      <dl class="dl-grid">
        <dt>Email</dt><dd class="mono">${esc(me.email)}</dd>
        <dt>Email confirmado</dt><dd>${me.email_verified ? '<span class="pill pill-up">confirmado</span>' : '<span class="pill pill-upd">pendente</span> <button class="btn btn-ghost btn-sm" id="resend-verification-btn" type="button">Reenviar confirmação</button>'}</dd>
        <dt>API key</dt><dd class="mono">${esc(me.api_key_prefix ?? "—")}… ${me.has_api_key ? '<span class="pill pill-up">ativa</span>' : ""}</dd>
        <dt>Uso</dt><dd>${usage ? `${usage.monitors}/${usage.monitors_limit} monitores · ${usage.projects} projetos · ${usage.checks_24h} checks/24h` : "—"}</dd>
      </dl>
      <div class="copy-row">
        <code class="copy-box">Authorization: Bearer ptk_…</code>
        <button class="btn btn-danger btn-sm" id="rotate-key-btn" type="button">Rotacionar API key</button>
      </div>
      <div style="border-top:1px solid var(--border);margin-top:1rem;padding-top:1rem">
        <p><strong>Autenticação em duas etapas (2FA)</strong> — ${me.two_factor_enabled ? '<span class="pill pill-up">ativa</span>' : '<span class="pill pill-none">desativada</span>'}</p>
        ${me.two_factor_enabled
          ? `<button class="btn btn-ghost btn-sm" id="totp-disable-toggle" type="button">Desativar 2FA</button>
             <form id="totp-disable-form" class="form" hidden style="margin-top:.8rem">
               <label>Senha atual<input type="password" name="password" required autocomplete="current-password" /></label>
               <label>Código do autenticador ou de backup<input type="text" name="code" required autocomplete="one-time-code" placeholder="123456" /></label>
               <button class="btn btn-danger" type="submit">Desativar 2FA</button>
             </form>`
          : `<p class="muted small">Ative para exigir um código do autenticador (Google/Microsoft Authenticator etc.) além da senha no login.</p>
             <button class="btn btn-ghost btn-sm" id="totp-setup-btn" type="button">Configurar 2FA</button>
             <div id="totp-setup-box" class="api-key-box" hidden style="margin-top:.8rem"></div>`}
      </div>
      <div id="new-key-box" hidden class="api-key-box"></div>
      <div style="border-top:1px solid var(--border);margin-top:1rem;padding-top:1rem">
        <p><strong>Seus dados</strong> <span class="muted small">(direitos LGPD — <a href="/privacidade">política de privacidade</a>)</span></p>
        <div class="copy-row">
          <button class="btn btn-ghost btn-sm" id="export-data-btn" type="button">Exportar meus dados (JSON)</button>
        </div>
        <form id="change-email-form" class="form" style="max-width:420px">
          <label>Trocar email da conta<input type="email" name="new_email" required autocomplete="email" placeholder="novo@empresa.com" /></label>
          <button class="btn btn-ghost btn-sm" type="submit">Enviar confirmação ao novo email</button>
          <p class="muted small">A troca só acontece depois que o novo endereço confirmar pelo link enviado.</p>
        </form>
      </div>
      <div style="border-top:1px solid var(--border);margin-top:1rem;padding-top:1rem">
        <p><strong>Contas vinculadas</strong></p>
        ${["google", "github"].map((prov) => {
          const linked = oauthAccounts.find((a: any) => a.provider === prov);
          return linked
            ? `<span class="member-row"><span class="mono">${prov}</span><span class="mono muted">${esc(linked.email ?? "")}</span><button class="btn btn-ghost btn-sm" data-unlink="${prov}" type="button">Desvincular</button></span>`
            : `<span class="member-row"><span class="mono">${prov}</span><a class="btn btn-ghost btn-sm" href="/api/v1/auth/oauth/${prov}/start">Vincular</a></span>`;
        }).join("")}
        ${me.has_password === false ? `<form id="set-password-form" class="form" style="margin-top:.8rem"><label>Nova senha (conta social sem senha)<input type="password" name="new_password" required minlength="8" autocomplete="new-password" /></label><button class="btn btn-primary btn-sm" type="submit">Definir senha</button></form>` : ""}
      </div>
      <p class="muted small">Use a API key para integrar o Pingtron aos seus sistemas (mesmos endpoints, sem JWT).</p>
    </section>

    <section class="card">
      <h2>Segurança da conta</h2>
      <form id="change-password-form" class="form">
        <label>Senha atual<input type="password" name="current_password" required autocomplete="current-password" minlength="8" /></label>
        <label>Nova senha (mín. 8 caracteres)<input type="password" name="new_password" required autocomplete="new-password" minlength="8" /></label>
        <div class="alert-error" id="pw-error" hidden></div>
        <div class="api-key-box" id="pw-ok" hidden></div>
        <button class="btn btn-primary" type="submit">Trocar senha</button>
        <p class="muted small">Ao trocar, todas as sessões e a API key são invalidadas — entre de novo com a nova senha e gere uma nova chave se precisar.</p>
      </form>
      <div style="border-top:1px solid var(--border);margin-top:1rem;padding-top:1rem">
        <h2 style="color:var(--red)">Excluir conta</h2>
        <p class="muted small">Apaga sua conta, projetos, monitores, históricos e alertas. Não há como desfazer.</p>
        <form id="delete-account-form" class="form">
          <label>Confirme com sua senha<input type="password" name="password" required autocomplete="current-password" /></label>
          <div class="alert-error" id="del-error" hidden></div>
          <button class="btn btn-danger" type="submit">Excluir minha conta</button>
        </form>
      </div>
    </section>

    <section class="card">
      <h2>Janelas de manutenção</h2>
      <p class="muted">Durante a janela, checks do alvo são pulados — sem incidentes nem alertas falsos.</p>
      <form id="maintenance-form" class="form">
        <label>Título<input name="title" required maxlength="160" placeholder="Deploy / migração" /></label>
        <div class="form-row">
          <label>Projeto
            <select name="project_id"><option value="">— (usar monitor)</option>${projects.map((p: any) => `<option value="${p.id}">${esc(p.name)}</option>`).join("")}</select>
          </label>
          <label>Monitor
            <select name="monitor_id"><option value="">— (usar projeto)</option>${monitors.map((m: any) => `<option value="${m.id}">${esc(m.name)}</option>`).join("")}</select>
          </label>
        </div>
        <div class="form-row">
          <label>Início<input name="starts_at" type="datetime-local" required /></label>
          <label>Fim<input name="ends_at" type="datetime-local" required /></label>
        </div>
        <button class="btn btn-primary" type="submit">Agendar manutenção</button>
      </form>
      <div class="maintenance-list">
        ${(windows as any[]).map((w: any) => `
          <div class="maintenance-row">
            <div><strong>${esc(w.title)}</strong><div class="muted small">${fmtDate(w.starts_at)} → ${fmtDate(w.ends_at)}</div></div>
            <button class="btn btn-danger btn-sm" data-delete-window="${w.id}" type="button">Remover</button>
          </div>`).join("") || '<p class="muted">Nenhuma janela agendada.</p>'}
      </div>
    </section>`;

  root.innerHTML = shell(content, "settings", me.email);
  bindShell(root);

  root.querySelector("#resend-verification-btn")?.addEventListener("click", async () => {
    try {
      await api("/me/resend-verification", "POST", {});
      toast("Email de confirmação reenviado. Confira a caixa de entrada (e o spam).");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Erro ao reenviar confirmação", "err");
    }
  });
  root.querySelector("#export-data-btn")?.addEventListener("click", async () => {
    try {
      await downloadCsv("/me/export", "pingtron-meus-dados.json");
      toast("Exportação baixada");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Erro ao exportar dados", "err");
    }
  });
  root.querySelector<HTMLFormElement>("#change-email-form")?.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const form = ev.target as HTMLFormElement;
    const newEmail = (form.elements.namedItem("new_email") as HTMLInputElement).value.trim();
    try {
      await api("/me/change-email", "POST", { new_email: newEmail });
      toast("Confirmação enviada ao novo email. A troca vale após clicar no link de lá.");
      form.reset();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Erro ao pedir troca de email", "err");
    }
  });
  root.querySelectorAll<HTMLElement>("[data-unlink]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!confirm(`Desvincular ${btn.dataset.unlink} desta conta?`)) return;
      try {
        await api(`/me/oauth/${encodeURIComponent(btn.dataset.unlink!)}`, "DELETE");
        toast("Conta desvinculada");
        await renderSettings(root, await api("/me"));
      } catch (err) {
        toast(err instanceof Error ? err.message : "Erro ao desvincular", "err");
      }
    });
  });
  root.querySelector<HTMLFormElement>("#set-password-form")?.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const form = ev.target as HTMLFormElement;
    const newPassword = (form.elements.namedItem("new_password") as HTMLInputElement).value;
    try {
      await api("/me/set-password", "POST", { new_password: newPassword });
      toast("Senha definida");
      await renderSettings(root, await api("/me"));
    } catch (err) {
      toast(err instanceof Error ? err.message : "Erro ao definir senha", "err");
    }
  });
  root.querySelector("#totp-setup-btn")?.addEventListener("click", async () => {
    try {
      const data = await api("/me/2fa/setup", "POST", {});
      const box = root.querySelector<HTMLElement>("#totp-setup-box")!;
      box.hidden = false;
      box.innerHTML = `<strong>Escaneie ou digite a chave no seu autenticador:</strong>
        <code>${esc(data.secret)}</code>
        <span class="small">URI: ${esc(data.otpauth_uri)}</span>
        <strong>Códigos de backup (guarde num lugar seguro — uso único):</strong>
        <code>${esc((data.backup_codes ?? []).join("  "))}</code>
        <label style="color:inherit">Código de 6 dígitos para confirmar<input type="text" id="totp-confirm-code" autocomplete="one-time-code" placeholder="123456" /></label>
        <button class="btn btn-primary btn-sm" id="totp-confirm-btn" type="button">Confirmar ativação</button>`;
      box.querySelector("#totp-confirm-btn")?.addEventListener("click", async () => {
        const code = (box.querySelector<HTMLInputElement>("#totp-confirm-code")?.value ?? "").trim();
        try {
          await api("/me/2fa/enable", "POST", { code });
          toast("2FA ativado!");
          await renderSettings(root, me);
        } catch (err) {
          toast(err instanceof Error ? err.message : "Código inválido", "err");
        }
      });
    } catch (err) {
      toast(err instanceof Error ? err.message : "Erro ao iniciar configuração do 2FA", "err");
    }
  });
  root.querySelector("#totp-disable-toggle")?.addEventListener("click", () => {
    const form = root.querySelector<HTMLFormElement>("#totp-disable-form");
    if (form) form.hidden = !form.hidden;
  });
  root.querySelector<HTMLFormElement>("#totp-disable-form")?.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const form = ev.target as HTMLFormElement;
    const password = (form.elements.namedItem("password") as HTMLInputElement).value;
    const code = (form.elements.namedItem("code") as HTMLInputElement).value;
    try {
      await api("/me/2fa/disable", "POST", { password, code });
      toast("2FA desativado");
      await renderSettings(root, me);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Erro ao desativar 2FA", "err");
    }
  });
  root.querySelector("#rotate-key-btn")?.addEventListener("click", async () => {
    if (!confirm("Rotacionar a API key invalida a chave atual em todas as integrações. Continuar?")) return;
    try {
      const data = await api("/me/api-key/rotate", "POST", {});
      const box = root.querySelector<HTMLElement>("#new-key-box")!;
      box.hidden = false;
      box.innerHTML = `<strong>Nova API key (guarde agora):</strong><code>${esc(data.api_key)}</code>`;
      toast("API key rotacionada");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Erro ao rotacionar", "err");
    }
  });

  root.querySelector<HTMLFormElement>("#change-password-form")?.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const form = ev.target as HTMLFormElement;
    const current = ((form.elements.namedItem("current_password") as HTMLInputElement)?.value ?? "");
    const next = ((form.elements.namedItem("new_password") as HTMLInputElement)?.value ?? "");
    const errBox = root.querySelector<HTMLElement>("#pw-error")!;
    const okBox = root.querySelector<HTMLElement>("#pw-ok")!;
    errBox.hidden = true; okBox.hidden = true;
    try {
      await api("/me/change-password", "POST", { current_password: current, new_password: next });
      setAccessToken(null);
      okBox.hidden = false;
      okBox.textContent = "Senha trocada. Você será desconectado — entre novamente com a nova senha.";
      setTimeout(() => navigate("/login"), 1500);
    } catch (err) {
      errBox.hidden = false;
      errBox.textContent = err instanceof Error ? err.message : "Erro ao trocar a senha";
    }
  });

  root.querySelector<HTMLFormElement>("#delete-account-form")?.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const form = ev.target as HTMLFormElement;
    const password = ((form.elements.namedItem("password") as HTMLInputElement)?.value ?? "");
    const errBox = root.querySelector<HTMLElement>("#del-error")!;
    if (!confirm("Excluir sua conta e todos os dados? Esta ação não pode ser desfeita.")) return;
    errBox.hidden = true;
    try {
      await api("/me", "DELETE", { password });
      setAccessToken(null);
      toast("Conta excluída");
      navigate("/");
    } catch (err) {
      errBox.hidden = false;
      errBox.textContent = err instanceof Error ? err.message : "Erro ao excluir a conta";
    }
  });

  root.querySelector<HTMLFormElement>("#maintenance-form")?.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const form = ev.target as HTMLFormElement;
    const data = new FormData(form);
    const get = (k: string) => String(data.get(k) ?? "");
    try {
      await api("/maintenance", "POST", {
        title: get("title"),
        project_id: get("project_id") || null,
        monitor_id: get("monitor_id") || null,
        starts_at: new Date(get("starts_at")).toISOString(),
        ends_at: new Date(get("ends_at")).toISOString(),
      });
      toast("Janela de manutenção agendada");
      await renderSettings(root, me);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Erro ao agendar", "err");
    }
  });

  root.querySelectorAll<HTMLElement>("[data-delete-window]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await api(`/maintenance/${encodeURIComponent(btn.dataset.deleteWindow!)}`, "DELETE");
      toast("Janela removida");
      await renderSettings(root, me);
    });
  });
}
