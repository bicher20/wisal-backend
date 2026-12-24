// Commit construit, écrit dans /app/VERSION par le Dockerfile (A12-10) ; wisal-doctor le compare à versions.env.
// Source : argument de construction WISAL_COMMIT, sinon références Git du contexte (.dockerignore ne laisse passer que
// HEAD, packed-refs et refs : ni historique, ni configuration). Introuvable : « inconnu », la construction continue.
import { readFileSync } from 'node:fs';

const SHA = /^[0-9a-f]{40}$/;
const lire = (fichier) => {
  try {
    return readFileSync(fichier, 'utf8').trim();
  } catch {
    return '';
  }
};

function depuisGit() {
  const head = lire('.git/HEAD');
  const ref = /^ref: (refs\/[\w./-]+)$/.exec(head)?.[1];
  if (!ref || ref.includes('..')) return head;
  const groupee = lire('.git/packed-refs').split('\n').find((l) => l.endsWith(` ${ref}`));
  return lire(`.git/${ref}`) || groupee?.split(' ')[0] || '';
}

const demande = (process.env.WISAL_COMMIT ?? '').trim().toLowerCase();
const commit = [demande, depuisGit()].find((c) => SHA.test(c)) ?? 'inconnu';
// Sortie d'erreur : visible dans le journal de construction, jamais écrite dans /app/VERSION
if (demande && commit !== demande) console.error(`ATTENTION : WISAL_COMMIT ignoré (${JSON.stringify(demande.slice(0, 60))}), il faut les 40 caractères du commit. Version écrite : ${commit}`);
console.log(commit);
