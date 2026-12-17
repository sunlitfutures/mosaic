// Sending email: only the six-digit codes (src/email-codes.ts). In production they go through Resend's HTTP API;
// with no RESEND_API_KEY (a dev server, the tests) the code is printed on the server's console instead, and in
// production with no key nothing is sent and nothing is printed.
//   RESEND_API_KEY   the key Resend gives you
//   MOSAIC_MAIL_FROM who the email is from (default "Mosaic <no-reply@sunlitfutures.com>")
import { MosaicError } from './errors.ts';

export type Mail = { to: string; subject: string; text: string; html: string };
export type Mailer = (m: Mail) => Promise<void>;

export const DEFAULT_FROM = 'Mosaic <no-reply@sunlitfutures.com>';

/** Send through Resend (https://resend.com/docs/api-reference/emails/send-email). */
export function resendMailer(key: string, from = DEFAULT_FROM): Mailer {
  return async (m) => {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from, to: [m.to], subject: m.subject, text: m.text, html: m.html }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) throw new Error(`Resend answered ${r.status}: ${(await r.text().catch(() => '')).slice(0, 200)}`);
  };
}

/** The mailer this server uses, and a line to say on startup how email goes out. */
export function mailerFromEnv(env = process.env): { mail: Mailer; note: string } {
  if (env.RESEND_API_KEY) return { mail: resendMailer(env.RESEND_API_KEY, env.MOSAIC_MAIL_FROM || DEFAULT_FROM), note: `email: codes are sent through Resend from ${env.MOSAIC_MAIL_FROM || DEFAULT_FROM}` };
  if (env.NODE_ENV === 'production') {
    return {
      mail: async () => { throw new MosaicError(503, 'Mosaic can’t send email right now; try again later'); },
      note: 'email: RESEND_API_KEY is not set, so no codes can be sent (signing up works, verifying and signing in by code don’t)',
    };
  }
  return {
    // Only ever outside production: the code itself, so a dev server and the tests can be used without email.
    mail: async (m) => { console.log(`mail to ${m.to} (not sent): ${m.subject}`); },
    note: 'email: RESEND_API_KEY is not set, so codes are printed here instead of sent',
  };
}
