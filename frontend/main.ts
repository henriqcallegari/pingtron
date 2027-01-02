import "./style.css";
import { ensureSession, isLoggedIn, setAccessToken } from "./api";
import { renderForgotPassword, renderLanding, renderLogin, renderPrivacy, renderPublicStatus, renderRegister, renderResetPassword, renderVerifyEmail, renderVerifyEmailChange, toast } from "./views-public";
import { renderApp } from "./views-app";

const root = document.getElementById("app")!;

async function route(): Promise<void> {
  const path = window.location.pathname;

  // OAuth callback landing: access token arrives in the URL fragment.
  if (path === "/auth/success") {
    const token = new URLSearchParams(window.location.hash.slice(1)).get("token");
    if (token) {
      setAccessToken(token);
      window.history.replaceState({}, "", "/app");
      await renderApp(root, "/app");
    } else {
      window.history.replaceState({}, "", "/login");
      renderLogin(root);
    }
    return;
  }

  // Intercept SPA links (plain <a href="/...">) without full reloads.
  const statusMatch = /^\/status\/([^/]+?)(\/tv)?$/.exec(path);
  if (statusMatch) {
    await renderPublicStatus(root, decodeURIComponent(statusMatch[1]!), statusMatch[2] === "/tv");
    return;
  }
  if (path === "/" || path === "") {
    if (isLoggedIn() || (await ensureSession())) {
      window.history.replaceState({}, "", "/app");
      await renderApp(root, "/app");
      return;
    }
    renderLanding(root);
    return;
  }
  if (path === "/login") {
    renderLogin(root);
    return;
  }
  if (path === "/register") {
    renderRegister(root);
    return;
  }
  if (path === "/forgot-password") {
    renderForgotPassword(root);
    return;
  }
  if (path === "/reset-password") {
    renderResetPassword(root);
    return;
  }
  if (path === "/verify-email") {
    renderVerifyEmail(root);
    return;
  }
  if (path === "/verify-email-change") {
    renderVerifyEmailChange(root);
    return;
  }
  if (path === "/privacidade") {
    renderPrivacy(root);
    return;
  }
  if (path.startsWith("/app")) {
    await renderApp(root, path);
    return;
  }
  renderLanding(root);
}

document.addEventListener("click", (ev) => {
  const target = ev.target as HTMLElement;
  const anchor = target.closest<HTMLAnchorElement>("a[href]");
  if (!anchor) return;
  const href = anchor.getAttribute("href");
  if (!href || !href.startsWith("/") || href.startsWith("//")) return;
  if (href.startsWith("/api/")) return; // full navigation (OAuth start, downloads)
  if (anchor.target === "_blank" || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
  ev.preventDefault();
  if (window.location.pathname !== href) window.history.pushState({}, "", href);
  void route().catch((err) => {
    console.error(err);
    toast(err instanceof Error ? err.message : "Erro ao navegar", "err");
  });
});

window.addEventListener("popstate", () => {
  void route().catch((err) => console.error(err));
});

void route().catch((err) => {
  console.error(err);
  root.innerHTML = `<main class="auth-wrap"><div class="card auth-card"><h1>Algo deu errado</h1><p class="muted">${String(err)}</p></div></main>`;
});
