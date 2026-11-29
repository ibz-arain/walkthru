// POST /api/contact {name, email, company?, homes?, message?, website?}  → the landing page's "Book a demo" form.
// Every request is kept in the `leads` table first, so nothing is lost if email fails. With BREVO_API_KEY and
// CONTACT_TO set, it is also emailed to you through Brevo, with Reply-To set to the person who wrote in.
import { route, send, fail, body } from './_lib/http.js';
import { db, now, spendQuota } from './_lib/db.js';
import { validEmail, clientIp } from './_lib/auth.js';
import { layout } from './_lib/mail.js';

const HOMES = ['1-10', '10-50', '50-150', '150+', 'not-yet'];
const clip = (s, n) => String(s ?? '').trim().slice(0, n);

// "Walkthru <hello@x.com>" or "hello@x.com" → { name, email }
const party = s => { const m = String(s || '').match(/^\s*(.*?)\s*<([^>]+)>\s*$/); return m ? { name: m[1] || undefined, email: m[2] } : { email: String(s || '').trim() }; };

async function brevo(lead) {
  const key = process.env.BREVO_API_KEY, to = process.env.CONTACT_TO;
  if (!key || !to) { if (!process.env.VERCEL) console.log('\n[lead]', lead, '\n'); return 'off'; }
  const msg = layout({
    heading: `New demo request from ${lead.name}`,
    lines: [`Name: ${lead.name}`, `Email: ${lead.email}`, `Company: ${lead.company || '—'}`, `Homes a year: ${lead.homes || '—'}`, '', lead.message || '(no message)'],
    foot: 'Reply to this email to answer them directly.',
  });
  try {
    const r = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': key, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        sender: party(process.env.CONTACT_FROM || process.env.MAIL_FROM || to),
        to: to.split(',').map(s => party(s)).filter(p => p.email),
        replyTo: { email: lead.email, name: lead.name },
        subject: `Walkthru demo request: ${lead.name}${lead.company ? ` (${lead.company})` : ''}`,
        htmlContent: msg.html, textContent: msg.text,
      }),
    });
    if (!r.ok) { console.error('brevo', r.status, (await r.text()).slice(0, 300)); return 'failed'; }
    return 'sent';
  } catch (e) { console.error('brevo', e.message); return 'failed'; }
}

export default route({
  async POST(req, res) {
    const b = body(req);
    if (b.website) return send(res, 202, { ok: true }); // honeypot: bots fill every field, people never see this one
    const lead = { name: clip(b.name, 120), email: clip(b.email, 200).toLowerCase(), company: clip(b.company, 160), homes: HOMES.includes(b.homes) ? b.homes : '', message: clip(b.message, 4000) };
    if (!lead.name) return fail(res, 400, 'Please add your name.');
    if (!validEmail(lead.email)) return fail(res, 400, 'Please check your email address.');
    // A person sends one or two; this keeps a script from filling your inbox.
    if (!(await spendQuota(`contact-ip:${clientIp(req)}`, 5)) || !(await spendQuota('contact:all', 200))) return fail(res, 429, 'Too many messages today. Please email us directly.');
    const c = await db(), at = now();
    const row = await c.execute({ sql: 'INSERT INTO leads (name, email, company, homes, message, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id', args: [lead.name, lead.email, lead.company, lead.homes, lead.message, 'new', at] });
    const status = await brevo(lead);
    await c.execute({ sql: 'UPDATE leads SET mail = ? WHERE id = ?', args: [status, row.rows[0].id] });
    send(res, 201, { ok: true });
  },
});
