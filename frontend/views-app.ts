import { api, downloadCsv, ensureSession, esc, fmtAgo, fmtDate, isLoggedIn, logout, relativeDate } from "./api";
import { drawResponseChart } from "./charts";
import { appShell, navigate, toast } from "./views-public";
import { renderMonitorForm, renderProjects, renderSettings } from "./views-forms";

const shell = appShell;

function bindShell(root: HTMLElement): void {
  root.querySelector("#logout-btn")?.addEventListener("click", async () => {
    await logout();
    navigate("/");
  });
}

function statusPill(m: any): string {
  if (m.is_paused) return `<span class="pill pill-paused">Pausado</span>`;
  if (m.status === true && m.is_slow) return `<span class="pill pill-upd">Lento</span>`;
  if (m.status === true) return `<span class="pill pill-up">Up</span>`;
  if (m.status === false) return `<span class="pill pill-down">Down</span>`;
  return `<span class="pill pill-none">Aguardando</span>`;
}

const TYPE_LABEL: Record<string, string> = {
  http: "HTTP",
  keyword: "Keyword",
  tcp: "TCP/Porta",
  dns: "DNS",
  heartbeat: "Heartbeat",
  domain_expiry: "Expiração de domínio",
  ssl_expiry: "Expiração de SSL",
};

