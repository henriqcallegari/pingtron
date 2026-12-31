import type { Env } from "./env";

/** Envia e-mail transacional via Cloudflare Email Service, se o binding
 *  `send_email` estiver configurado. Sem binding, registra o envio como
 *  pulado (nunca lança) — o reset de senha degrada graciosamente. */
export async function sendTransactionalEmail(
  env: Env,
  to: string,
  subject: string,
  body: string,
): Promise<boolean> {
  if (!env.EMAIL) {
    console.log(`email pulado (binding send_email ausente) para ${to}: ${subject}`);
    return false;
  }
  try {
    const mod = (await import(/* @vite-ignore */ "cloudflare:email")) as unknown as {
      EmailMessage: new (from: string, to: string, raw: string) => unknown;
    };
    const from = env.EMAIL_FROM || "alerts@pingtron.dev";
    const raw = [
      `From: Pingtron <${from}>`,
      `To: ${to}`,
      `Subject: ${subject}`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=UTF-8",
      "",
      body,
    ].join("\r\n");
    await env.EMAIL.send(new mod.EmailMessage(from, to, raw));
    return true;
  } catch (err) {
    console.error("email transacional falhou", err);
    return false;
  }
}
