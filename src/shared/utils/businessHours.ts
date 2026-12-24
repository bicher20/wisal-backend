/**
 * Calcul des échéances en heures ouvrées, au fuseau du Maroc (Africa/Casablanca),
 * jours fériés exclus. Utilisé pour les délais de premier contact (SLA) des leads.
 */
export type BusinessHours = {
  /** Plages par jour ISO (1 = lundi … 7 = dimanche) : [heure de début, heure de fin) en heures locales. */
  days: Partial<Record<'1' | '2' | '3' | '4' | '5' | '6' | '7', [number, number]>>;
  /** Jours fériés au format AAAA-MM-JJ (heure locale). */
  holidays: string[];
  timeZone: string;
};

const STEP_MIN = 5;

function localParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const weekdayMap: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
  return {
    isoDay: weekdayMap[get('weekday')] ?? 1,
    ymd: `${get('year')}-${get('month')}-${get('day')}`,
    minutes: Number(get('hour')) * 60 + Number(get('minute')),
  };
}

export function isBusinessTime(date: Date, cfg: BusinessHours): boolean {
  const p = localParts(date, cfg.timeZone);
  if (cfg.holidays.includes(p.ymd)) return false;
  const range = cfg.days[String(p.isoDay) as keyof BusinessHours['days']];
  if (!range) return false;
  return p.minutes >= range[0] * 60 && p.minutes < range[1] * 60;
}

/** Ajoute `minutes` ouvrées à `start`. Plafond de sécurité : 60 jours calendaires. */
export function addBusinessMinutes(start: Date, minutes: number, cfg: BusinessHours): Date {
  let remaining = minutes;
  // Alignement sur le pas de calcul
  let t = new Date(Math.ceil(start.getTime() / (STEP_MIN * 60_000)) * STEP_MIN * 60_000);
  const limit = start.getTime() + 60 * 24 * 3600_000;
  while (remaining > 0 && t.getTime() < limit) {
    if (isBusinessTime(t, cfg)) remaining -= STEP_MIN;
    t = new Date(t.getTime() + STEP_MIN * 60_000);
  }
  return t;
}

/**
 * Début (minuit local) du jour qui contient `date`, décalé de `jours`. Calculé avec le vrai décalage du fuseau à cette date :
 * le Maroc change d'heure autour du ramadan, une journée peut durer 23 ou 25 heures.
 */
export function debutDuJour(date: Date, timeZone: string, jours = 0): Date {
  const [y, m, d] = localParts(date, timeZone).ymd.split('-').map(Number) as [number, number, number];
  const minuitUtc = Date.UTC(y, m - 1, d + jours);
  const decalage = (t: number) => {
    const p = localParts(new Date(t), timeZone);
    return Date.parse(`${p.ymd}T00:00:00Z`) + p.minutes * 60_000 - t;
  };
  // Deux passes : le décalage lu à minuit UTC peut différer de celui de minuit local le jour du changement
  const essai = minuitUtc - decalage(minuitUtc);
  return new Date(minuitUtc - decalage(essai));
}
