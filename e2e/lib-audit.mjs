import puppeteer from 'puppeteer-core';
import { readFileSync } from 'node:fs';
export const BASE = process.env.BASE ?? 'http://localhost:3000';
export const IGNORE = /tile\.openstreetmap|ERR_TUNNEL|401 \(Unauthorized\)|status of 401|accounts\.google|gsi\/client/;
export async function browser() {
  return puppeteer.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox', '--disable-gpu'], headless: true, protocolTimeout: 180000, timeout: 120000 });
}
export async function slug() {
  const r = await fetch('http://localhost:4000/api/immo/listings?perPage=1').then((r) => r.json());
  return r.items[0].slug;
}
export const PUBLIC = (s) => ['/', '/immo', '/immo?transaction=rent', '/immo?city=Casablanca&category=medical_floor', '/immo?maxPrice=20000&minSurface=80', '/immo?elevator=true&parking=true', '/immo?sort=price_desc', '/immo?page=2', '/immo?city=Inconnue', `/immo/annonce/${s}`, '/immo/annonce/introuvable-xyz', '/connexion', '/inscription', '/mot-de-passe-oublie'];
export const PRIVATE = ['/espace', '/espace/demandes', '/espace/messages', '/espace/favoris', '/espace/credits', '/espace/profil'];
/** Inscription complète dans le navigateur (code lu dans le journal du worker). */
export async function login(page) {
  const email = `audit.${Date.now()}@wisal.test`;
  await page.goto(`${BASE}/inscription`, { waitUntil: 'networkidle2' });
  for (const [n, v] of [['firstName', 'Audit'], ['lastName', 'Test'], ['organizationName', 'Cabinet Audit'], ['email', email], ['phone', '0612121212'], ['password', 'MotDePasse2026']]) await page.type(`input[name=${n}]`, v);
  if (await page.$('input[name=acceptTerms]')) await page.$eval('input[name=acceptTerms]', (el) => el.click()); // case CGU remplacée le 18/12 par une mention sous le bouton
  await page.click('button[type=submit]');
  await page.waitForFunction(() => document.body.innerText.includes('Dernière étape'), { timeout: 15000 });
  let code;
  for (let i = 0; i < 20 && !code; i++) {
    await new Promise((r) => setTimeout(r, 500));
    const log = readFileSync('/tmp/worker.log', 'utf8');
    const at = log.lastIndexOf(email);
    if (at >= 0) code = log.slice(at).match(/\b(\d{6})\b/)?.[1];
  }
  await page.keyboard.type(code);
  await page.waitForFunction(() => location.pathname === '/espace', { timeout: 15000 });
  return email;
}
