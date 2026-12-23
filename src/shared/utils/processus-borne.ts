import { execFile, spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Pourquoi un processus a été coupé : mémoire dépassée, délai dépassé, ou mémoire impossible à mesurer. */
export type MotifArret = 'memoire' | 'delai' | 'mesure';

export class ProcessusArrete extends Error {
  constructor(
    readonly motif: MotifArret,
    commande: string,
    readonly picMo: number,
  ) {
    super(`${commande} : arrêté (${motif}, pic mesuré ${Math.round(picMo)} Mo)`);
    this.name = 'ProcessusArrete';
  }
}

/** Écrit, suivi de la mémoire en Mo, sur la sortie d'erreur par un processus qui se coupe lui-même (documents/pdf.enfant.ts). */
export const MARQUE_MEMOIRE = 'WISAL_MEMOIRE_DEPASSEE';

/** Mémoire réelle (RSS) d'un processus en Mo ; null si elle n'a pas pu être lue (processus terminé, outil absent). */
export async function memoireMo(pid: number): Promise<number | null> {
  try {
    if (process.platform === 'linux') {
      const m = /^VmRSS:\s+(\d+) kB/m.exec(await readFile(`/proc/${pid}/status`, 'utf8'));
      return m ? Number(m[1]) / 1024 : null;
    }
    if (process.platform === 'win32') {
      // Dernière colonne : « 45 232 Ko » (séparateur et unité selon la langue de Windows, toujours en kibioctets)
      const { stdout } = await run('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 10_000 });
      const ko = stdout.includes(`"${pid}"`) ? stdout.trim().split('","').pop()?.replace(/\D/g, '') : '';
      return ko ? Number(ko) / 1024 : null;
    }
    const { stdout } = await run('ps', ['-o', 'rss=', '-p', String(pid)], { timeout: 5000 });
    return stdout.trim() ? Number(stdout.trim()) / 1024 : null;
  } catch {
    return null;
  }
}

/** Environnement réduit au nécessaire : un outil qui lit un fichier reçu n'a jamais accès aux secrets de l'API. */
function envMinimal(): NodeJS.ProcessEnv {
  const garder = ['PATH', 'Path', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'windir', 'LANG', 'LC_ALL', 'LD_LIBRARY_PATH'];
  return Object.fromEntries(garder.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]));
}

const SORTIE_MAX = 1024 * 1024;
/** Intervalle de mesure : lecture de /proc sous Linux (production), commande `tasklist` ou `ps` ailleurs (plus coûteuse). */
const INTERVALLE_MS = process.platform === 'linux' ? 50 : 500;
const MESURES_RATEES_MAX = 10;

/**
 * Lance un outil sur un fichier non fiable avec deux bornes : la mémoire réelle du processus, mesurée en continu, et la
 * durée. Au-delà, il est coupé net (SIGKILL) et `ProcessusArrete` est levée. Une mémoire impossible à mesurer coupe aussi.
 * `--max-old-space-size` ne suffit pas : il ne compte pas les tampons (445 Mo mesurés pour 200 demandés).
 */
export async function lancerBorne(cmd: string, args: string[], bornes: { memoireMaxMo: number; delaiMs: number }): Promise<{ stdout: string; stderr: string; picMo: number }> {
  return new Promise((resolve, reject) => {
    const enfant = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: envMinimal() });
    let stdout = '';
    let stderr = '';
    let picMo = 0;
    let fini = false;
    let motif: MotifArret | undefined;
    const couper = (m: MotifArret) => {
      motif ??= m;
      enfant.kill('SIGKILL');
    };
    const minuterie = setTimeout(() => couper('delai'), bornes.delaiMs);
    const terminer = () => {
      fini = true;
      clearTimeout(minuterie);
    };
    enfant.stdout.on('data', (d: Buffer) => (stdout.length < SORTIE_MAX ? (stdout += d.toString()) : undefined));
    enfant.stderr.on('data', (d: Buffer) => (stderr.length < SORTIE_MAX ? (stderr += d.toString()) : undefined));
    enfant.on('error', (err) => {
      terminer();
      reject(err);
    });
    enfant.on('close', (code, signal) => {
      terminer();
      const marque = stderr.indexOf(MARQUE_MEMOIRE);
      if (!motif && marque >= 0) {
        motif = 'memoire';
        picMo = Math.max(picMo, Number.parseInt(stderr.slice(marque + MARQUE_MEMOIRE.length), 10) || 0);
      }
      if (motif) reject(new ProcessusArrete(motif, cmd, picMo));
      else if (code !== 0) reject(new Error(`${cmd} : code ${code ?? signal} ${stderr.slice(0, 500)}`));
      else resolve({ stdout, stderr, picMo });
    });
    const surveiller = async () => {
      let ratees = 0;
      while (!fini && enfant.pid) {
        const mo = await memoireMo(enfant.pid);
        if (fini) return;
        if (mo === null) {
          if (++ratees >= MESURES_RATEES_MAX) return couper('mesure');
        } else {
          ratees = 0;
          picMo = Math.max(picMo, mo);
          if (mo > bornes.memoireMaxMo) return couper('memoire');
        }
        await new Promise((r) => setTimeout(r, INTERVALLE_MS));
      }
    };
    void surveiller();
  });
}
