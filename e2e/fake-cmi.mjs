#!/usr/bin/env node
/**
 * Fausse passerelle CMI (3D Pay Hosting) pour les tests de bout en bout.
 * - Reçoit le formulaire signé posté par le navigateur sur /fim/est3Dgate et vérifie sa signature (hash ver3).
 * - Affiche une page « banque » avec deux boutons (Payer / Refuser), comme la page 3-D Secure.
 * - Sur choix : poste le rappel serveur signé (callbackUrl) à l'API, puis renvoie le navigateur
 *   vers okUrl ou failUrl en POST, avec les mêmes paramètres signés, comme le vrai CMI.
 * Usage : FAKE_CMI_PORT=4296 FAKE_CMI_STORE_KEY=CLE_MAGASIN_TEST node fake-cmi.mjs
 * Option FAKE_CMI_TAMPER=amount : falsifie le montant du rappel (test d'écart de montant).
 */
import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';

const PORT = Number(process.env.FAKE_CMI_PORT ?? 4296);
const STORE_KEY = process.env.FAKE_CMI_STORE_KEY ?? 'CLE_MAGASIN_TEST';
const sessions = new Map();

const chunks = (s) => s.toLowerCase().match(/\d+|\D+/g) ?? [];
function natCompare(a, b) {
  const x = chunks(a);
  const y = chunks(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] === y[i]) continue;
    if (/^\d/.test(x[i]) && /^\d/.test(y[i])) {
      const d = Number(x[i]) - Number(y[i]);
      if (d) return d;
      continue;
    }
    return x[i] < y[i] ? -1 : 1;
  }
  return x.length - y.length;
}
const esc = (v) => String(v).replace(/\\/g, '\\\\').replace(/\|/g, '\\|');
function hash(params) {
  const keys = Object.keys(params).filter((k) => !['hash', 'encoding'].includes(k.toLowerCase())).sort(natCompare);
  return createHash('sha512').update(keys.map((k) => `${esc(params[k] ?? '')}|`).join('') + esc(STORE_KEY), 'utf8').digest('base64');
}
const html = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const readBody = (req) =>
  new Promise((resolve) => {
    let b = '';
    req.on('data', (d) => (b += d));
    req.on('end', () => resolve(Object.fromEntries(new URLSearchParams(b))));
  });
const autoPost = (action, fields) =>
  `<!doctype html><meta charset="utf-8"><title>Retour au site</title><form id="f" method="post" action="${html(action)}">${Object.entries(fields)
    .map(([k, v]) => `<input type="hidden" name="${html(k)}" value="${html(v)}">`)
    .join('')}<noscript><button>Continuer</button></noscript></form><script>document.getElementById('f').submit()</script>`;

http
  .createServer(async (req, res) => {
    const url = new URL(req.url, `http://localhost:${PORT}`);
    if (req.method === 'GET' && url.pathname === '/health') return res.end('ok');
    if (req.method === 'POST' && url.pathname === '/fim/est3Dgate') {
      const form = await readBody(req);
      if (form.hash !== hash(form)) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Signature du formulaire invalide');
      }
      const id = randomBytes(8).toString('hex');
      sessions.set(id, form);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`<!doctype html><meta charset="utf-8"><title>Fausse banque CMI</title>
<main style="font-family:sans-serif;max-width:420px;margin:40px auto">
<h1>Paiement de test</h1><p>Commande ${html(form.oid)} — ${html(form.amount)} MAD</p>
<form method="post" action="/decide"><input type="hidden" name="id" value="${id}">
<button name="choice" value="approve" id="approve">Payer</button> <button name="choice" value="decline" id="decline">Refuser</button></form></main>`);
    }
    if (req.method === 'POST' && url.pathname === '/decide') {
      const { id, choice } = await readBody(req);
      const form = sessions.get(id);
      if (!form) return res.writeHead(404).end('Session inconnue');
      sessions.delete(id);
      const ok = choice === 'approve';
      const params = { ...form };
      delete params.hash;
      Object.assign(params, {
        ProcReturnCode: ok ? '00' : '05',
        Response: ok ? 'Approved' : 'Declined',
        mdStatus: '1',
        TransId: `T${randomBytes(6).toString('hex').toUpperCase()}`,
        AuthCode: ok ? String(100000 + Math.floor(Math.random() * 899999)) : '',
        ErrMsg: ok ? '' : 'Transaction refusée',
      });
      if (process.env.FAKE_CMI_TAMPER === 'amount') params.amount = '1.00';
      params.HASH = hash(params);
      let callback = 'non envoyé';
      try {
        const r = await fetch(form.callbackUrl, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params) });
        callback = (await r.text()).trim();
      } catch (e) {
        callback = `erreur ${e.message}`;
      }
      console.log(`[fake-cmi] ${form.oid} ${choice} → rappel : ${callback}`);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(autoPost(ok ? form.okUrl : form.failUrl, params));
    }
    res.writeHead(404).end();
  })
  .listen(PORT, () => console.log(`[fake-cmi] http://localhost:${PORT}`));
