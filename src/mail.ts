import type { Env } from "./env";

// TODO(futuro — troca de provedor): quando houver domínio próprio verificado
// (Resend ou Cloudflare Email Sending), remover o fallback temporário abaixo
// e fixar EMAIL_FROM no domínio. Hoje, sem domínio, o Resend só entrega a
// partir de onboarding@resend.dev e apenas para o email da conta Resend.

export interface OutboundEmail {
  to: string;
  subject: string;
  text: string;
}

function resendFrom(env: Env): string {
  const configured = env.EMAIL_FROM || "";
  const isPlaceholder = !configured || configured.endsWith("@pingtron.dev");
  return isPlaceholder ? "Pingtron <onboarding@resend.dev>" : configured;
}

/**
 * Sends one email. Provider order: Resend (API key) → Cloudflare Email
 * Service binding → log-only skip. Never throws.
 */
export async function sendEmailMessage(env: Env, mail: OutboundEmail): Promise<boolean> {
  if (env.RESEND_API_KEY) {
    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.RESEND_API_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: resendFrom(env),
          to: [mail.to],
          subject: mail.subject,
          text: mail.text,
        }),
      });
      if (!res.ok) {
        console.error(`resend HTTP ${res.status} (destinatário omitido do log)`);
        return false;
      }
      return true;
    } catch (err) {
      console.error("resend falhou", err);
      return false;
    }
  }

  if (!env.EMAIL) {
    console.log("email pulado (binding send_email ausente; destinatário omitido do log)");
    return false;
  }
  try {
    const mod = (await import(/* @vite-ignore */ "cloudflare:email")) as unknown as {
      EmailMessage: new (from: string, to: string, raw: string) => unknown;
    };
    const from = env.EMAIL_FROM || "alerts@pingtron.dev";
    const raw = [
      `From: Pingtron <${from}>`,
      `To: ${mail.to}`,
      `Subject: ${mail.subject}`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=UTF-8",
      "",
      mail.text,
    ].join("\r\n");
    await env.EMAIL.send(new mod.EmailMessage(from, mail.to, raw));
    return true;
  } catch (err) {
    console.error("email transacional falhou", err);
    return false;
  }
}

/** Envia e-mail transacional (confirmação/reset/relatório semanal). */
export async function sendTransactionalEmail(
  env: Env,
  to: string,
  subject: string,
  body: string,
): Promise<boolean> {
  return sendEmailMessage(env, { to, subject, text: body });
}
