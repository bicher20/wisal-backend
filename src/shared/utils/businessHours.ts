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
