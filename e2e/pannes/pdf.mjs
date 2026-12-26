// PDF et mémoire (e2e/README.md) : fichiers sains, abîmés et piégés, seuls puis ensemble. La mémoire comptée est celle que la limite du
// conteneur compte sans pouvoir la reprendre : l'API, ses processus enfants et /tmp (en mémoire en production, 256 Mo). Worker : toutes ses
// tâches ensemble, plus une rafale d'e-mails. Limites du compose : 1 Go et 512 Mo.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { crc32, deflateRawSync, deflateSync } from 'node:zlib';
import * as b from './banc.mjs';
import { exiger, navigateur, noter, pause, sql, verifier } from './banc.mjs';

/** `memoire` : seulement les envois ensemble et le worker. */
const seul = process.argv[2] === 'memoire';
const LIMITE = { api: 1024, worker: 512 };
// Tas de Node dans un conteneur de cette taille (524 Mo mesurés pour 1 Go) : sans cela, il se croirait sur une machine plus grande
b.api.plus = { NODE_OPTIONS: '--max-old-space-size=512' };
b.worker.plus = { NODE_OPTIONS: '--max-old-space-size=256' };
const sharp = b.bibliotheque('sharp');
const { PDFDocument } = b.bibliotheque('pdf-lib');

// ------------------------------------------------------------ Fichiers
/** PDF écrit à la main : objets donnés, table des adresses juste. */
function pdf(objets, racine = 1) {
  const morceaux = [Buffer.from('%PDF-1.5\n%\xE2\xE3\xCF\xD3\n', 'latin1')];
  let taille = morceaux[0].length;
  const adresses = [];
  objets.forEach((o, i) => {
    const m = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), Buffer.isBuffer(o) ? o : Buffer.from(o), Buffer.from('\nendobj\n')]);
    adresses.push(taille);
    morceaux.push(m);
    taille += m.length;
  });
  morceaux.push(Buffer.from(`xref\n0 ${objets.length + 1}\n0000000000 65535 f \n${adresses.map((a) => `${String(a).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<</Size ${objets.length + 1}/Root ${racine} 0 R>>\nstartxref\n${taille}\n%%EOF\n`));
  return Buffer.concat(morceaux);
}
const flux = (dico, data) => Buffer.concat([Buffer.from(`<<${dico}/Length ${data.length}>>\nstream\n`), data, Buffer.from('\nendstream')]);
const PAGE = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R>>'];
const zeros = (mo) => deflateSync(Buffer.alloc(mo * 1024 * 1024), { level: 9 });
const bruit = (w, h) => sharp({ create: { width: w, height: h, channels: 3, background: '#888', noise: { type: 'gaussian', mean: 128, sigma: 30 } } }).jpeg({ quality: 88 }).toBuffer();
async function pdfPhotos(photos, w, h) {
  const d = await PDFDocument.create();
  for (let i = 0; i < photos; i++) {
    const img = await d.embedJpg(Buffer.concat([await bruit(w, h)]));
    d.addPage([595, 842]).drawImage(img, { x: 0, y: 0, width: 595, height: 842 });
  }
  return Buffer.from(await d.save());
}
/** Archive zip d'un seul fichier (Word), contenu gonflé à `mo` mégaoctets. */
function docxPiege(mo) {
  const contenu = Buffer.alloc(mo * 1024 * 1024, 0x20), z = deflateRawSync(contenu, { level: 9 }), nom = Buffer.from('[Content_Types].xml');
  const e = Buffer.alloc(30);
  e.writeUInt32LE(0x04034b50, 0); e.writeUInt16LE(20, 4); e.writeUInt16LE(8, 8); e.writeUInt32LE(crc32(contenu), 14); e.writeUInt32LE(z.length, 18); e.writeUInt32LE(contenu.length, 22); e.writeUInt16LE(nom.length, 26);
  const c = Buffer.alloc(46);
  c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); e.copy(c, 10, 8, 28); c.writeUInt16LE(nom.length, 28);
  const f = Buffer.alloc(22);
  f.writeUInt32LE(0x06054b50, 0); f.writeUInt16LE(1, 8); f.writeUInt16LE(1, 10); f.writeUInt32LE(46 + nom.length, 12); f.writeUInt32LE(30 + nom.length + z.length, 16);
  return Buffer.concat([e, nom, z, c, nom, f]);
}
/** Flux d'objets compressé qui se gonfle à `mo` mégaoctets. */
const fluxObjets = (mo) => pdf([...PAGE, flux('', Buffer.from('BT ET')), flux('/Type/ObjStm/N 1/First 6/Filter/FlateDecode', deflateSync(Buffer.concat([Buffer.from('10 0  '), Buffer.alloc(mo * 1024 * 1024, 0x20)]), { level: 9 }))]);

async function fichiers() {
  const gros = await pdfPhotos(6, 3000, 2600);
  const tmp = (n) => path.join(b.TRAVAIL, n);
  writeFileSync(tmp('clair.pdf'), await pdfPhotos(1, 1200, 1600));
  execFileSync('qpdf', ['--encrypt', 'lecture', 'proprietaire', '256', '--', tmp('clair.pdf'), tmp('chiffre.pdf')]);
  const bombe = zeros(1000);
  return {
    sains: {
      'petit': pdf([...PAGE, flux('', Buffer.from('BT ET'))]),
      'CV avec photo de 4000 px': await pdfPhotos(1, 4000, 3000),
      [`gros (${(gros.length / 1048576).toFixed(1)} Mo)`]: gros,
      'chiffré': readFileSync(tmp('chiffre.pdf')),
    },
    abimes: {
      'sans contenu': Buffer.from('%PDF-1.7\n'),
      'bruit après l’en-tête': Buffer.concat([Buffer.from('%PDF-1.4\n'), randomBytes(300_000)]),
      'tronqué au milieu': gros.subarray(0, gros.length >> 1),
    },
    pieges: {
      'bombe : contenu de 1 Go': pdf([...PAGE, flux('/Filter/FlateDecode', bombe)]),
      'bombe : double compression': pdf([...PAGE, flux('/Filter[/FlateDecode/FlateDecode]', deflateSync(bombe, { level: 9 }))]),
      'bombe : flux d’objets de 1 Go': fluxObjets(1000),
      'bombe : flux d’objets de 250 Mo': fluxObjets(250),
      'image annoncée 60000 × 60000': pdf([...PAGE, flux('', Buffer.from('BT ET')), flux('/Type/XObject/Subtype/Image/Width 60000/Height 60000/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode', (() => {
        const j = Buffer.concat([gros.subarray(gros.indexOf(Buffer.from([0xff, 0xd8, 0xff])), gros.indexOf(Buffer.from([0xff, 0xd8, 0xff])) + 400_000)]);
        const sof = j.indexOf(Buffer.from([0xff, 0xc0]));
        j.writeUInt16BE(60000, sof + 5); j.writeUInt16BE(60000, sof + 7);
        return j;
      })())]),
      'un million de petits objets': pdf([...PAGE, flux('', Buffer.from('BT ET')), ...Array.from({ length: 480_000 }, () => '<</A[1 2 3]>>')]),
      'tableaux imbriqués 5 millions de fois': pdf([...PAGE, flux('', Buffer.from('BT ET')), Buffer.concat([Buffer.alloc(5_000_000, 0x5b), Buffer.alloc(5_000_000, 0x5d)])]),
      'pages en boucle': pdf(['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[2 0 R 2 0 R]/Count 2/Parent 2 0 R>>']),
      'Word gonflé à 1 Go': docxPiege(1000),
    },
  };
}

// ------------------------------------------------------------ Mesure
/** Pic de mémoire (Mo) et plus longue attente de l'API (ms) pendant `action`. */
async function mesurer(c, action, tmp = true) {
  let pic = 0, picApi = 0, picTmp = 0, attente = 0, fini = false;
  const lire = setInterval(() => {
    const pids = b.famille(c.pid());
    const t = tmp ? b.poids(c.tmp) : 0;
    pic = Math.max(pic, b.memoire(pids) + t);
    picApi = Math.max(picApi, b.memoire(pids.slice(0, 1)));
    picTmp = Math.max(picTmp, t);
  }, 25);
  const sonde = (async () => {
    while (!fini) {
      const r = await navigateur()('/health/live', { delai: 30_000 });
      attente = Math.max(attente, r.status === 200 ? r.ms : 99_999);
      await pause(50);
    }
  })();
  const r = await action();
  await pause(100);
  fini = true;
  await sonde;
  clearInterval(lire);
  return { r, pic: Math.round(pic), api: Math.round(picApi), tmp: Math.round(picTmp), attente };
}

/** Envoi d'un formulaire sans recopier les fichiers : quarante copies rempliraient la mémoire du banc, pas celle de l'API. */
function envoyerBrut(nav, chemin, champ, fichiers) {
  const sep = `x${b.secret()}`;
  const morceaux = [...fichiers.flatMap(({ nom, type, data }) => [Buffer.from(`--${sep}\r\nContent-Disposition: form-data; name="${champ}"; filename="${nom}"\r\nContent-Type: ${type}\r\n\r\n`), data, Buffer.from('\r\n')]), Buffer.from(`--${sep}--\r\n`)];
  const debut = Date.now();
  return new Promise((ok) => {
    const fin = (status, texte) => {
      let body = null;
      try { body = JSON.parse(texte); } catch { /* pas du JSON */ }
      ok({ status, texte, body, ms: Date.now() - debut });
    };
    const req = http.request(b.API + chemin, { method: 'POST', agent: false, headers: { Cookie: [...nav.cookies].map(([k, v]) => `${k}=${v}`).join('; '), 'X-CSRF-Token': nav.cookies.get('wisal_csrf'), 'X-Forwarded-For': '10.9.9.9', 'Content-Type': `multipart/form-data; boundary=${sep}`, 'Content-Length': morceaux.reduce((x, m) => x + m.length, 0) } }, (res) => {
      let t = '';
      res.on('data', (d) => (t += d)).on('end', () => fin(res.statusCode, t)).on('error', (e) => fin(0, e.code));
    });
    req.on('error', (e) => fin(0, e.code));
    for (const m of morceaux) req.write(m);
    req.end();
  });
}

try {
  const f = await fichiers();
  const film = path.join(b.TRAVAIL, 'film.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=3840x2160:rate=30:duration=20,noise=alls=40:allf=t', '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '29M', '-maxrate', '29M', '-bufsize', '20M', '-pix_fmt', 'yuv420p', film]);
  const video = { nom: 'film.mp4', type: 'video/mp4', data: readFileSync(film) };
  await b.installer();
  const clients = [];
  for (let i = 0; i < 4; i++) {
    const c = await b.compte();
    c.annonce = exiger(await c.nav('/api/transfer/my-listings', { body: { transaction: 'full_sale', category: 'general', title: `Cabinet ${i} à céder à Rabat`, description: 'Cabinet installé depuis quinze ans, deux fauteuils, bail récent. Annonce fictive.', city: 'Rabat', price: 900000 } }), 201).id;
    clients.push(c);
  }
  let n = 0;
  // Un octet de plus à la fin : chaque envoi est un fichier différent (le dédoublonnage sauterait le travail)
  const envoyer = (data, nom = 'piece.pdf', c = clients[n % clients.length]) => c.nav(`/api/transfer/my-listings/${c.annonce}/documents`, { form: b.formulaire('file', Buffer.concat([data, Buffer.from(nom.endsWith('pdf') ? `\n%${++n}` : '')]), nom, 'application/pdf'), delai: 180_000 });
  const relire = async (c, id) => {
    const { url } = exiger(await c.nav(`/api/transfer/documents/${id}/link`), 200);
    return c.nav(url);
  };
  const arrets = b.api.arrets.length;

  for (const [famille, liste] of Object.entries(f)) {
    if (seul) break;
    b.debutScenario(`PDF ${famille}, un à la fois`);
    for (const [nom, data] of Object.entries(liste)) {
      const m = await mesurer(b.api, () => envoyer(data, nom.startsWith('Word') ? 'piece.docx' : 'piece.pdf', clients[0]));
      noter(nom, { envoyeMo: +(data.length / 1048576).toFixed(2), reponse: `${m.r.status || m.r.texte} ${m.r.body?.code ?? ''} ${m.r.ms} ms`, message: m.r.body?.message, garde: m.r.body?.sizeBytes, picMo: m.pic, dontApi: m.api, dontTmp: m.tmp, attenteMaxMs: m.attente });
      verifier(`${nom} : 201 ou refus clair`, [201, 400].includes(m.r.status), m.r.status);
      verifier(`${nom} : sous ${LIMITE.api} Mo`, m.pic < LIMITE.api, m.pic);
      verifier(`${nom} : l’API répond pendant ce temps`, m.attente < 2000, `${m.attente} ms`);
      if (m.r.status === 201) {
        const lu = await relire(clients[0], m.r.body.id);
        verifier(`${nom} : relu en entier`, lu.status === 200 && lu.texte.length > 0, lu.status);
      }
      await sql('delete from documents');
    }
  }

  b.debutScenario('PDF : plusieurs à la fois');
  const melange = [...Object.values(f.sains), ...Object.values(f.abimes), ...Object.entries(f.pieges).filter(([k]) => !k.startsWith('Word')).map(([, v]) => v)];
  const grosSeul = Object.entries(f.sains).find(([k]) => k.startsWith('gros'))[1];
  for (const [nom, lot] of seul ? [] : [['6 gros ensemble', Array(6).fill(grosSeul)], ['12 gros ensemble', Array(12).fill(grosSeul)], ['mélange ensemble', melange], ['30 petits ensemble', Array(30).fill(f.sains.petit)]]) {
    const m = await mesurer(b.api, () => Promise.all(lot.map((d) => envoyer(d))));
    const statuts = {};
    for (const r of m.r) statuts[`${r.status || r.texte} ${r.body?.code ?? ''}`.trim()] = (statuts[`${r.status || r.texte} ${r.body?.code ?? ''}`.trim()] ?? 0) + 1;
    noter(nom, { fichiers: lot.length, statuts, maxMs: Math.max(...m.r.map((r) => r.ms)), picMo: m.pic, dontApi: m.api, dontTmp: m.tmp, attenteMaxMs: m.attente });
    verifier(`${nom} : sous ${LIMITE.api} Mo`, m.pic < LIMITE.api, m.pic);
    verifier(`${nom} : jamais 500 ni coupure`, m.r.every((r) => [201, 400, 503].includes(r.status)), statuts);
    verifier(`${nom} : l’API répond pendant ce temps`, m.attente < 2000, `${m.attente} ms`);
    await sql('delete from documents');
  }
  // Reçus entiers en mémoire avant tout traitement : beaucoup d'envois en même temps ne doivent pas dépasser la limite, ce qui tuerait l'API pour tous
  const lourde = await sharp(randomBytes(1900 * 1900 * 3), { raw: { width: 1900, height: 1900, channels: 3 } }).jpeg({ quality: 97 }).toBuffer();
  // Photo de téléphone plausible : 12 Mpx, formes douces et grain léger
  const formes = await sharp(randomBytes(40 * 30 * 3), { raw: { width: 40, height: 30, channels: 3 } }).resize(4000, 3000, { kernel: 'cubic' }).png().toBuffer();
  const grain = await sharp({ create: { width: 4000, height: 3000, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma: 12 } } }).png().toBuffer();
  const photo = await sharp(formes).composite([{ input: grain, blend: 'soft-light' }]).jpeg({ quality: 92 }).toBuffer();
  const envoiPhotos = (data) => (i) => envoyerBrut(clients[i % 4].nav, `/api/transfer/my-listings/${clients[i % 4].annonce}/photos`, 'photos', Array.from({ length: 10 }, (_x, k) => ({ nom: `${k}.jpg`, type: 'image/jpeg', data })));
  const lourd = Buffer.concat([Buffer.from('%PDF-1.4\n'), randomBytes(24 * 1024 * 1024)]);
  for (const [nom, nb, un] of [
    ['40 documents de 24 Mo', 40, (i) => envoyerBrut(clients[i % 4].nav, `/api/transfer/my-listings/${clients[i % 4].annonce}/documents`, 'file', [{ nom: 'a.pdf', type: 'application/pdf', data: lourd }])],
    [`4 envois de 10 photos de téléphone (${(photo.length / 1048576).toFixed(1)} Mo)`, 4, envoiPhotos(photo)],
    // Vingt photos au plus par annonce ; le budget n'en reçoit que six à la fois
    [`8 envois de 10 photos de ${(lourde.length / 1048576).toFixed(1)} Mo faites de bruit`, 8, envoiPhotos(lourde)],
  ]) {
    const m = await mesurer(b.api, () => Promise.all(Array.from({ length: nb }, (_x, i) => un(i))));
    const statuts = {};
    for (const r of m.r) statuts[`${r.status || r.texte} ${r.body?.code ?? ''}`.trim()] = (statuts[`${r.status || r.texte} ${r.body?.code ?? ''}`.trim()] ?? 0) + 1;
    noter(nom, { statuts, maxMs: Math.max(...m.r.map((r) => r.ms)), picMo: m.pic, dontApi: m.api, dontTmp: m.tmp, attenteMaxMs: m.attente, message: m.r.find((r) => r.status === 503)?.body.message });
    verifier(`${nom} : sous ${LIMITE.api} Mo`, m.pic < LIMITE.api, m.pic);
    verifier(`${nom} : jamais 500 ni coupure`, m.r.every((r) => [201, 400, 503].includes(r.status)), statuts);
    await sql('delete from documents');
    await sql('delete from listing_photos');
  }
  // Mélange, après toutes ces photos : la mémoire qu'elles laisseraient s'ajoute à celle d'une vidéo, d'un PDF piégé et des fichiers reçus
  const equipe = await b.equipe();
  const doc = (data) => (i) => envoyerBrut(clients[i % 4].nav, `/api/transfer/my-listings/${clients[i % 4].annonce}/documents`, 'file', [{ nom: 'a.pdf', type: 'application/pdf', data: Buffer.concat([data, Buffer.from(`\n%${++n}`)]) }]);
  const filmer = () => envoyerBrut(equipe.nav, '/api/admin/mediatheque', 'file', [video]);
  const m2 = await mesurer(b.api, () => Promise.all([filmer, ...melange.map(doc), ...Array(3).fill(envoiPhotos(lourde)), filmer, ...Array(6).fill(doc(lourd))].map((un, i) => un(i))));
  noter('vidéos, photos et PDF ensemble', { videoMo: Math.round(video.data.length / 1048576), statuts: m2.r.map((r) => r.status || r.texte).join(' '), picMo: m2.pic, dontApi: m2.api, dontTmp: m2.tmp, attenteMaxMs: m2.attente });
  verifier(`vidéos, photos et PDF ensemble : sous ${LIMITE.api} Mo`, m2.pic < LIMITE.api, m2.pic);
  verifier('vidéos, photos et PDF ensemble : jamais 500 ni coupure', m2.r.every((r) => [201, 400, 503].includes(r.status)));
  verifier('vidéos, photos et PDF ensemble : l’API répond pendant ce temps', m2.attente < 2000, `${m2.attente} ms`);
  await sql('delete from documents');
  await sql('delete from listing_photos');
  await pause(2000);
  const repos = Math.round(b.memoire(b.famille(b.api.pid())));
  verifier('mémoire rendue après le tout : moins de 350 Mo', repos > 50 && repos < 350, repos);
  noter('API après le tout', { memoireMo: Math.round(b.memoire(b.famille(b.api.pid()))), tmpMo: Math.round(b.poids(b.api.tmp)), enfants: b.famille(b.api.pid()).length - 1 });
  verifier('aucun fichier de travail ni processus oublié', b.poids(b.api.tmp) < 0.1 && b.famille(b.api.pid()).length === 1);
  verifier('API jamais arrêtée', b.api.arrets.length === arrets, b.api.arrets.slice(arrets));

  b.debutScenario('worker : mémoire');
  await b.sansPlafond(equipe.nav);
  await sql(`insert into email_deliveries (template, recipients, subject, status, max_attempts, priority, audience, payload, created_at)
    select 'lead_received', array['rafale' || i || '@parcours.test'], 'Rafale ' || i, 'queued', 5, 'business', 'user', jsonb_build_object('subject', 'Rafale ' || i, 'html', repeat('<p>Bonjour</p>', 800), 'text', 'Bonjour'), now() - interval '20 minutes' from generate_series(1, 3000) i`);
  await sql(`insert into leads (reference, rubric, type, guest_name, guest_email, guest_phone, city, message, stage_id, sla_due_at)
    select 'ESSAI-' || i, 'transfer', 'cession_cabinet', 'Exemple ' || i, 'essai' || i || '@parcours.test', '+212661223344', 'Rabat', repeat('texte ', 200), (select id from lead_stages order by position limit 1), now() - interval '1 hour' from generate_series(1, 5000) i`);
  const file = new b.bullmq.Queue('leads', { connection: { url: b.env.REDIS_URL } });
  const noms = [...new Set((await file.getJobSchedulers(0, -1)).map((s) => s.name))];
  const avant = b.worker.arrets.length;
  const m = await mesurer(b.worker, async () => {
    const taches = await file.addBulk(noms.map((name) => ({ name, data: {}, opts: { attempts: 1 } })));
    await b.jusqua('tâches finies', async () => (await Promise.all(taches.map((t) => t.getState()))).every((e) => ['completed', 'failed', 'unknown'].includes(e)), 300_000, 1000).catch((e) => verifier('tâches finies', false, e.message));
    const rates = [];
    for (const t of taches) if ((await t.getState()) === 'failed') rates.push(`${t.name} : ${(await file.getJob(t.id)).failedReason}`);
    return rates;
  });
  await file.close();
  noter(`${noms.length} tâches ensemble, 3000 e-mails, 5000 demandes en retard`, { picMo: m.pic, dontTmp: m.tmp, apiAttenteMaxMs: m.attente });
  verifier(`worker sous ${LIMITE.worker} Mo`, m.pic < LIMITE.worker, m.pic);
  verifier('aucune tâche en échec', m.r.length === 0, m.r);
  verifier('worker jamais arrêté', b.worker.arrets.length === avant);
} catch (e) {
  verifier('joué jusqu’au bout', false, e.stack);
}
await b.terminer('pdf.json');
