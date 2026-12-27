/**
 * Délai de rappel promis (décision du 27/12/2026) : une seule source, le réglage `leads.responseHours` (jours, heures, jours fériés, objectif),
 * celui qui sert aussi à mesurer la promesse. Les textes du site, des e-mails et des pages le citent par `{rappel}` et `{rappel_court}` ; la
 * date limite d'une demande se calcule ici. Sans import de service : lu par content.service.ts.
 */
import { addBusinessMinutes } from '../../shared/utils/businessHours.js';
import type { SettingValue } from '../settings/settings.service.js';

type Hours = SettingValue<'leads.responseHours'>;
type Day = keyof Hours['days'];
/** Lecture d'un texte du dictionnaire (`textOf`), donnée par l'appelant : pas d'import circulaire. */
type Text = (key: string, vars?: Record<string, string | number>) => string;

/** 120 → « 2 h », 90 → « 1 h 30 », 45 → « 45 min ». */
export function durationText(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return h ? (m ? `${h} h ${String(m).padStart(2, '0')}` : `${h} h`) : `${m} min`;
}
/** 9 → « 9 h », 9.5 → « 9 h 30 ». */
const clock = (h: number) => (h ? durationText(h * 60) : '0 h');
/** Nom du jour (1 = lundi) : le 1er janvier 2024 était un lundi. */
const dayName = (d: number) => new Intl.DateTimeFormat('fr-FR', { weekday: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2024, 0, d)));

/** Horaires en clair : jours de mêmes heures réunis, « 7 j/7 » seulement si les sept jours ont les mêmes heures. */
export function hoursText(h: Pick<Hours, 'days' | 'holidays'>, text: Text): string {
  const groups: { days: number[]; from: number; to: number }[] = [];
  for (let d = 1; d <= 7; d++) {
    const range = h.days[String(d) as Day];
    if (!range || range[1] <= range[0]) continue;
    const same = groups.find((g) => g.from === range[0] && g.to === range[1]);
    if (same) same.days.push(d);
    else groups.push({ days: [d], from: range[0], to: range[1] });
  }
  const parts = groups.map(({ days, from, to }) => {
    const first = days[0]!;
    const last = days.at(-1)!;
    const span = days.length === 7 ? text('rappel.tous_les_jours') : days.length > 2 && last - first === days.length - 1 ? text('rappel.du_au', { premier: dayName(first), dernier: dayName(last) }) : days.map(dayName).join(', ');
    return text('rappel.plage', { jours: span, debut: clock(from), fin: clock(to) });
  });
  if (h.holidays.length) parts.push(text('rappel.feries'));
  return parts.join(', ');
}

/** Variables communes des textes : `{rappel}` (délai et horaires) et `{rappel_court}` (délai seul). */
export function promiseVars(h: Hours, text: Text): { rappel: string; rappel_court: string } {
  const duree = durationText(h.targetMinutes);
  const horaires = hoursText(h, text);
  return { rappel: text('rappel.phrase', { duree, horaires }), rappel_court: text('rappel.court', { duree }) };
}

/** Date limite du rappel promis pour une demande : le délai compté dans les horaires réglés. */
export const callbackBy = (createdAt: Date, h: Hours): Date => addBusinessMinutes(createdAt, h.targetMinutes, h);