async function renderDashboard(root: HTMLElement, me: any): Promise<void> {
  root.innerHTML = `<main class="auth-wrap"><p class="muted">Carregando monitores…</p></main>`;
  const [monitors, usage] = await Promise.all([api("/monitors"), api("/me/usage").catch(() => null)]);
  const up = monitors.filter((m: any) => m.status === true && !m.is_paused).length;
  const down = monitors.filter((m: any) => m.status === false && !m.is_paused).length;
  const paused = monitors.filter((m: any) => m.is_paused).length;

  const content = `
    <div class="page-head">
      <div><h1>Dashboard</h1><p class="muted">${esc(me.email)} · ${usage ? `${usage.monitors}/${usage.monitors_limit} monitores · ${usage.checks_24h ?? 0} checks/24h` : ""}</p></div>
      <a class="btn btn-primary" href="/app/monitors/new"><span class="btn-icon" aria-hidden="true">+</span>Novo monitor</a>
    </div>
    <div class="overview-strip ${down ? "is-down" : "is-ok"}">
      <div class="overview-status"><span class="dot ${down ? "dot-down" : "dot-up"}"></span><strong>${down ? `${down} monitor${down > 1 ? "es" : ""} fora do ar` : monitors.length ? "Todos os monitores operacionais" : "Nenhum monitor cadastrado"}</strong></div>
      <span class="muted small">Checks automáticos a cada minuto</span>
    </div>
    <div class="stat-grid">
      <div class="card stat"><span class="stat-label">Total de monitores</span><strong class="stat-value">${monitors.length}</strong></div>
      <div class="card stat green"><span class="stat-label">Online</span><strong class="stat-value">${up}</strong></div>
      <div class="card stat red"><span class="stat-label">Offline</span><strong class="stat-value">${down}</strong></div>
      <div class="card stat blue"><span class="stat-label">Pausados</span><strong class="stat-value">${paused}</strong></div>
      <div class="card stat amber"><span class="stat-label">Incidentes abertos</span><strong class="stat-value">${usage?.open_incidents ?? 0}</strong></div>
    </div>
    <div class="toolbar">
      <input id="filter-input" type="search" placeholder="Filtrar por nome ou destino…" />
      <select id="status-filter">
        <option value="">Todos os status</option><option value="up">Up</option><option value="down">Down</option><option value="paused">Pausados</option>
      </select>
      ${(() => { const tags = [...new Set(monitors.flatMap((m: any) => (m.tags_list ?? []) as string[]))].sort(); return tags.length ? `<select id="tag-filter"><option value="">Todas as tags</option>${tags.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join("")}</select>` : ""; })()}
    </div>
    <div class="bulk-bar" id="bulk-bar" hidden>
      <strong id="bulk-count"></strong>
      <button class="btn btn-ghost btn-sm" id="bulk-pause" type="button">Pausar</button>
      <button class="btn btn-ghost btn-sm" id="bulk-resume" type="button">Retomar</button>
      <button class="btn btn-danger btn-sm" id="bulk-delete" type="button">Excluir</button>
      <button class="btn btn-ghost btn-sm" id="bulk-clear" type="button">Limpar seleção</button>
    </div>
    <div class="monitor-grid" id="monitor-grid">
      ${monitors.length === 0 ? `<div class="card empty"><h3>Nenhum monitor ainda</h3><p class="muted">Crie seu primeiro monitor para começar a receber alertas quando algo cair.</p><a class="btn btn-primary" href="/app/monitors/new">Criar monitor</a></div>` : ""}
    </div>`;

  root.innerHTML = shell(content, "dash", me.email);
  bindShell(root);

  const grid = root.querySelector<HTMLElement>("#monitor-grid")!;
  const renderCards = () => {
    const q = (root.querySelector<HTMLInputElement>("#filter-input")?.value ?? "").toLowerCase();
    const sf = root.querySelector<HTMLSelectElement>("#status-filter")?.value ?? "";
    const tf = root.querySelector<HTMLSelectElement>("#tag-filter")?.value ?? "";
    const filtered = monitors.filter((m: any) => {
      if (tf && !(m.tags_list ?? []).includes(tf)) return false;
      if (q && !`${m.name} ${m.target} ${m.type} ${(m.tags_list ?? []).join(" ")}`.toLowerCase().includes(q)) return false;
      if (sf === "up" && !(m.status === true && !m.is_paused)) return false;
      if (sf === "down" && !(m.status === false && !m.is_paused)) return false;
      if (sf === "paused" && !m.is_paused) return false;
      return true;
    });
    grid.innerHTML =
      monitors.length === 0
        ? `<div class="card empty"><h3>Nenhum monitor ainda</h3><p class="muted">Crie seu primeiro monitor para começar a receber alertas quando algo cair.</p><a class="btn btn-primary" href="/app/monitors/new">Criar monitor</a></div>`
        : filtered.length === 0
          ? `<div class="card empty"><p class="muted">Nenhum monitor neste filtro.</p></div>`
          : filtered
            .map(
              (m: any) => `
        <a class="card monitor-tile ${m.is_down ? "tile-down" : ""}" href="/app/monitors/${m.id}">
          <div class="tile-head">
            <span class="tile-check-wrap">${m.access_role === "viewer" ? "" : `<input type="checkbox" class="tile-check" data-id="${m.id}" aria-label="Selecionar ${esc(m.name)}" />`}<strong>${esc(m.name)}</strong></span>${statusPill(m)}
          </div>
          <div class="mono muted small">${esc(TYPE_LABEL[m.type] ?? m.type)} · ${esc(m.target || "—")}</div>
          <div class="tile-meta">
            <span>${m.last_response_time_ms ? `${m.last_response_time_ms}ms` : "—"}</span>
            <span>Uptime 30d <strong class="accent">${Number(m.uptime_30d ?? 0).toFixed(2)}%</strong></span>
          </div>
          <div class="muted small">Último check: ${relativeDate(m.last_checked_at)}${m.type === "heartbeat" ? ` · último sinal: ${relativeDate(m.last_heartbeat_at)}` : ""}</div>
          <div class="uptime-track" title="Uptime nos últimos 30 dias: ${Number(m.uptime_30d ?? 0).toFixed(2)}%"><span class="uptime-fill" style="width:${Math.min(100, Math.max(0, Number(m.uptime_30d ?? 0)))}%"></span></div>
          ${m.last_error && m.status === false ? `<div class="danger small">⚠ ${esc(m.last_error)}</div>` : ""}
        </a>`,
            )
            .join("");
  };
  renderCards();
  root.querySelector("#filter-input")?.addEventListener("input", renderCards);
  root.querySelector("#status-filter")?.addEventListener("change", renderCards);
  root.querySelector("#tag-filter")?.addEventListener("change", renderCards);

  // Bulk selection: checkboxes inside tiles (tiles are <a> — stop the click
  // from navigating, then reflect the selection in the bulk bar).
  const bulkBar = root.querySelector<HTMLElement>("#bulk-bar");
  const selectedIds = () =>
    [...grid.querySelectorAll<HTMLInputElement>(".tile-check:checked")].map((c) => c.dataset.id!).filter(Boolean);
  const updateBulkBar = () => {
    const ids = selectedIds();
    if (bulkBar) bulkBar.hidden = ids.length === 0;
    const count = root.querySelector<HTMLElement>("#bulk-count");
    if (count) count.textContent = `${ids.length} selecionado${ids.length > 1 ? "s" : ""}`;
  };
  grid.addEventListener("click", (ev) => {
    const check = (ev.target as HTMLElement).closest<HTMLInputElement>(".tile-check");
    if (!check) return;
    ev.preventDefault();
    ev.stopPropagation();
    check.checked = !check.checked;
    updateBulkBar();
  });
  const runBulk = async (action: "pause" | "resume" | "delete") => {
    const ids = selectedIds();
    if (!ids.length) return;
    if (action === "delete" && !confirm(`Excluir ${ids.length} monitor(es) e todo o histórico? Esta ação não pode ser desfeita.`)) return;
    try {
      const res = await api("/monitors/bulk", "POST", { ids, action });
      toast(action === "delete" ? `${res.affected} monitor(es) excluído(s)` : action === "pause" ? `${res.affected} monitor(es) pausado(s)` : `${res.affected} monitor(es) retomado(s)`);
      await renderDashboard(root, me);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Erro na ação em massa", "err");
    }
  };
  root.querySelector("#bulk-pause")?.addEventListener("click", () => void runBulk("pause"));
  root.querySelector("#bulk-resume")?.addEventListener("click", () => void runBulk("resume"));
  root.querySelector("#bulk-delete")?.addEventListener("click", () => void runBulk("delete"));
  root.querySelector("#bulk-clear")?.addEventListener("click", () => {
    grid.querySelectorAll<HTMLInputElement>(".tile-check").forEach((c) => (c.checked = false));
    updateBulkBar();
  });
}

