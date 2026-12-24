/**
 * Version de main à laquelle comparer le contrat d'API (job « contrat » de la CI) : écrit son commit, ou rien s'il n'y en a pas.
 *
 * - Sur main : la dernière image publiée avant ce commit, donc le dernier envoi dont « qualite » et « contrat » ont réussi. Un envoi
 *   refusé n'est jamais une référence : ni sa relance, ni l'envoi suivant ne laissent passer sa rupture.
 * - Lancement manuel sur une branche : son point de départ sur main. Une route ajoutée depuis à main n'est pas « retirée ».
 *
 * Une PR n'en a pas besoin : le premier parent de sa fusion d'essai est la version de main avec laquelle elle est essayée.
 * Lit l'API de GitHub avec le jeton de l'exécution (droits « contents » et « actions » en lecture). Une erreur de lecture arrête la CI.
 */
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export async function trouverReference({ depot, sha, surMain, lire }) {
  if (!surMain) return (await lire(`/repos/${depot}/compare/main...${sha}`)).merge_base_commit.sha;
  const { workflow_runs: executions } = await lire(`/repos/${depot}/actions/workflows/ci.yml/runs?branch=main&per_page=100`);
  const vus = new Set([sha]);
  for (const { id, head_sha: commit, event } of executions) {
    if (event === 'pull_request' || vus.has(commit)) continue;
    const { jobs } = await lire(`/repos/${depot}/actions/runs/${id}/jobs?per_page=100`);
    if (!jobs.some((j) => j.name === 'image' && j.conclusion === 'success')) continue;
    vus.add(commit);
    // « ahead » : ce commit vient après l'autre. Une relance ancienne ne se compare pas à une version plus récente
    if ((await lire(`/repos/${depot}/compare/${commit}...${sha}`)).status === 'ahead') return commit;
  }
  return null;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { GITHUB_API_URL: api = 'https://api.github.com', GITHUB_REPOSITORY: depot, GITHUB_SHA: sha, GITHUB_REF: ref, GITHUB_TOKEN: jeton } = process.env;
  const lire = async (chemin) => {
    const r = await globalThis.fetch(api + chemin, { headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${jeton}` }, signal: globalThis.AbortSignal.timeout(30_000) });
    if (!r.ok) throw new Error(`GitHub a répondu ${r.status} à ${chemin}`);
    return r.json();
  };
  process.stdout.write((await trouverReference({ depot, sha, surMain: ref === 'refs/heads/main', lire })) ?? '');
}
