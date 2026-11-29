// POST /api/contact {name, email, website?}  → the landing page's "Let's talk" form.
// Nothing is stored: the message is emailed to CONTACT_TO through Brevo, with Reply-To set to the person who wrote in.
// Without BREVO_API_KEY it is printed in the dev log locally, and refused on Vercel so nobody gets a false "Thanks".
import { route, send, fail, body } from './_lib/http.js';
import { spendQuota } from './_lib/db.js';
import { validEmail, clientIp } from './_lib/auth.js';
import { layout } from './_lib/mail.js';

const clip = (s, n) => String(s ?? '').trim().slice(0, n);
// "Walkthru <hello@x.com>" or "hello@x.com" → { name, email }
const party = s => { const m = String(s || '').match(/^\s*(.*?)\s*<([^>]+)>\s*$/); return m ? { name: m[1] || undefined, email: m[2] } : { email: String(s || '').trim() }; };

export default route({
  async POST(req, res) {
    const b = body(req);
    if (b.website) return send(res, 202, { ok: true }); // honeypot: bots fill every field, people never see this one
    const name = clip(b.name, 120), email = clip(b.email, 160).toLowerCase();
    if (!name) return fail(res, 400, 'Please add your name.');
    if (!validEmail(email)) return fail(res, 400, 'Please check your email.');

    const key = process.env.BREVO_API_KEY, to = process.env.CONTACT_TO;
    if (!key || !to) {
      if (process.env.VERCEL) return fail(res, 503, 'The contact form isn’t set up yet. Please try again later.');
      console.log(`\n[contact] ${name} <${email}>\n`); return send(res, 201, { ok: true });
    }
    // Only counts are kept (the quota table), never the message: a person sends one or two, a script gets cut off.
    if (!(await spendQuota(`contact-ip:${clientIp(req)}`, 5)) || !(await spendQuota('contact:all', 200))) return fail(res, 429, 'Too many messages today. Please try again tomorrow.');

    const msg = layout({ heading: `${name} wants to talk`, lines: [`Name: ${name}`, `Email: ${email}`], foot: 'Reply to this email to answer them directly.' });
    const r = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': key, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        sender: party(process.env.CONTACT_FROM || process.env.MAIL_FROM || to),
        to: to.split(',').map(party).filter(p => p.email),
        replyTo: { email, name },
        subject: `Walkthru: ${name} wants to talk`,
        htmlContent: msg.html, textContent: msg.text,
      }),
    }).catch(e => ({ ok: false, status: 0, text: async () => e.message }));
    if (!r.ok) { console.error('brevo', r.status, (await r.text()).slice(0, 300)); return fail(res, 502, 'We couldn’t send that. Please try again.'); }
    send(res, 201, { ok: true });
  },
});