async function renderMonitorDetail(root: HTMLElement, me: any, id: string, days = 30): Promise<void> {
  const m = await api(`/monitors/${encodeURIComponent(id)}`);
  const stats = await api(`/monitors/${encodeURIComponent(id)}/stats?days=${days}`).catch(() => null);
  const incidents = await api(`/monitors/${encodeURIComponent(id)}/incidents?limit=10`).catch(() => []);
  const checks = m.type === "heartbeat" ? [] : await api(`/monitors/${encodeURIComponent(id)}/checks?limit=${days === 90 ? 500 : 200}`).catch(() => []);
  const deliveries = await api(`/monitors/${encodeURIComponent(id)}/alert-deliveries?limit=10`).catch(() => []);
  const heartbeat = m.type === "heartbeat" ? await api(`/monitors/${encodeURIComponent(id)}/heartbeat-info`).catch(() => null) : null;
  const origin = window.location.origin;

  const content = `
    <a class="muted back-link" href="/app"><span class="btn-icon" aria-hidden="true">←</span>Voltar ao dashboard</a>
    <div class="page-head">
      <div>
        <h1>${esc(m.name)} ${statusPill(m)}</h1>
        <p class="mono muted">${esc(TYPE_LABEL[m.type] ?? m.type)} · ${esc(m.target || "(push — sem destino)")}</p>
      </div>
      <div class="head-actions">
        ${m.access_role === "viewer" ? "" : `<button class="btn btn-ghost" id="check-now-btn" type="button" ${m.type === "heartbeat" ? "disabled" : ""}><span class="btn-icon" aria-hidden="true">▶</span>Verificar agora</button>
        ${m.is_paused ? `<button class="btn btn-primary" id="resume-btn" type="button">Retomar</button>` : `<button class="btn btn-ghost" id="pause-btn" type="button">Pausar</button>`}
        <a class="btn btn-ghost" href="/app/monitors/${m.id}/edit">Editar</a>
        <button class="btn btn-ghost" id="clone-btn" type="button">Clonar</button>`}
        <button class="btn btn-ghost" id="report-btn" type="button">Relatório SLA (CSV)</button>
        ${m.access_role === "owner" ? `<button class="btn btn-danger" id="delete-btn" type="button">Excluir</button>` : ""}
      </div>
    </div>

    <div class="stat-grid">
      <div class="card stat green"><span class="stat-label">Uptime ${days}d</span><strong class="stat-value">${Number(stats?.uptime_percent ?? m.uptime_30d ?? 0).toFixed(2)}%</strong></div>
      <div class="card stat"><span class="stat-label">Resp. média</span><strong class="stat-value">${stats?.avg_response_time_ms ?? m.last_response_time_ms ?? 0}ms</strong></div>
      <div class="card stat blue"><span class="stat-label">Último check</span><strong class="stat-value small-v">${relativeDate(m.last_checked_at)}</strong></div>
      <div class="card stat amber"><span class="stat-label">Incidentes (${days}d)</span><strong class="stat-value">${stats?.total_incidents ?? 0}</strong><span class="muted small">downtime ${Math.round((stats?.downtime_seconds ?? 0) / 60)} min</span></div>
    </div>

    ${m.type === "heartbeat" && heartbeat ? `
    <section class="card">
      <h2>Heartbeat</h2>
      <p class="muted">Seu job deve chamar esta URL a cada <strong>${heartbeat.period_seconds}s</strong> (tolerância de ${heartbeat.grace_seconds}s). Se parar de pingar, o Pingtron abre um incidente e alerta.</p>
      <div class="copy-row">
        <code class="copy-box">${esc(heartbeat.ping_url)}</code>
        <button class="btn btn-ghost btn-sm" id="copy-hb" type="button">Copiar</button>
      </div>
      <p class="muted small">Último sinal: ${relativeDate(heartbeat.last_heartbeat_at)} · <button class="linklike" id="test-hb" type="button">simular um ping agora</button></p>
      <div class="head-actions">
        <button class="btn btn-danger btn-sm" id="rotate-hb-btn" type="button">Rotacionar token</button>
        <span class="muted small">Invalida a URL atual na hora — atualize seu job com a nova.</span>
      </div>
    </section>` : ""}

    ${m.type !== "heartbeat" ? `
    <section class="card">
      <div class="section-head"><h2>Tempo de resposta</h2><span class="muted small">últimos ${checks.length} checks</span>
        <span class="head-actions">${[7, 30, 90].map((d) => `<button class="btn btn-sm ${d === days ? "btn-primary" : "btn-ghost"}" type="button" data-days="${d}">${d}d</button>`).join("")}</span></div>
      <canvas id="resp-chart" class="chart"></canvas>
    </section>` : ""}

    <section class="card">
      <h2>Uptime diário (${days}d)</h2>
      <div class="daily-bars">
        ${(stats?.daily_30d ?? []).map((d: any) => {
          const cls = d.uptime_percent >= 99.9 ? "day-good" : d.uptime_percent >= 99 ? "day-warn" : d.uptime_percent > 0 ? "day-bad" : "day-none";
          return `<span class="day ${cls}" title="${esc(d.date)} — ${d.uptime_percent}% (${d.total} checks)"></span>`;
        }).join("") || '<span class="muted">Sem dados ainda.</span>'}
      </div>
    </section>

    <section class="card">
      <h2>Detalhes do monitor</h2>
      <dl class="dl-grid">
        <dt>Intervalo</dt><dd>${esc(String(m.interval_seconds))}s</dd>
        <dt>Timeout</dt><dd>${esc(String(m.timeout_seconds))}s</dd>
        ${m.type === "http" || m.type === "keyword" ? `<dt>Status esperado</dt><dd>${m.expected_status_min}–${m.expected_status_max} (${esc(m.http_method)})</dd>` : ""}
        ${m.type === "keyword" ? `<dt>Keyword</dt><dd class="mono">${esc(m.keyword)} ${m.keyword_negated ? "(proibida)" : "(obrigatória)"}</dd>` : ""}
        ${m.type === "tcp" ? `<dt>Porta</dt><dd>${esc(String(m.port ?? (m.target.split(":").pop() ?? "—")))}</dd>` : ""}
        ${m.type === "dns" ? `<dt>Registro DNS</dt><dd>${esc(m.dns_record_type)}</dd>` : ""}
        ${m.type === "domain_expiry" || m.type === "ssl_expiry" ? `<dt>Vence em menos de</dt><dd>${esc(String(m.expiry_threshold_days ?? 30))} dias → alerta</dd>` : ""}
        <dt>Falhas p/ alertar</dt><dd>${esc(String(m.failure_threshold))}</dd>
        <dt>Alertas</dt><dd>${m.alert_enabled ? "Ativados" : "Desativados"} (${Object.entries(m.alerts_configured ?? {}).filter(([, v]) => v).map(([k]) => k).join(", ") || "nenhum canal"})</dd>
        <dt>Próximo check</dt><dd>${relativeDate(m.next_check_at)}</dd>
        ${m.is_down && m.down_since ? `<dt>Fora do ar desde</dt><dd class="danger">${relativeDate(m.down_since)}</dd>` : ""}
        ${m.last_error ? `<dt>Último erro</dt><dd class="danger">${esc(m.last_error)}</dd>` : ""}
      </dl>
    </section>

    <section class="card">
      <h2>Entregas de alerta recentes</h2>
      ${deliveries.length === 0 ? `<p class="muted">Nenhuma entrega registrada ainda.</p>` : `
      <table class="table"><thead><tr><th>Quando</th><th>Canal</th><th>Evento</th><th>Status</th><th>Tentativas</th><th>Último erro</th></tr></thead>
      <tbody>${deliveries.map((d: any) => `<tr>
        <td>${fmtDate(d.created_at)}</td><td>${esc(d.channel)}</td><td>${d.event === "down" ? '<span class="pill pill-down">Queda</span>' : '<span class="pill pill-up">Recuperação</span>'}</td>
        <td>${d.status === "sent" ? '<span class="pill pill-up">Enviado</span>' : d.status === "pending" ? '<span class="pill pill-upd">Aguardando retry</span>' : '<span class="pill pill-down">Falhou</span>'}</td>
        <td>${d.attempt_count}${d.status === "pending" && d.next_attempt_at ? ` <span class="muted small">(próx. ${relativeDate(d.next_attempt_at)})</span>` : ""}</td>
        <td class="muted">${esc(d.last_error ?? "")}</td></tr>`).join("")}</tbody></table>`}
    </section>

    <section class="card">
      <h2>Incidentes recentes</h2>
      ${incidents.length === 0 ? `<p class="muted">Nenhum incidente registrado.</p>` : `
      <table class="table"><thead><tr><th>Início</th><th>Fim</th><th>Duração</th><th>Status</th><th>Erro</th></tr></thead>
      <tbody>${incidents.map((i: any) => `<tr>
        <td>${fmtDate(i.started_at)}</td><td>${fmtDate(i.ended_at)}</td>
        <td>${i.duration_seconds != null ? `${Math.round(i.duration_seconds / 60)} min` : "—"}</td>
        <td>${i.resolved ? '<span class="pill pill-up">Resolvido</span>' : '<span class="pill pill-down">Aberto</span>'}</td>
        <td class="muted">${esc(i.error ?? "")}</td></tr>`).join("")}</tbody></table>`}
    </section>`;

  root.innerHTML = shell(content, "", me.email);
  bindShell(root);

  const canvas = root.querySelector<HTMLCanvasElement>("#resp-chart");
  if (canvas && checks.length) {
    const chronological = [...checks].reverse();
    drawResponseChart(canvas, chronological);
  } else if (canvas) {
    drawResponseChart(canvas, []);
  }

  root.querySelectorAll<HTMLElement>("[data-days]").forEach((btn) => {
    btn.addEventListener("click", () => {
      void renderMonitorDetail(root, me, id, Number(btn.dataset.days) || 30);
    });
  });
  root.querySelector("#report-btn")?.addEventListener("click", async () => {
    try {
      await downloadCsv(`/monitors/${encodeURIComponent(id)}/report.csv?days=${days}`, `pingtron-sla-${id.slice(0, 8)}-${days}d.csv`);
      toast("Relatório SLA baixado");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Erro ao gerar relatório", "err");
    }
  });
  root.querySelector("#clone-btn")?.addEventListener("click", async () => {
    try {
      const copy = await api(`/monitors/${encodeURIComponent(id)}/clone`, "POST", {});
      toast("Monitor clonado");
      navigate(`/app/monitors/${copy.id}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Erro ao clonar monitor", "err");
    }
  });
  root.querySelector("#check-now-btn")?.addEventListener("click", async () => {
    try {
      toast("Verificando…");
      const result = await api(`/monitors/${encodeURIComponent(id)}/check-now`, "POST", {});
      toast(result.ok ? `Online — ${result.response_time_ms ?? 0}ms` : `Offline: ${result.error ?? "falha"}`, result.ok ? "ok" : "err");
      await renderMonitorDetail(root, me, id, days);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Falha na verificação", "err");
    }
  });
  root.querySelector("#pause-btn")?.addEventListener("click", async () => {
    await api(`/monitors/${encodeURIComponent(id)}/pause`, "POST", {});
    toast("Monitor pausado");
    await renderMonitorDetail(root, me, id, days);
  });
  root.querySelector("#resume-btn")?.addEventListener("click", async () => {
    await api(`/monitors/${encodeURIComponent(id)}/resume`, "POST", {});
    toast("Monitor retomado");
    await renderMonitorDetail(root, me, id, days);
  });
  root.querySelector("#delete-btn")?.addEventListener("click", async () => {
    if (!confirm(`Excluir "${m.name}" e todo o histórico? Esta ação não pode ser desfeita.`)) return;
    await api(`/monitors/${encodeURIComponent(id)}`, "DELETE");
    toast("Monitor excluído");
    navigate("/app");
  });
  root.querySelector("#copy-hb")?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(heartbeat.ping_url);
      toast("URL de heartbeat copiada");
    } catch {
      toast("Copie manualmente a URL exibida", "err");
    }
  });
  root.querySelector("#rotate-hb-btn")?.addEventListener("click", async () => {
    if (!confirm("Rotacionar o token de heartbeat? A URL atual deixa de funcionar imediatamente — atualize seu job com a nova URL.")) return;
    try {
      await api(`/monitors/${encodeURIComponent(id)}/heartbeat/rotate-token`, "POST", {});
      toast("Token de heartbeat rotacionado — use a nova URL");
      await renderMonitorDetail(root, me, id, days);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Falha ao rotacionar token", "err");
    }
  });
  root.querySelector("#test-hb")?.addEventListener("click", async () => {
    try {
      const res = await fetch(`${origin}/heartbeat/${heartbeat.heartbeat_token}`);
      if (res.ok) toast("Ping de heartbeat registrado 💓");
      else toast("Falha ao enviar ping", "err");
      await renderMonitorDetail(root, me, id, days);
    } catch {
      toast("Falha ao enviar ping", "err");
    }
  });
}

export async function renderApp(root: HTMLElement, path: string): Promise<void> {
  if (!isLoggedIn() && !(await ensureSession())) {
    navigate("/login");
    return;
  }
  let me: any;
  try {
    me = await api("/me");
  } catch {
    navigate("/login");
    return;
  }

  const editMatch = /^\/app\/monitors\/([^/]+)\/edit$/.exec(path);
  const detailMatch = /^\/app\/monitors\/([^/]+)$/.exec(path);

  try {
    if (path === "/app" || path === "/app/") {
      await renderDashboard(root, me);
    } else if (path === "/app/monitors/new") {
      await renderMonitorForm(root, me, null);
    } else if (editMatch) {
      const monitor = await api(`/monitors/${encodeURIComponent(editMatch[1]!)}`);
      await renderMonitorForm(root, me, monitor);
    } else if (detailMatch) {
      await renderMonitorDetail(root, me, detailMatch[1]!);
    } else if (path === "/app/projects") {
      await renderProjects(root, me);
    } else if (path === "/app/settings") {
      await renderSettings(root, me);
    } else {
      navigate("/app");
    }
  } catch (err) {
    root.innerHTML = shell(`<div class="card"><h2>Ops!</h2><p class="muted">${esc(err instanceof Error ? err.message : "Erro ao carregar")}</p><a class="btn btn-primary" href="/app">Voltar</a></div>`, "", me.email);
    bindShell(root);
  }
}

export { fmtAgo };
