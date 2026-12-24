/** Contrat d'API (api.contrat.json) : à jour avec le code, complet, et comparaison qui voit les ruptures. */
import { readFileSync } from 'node:fs';

import { beforeAll, describe, expect, it } from 'vitest';

import { contratTexte, FICHIER_CONTRAT } from '../scripts/api-contrat.js';
import { ruptures } from '../scripts/contrat/ruptures.js';

type Op = { security: unknown[]; 'x-wisal-acces': string; 'x-wisal-droits'?: string[]; requestBody?: { content: Record<string, { schema: Record<string, never> }> } };
let genere = '';
let paths: Record<string, Record<string, Op>> = {};
beforeAll(async () => {
  genere = await contratTexte();
  paths = (JSON.parse(genere) as { paths: typeof paths }).paths;
});

describe('api.contrat.json', () => {
  it('est à jour (sinon : npx tsx scripts/api-contrat.ts --write)', () => {
    // Pas de toBe : l'écart de deux textes de 700 Ko serait illisible
    expect(readFileSync(FICHIER_CONTRAT, 'utf8') === genere).toBe(true);
  });

  it('lit la garde de chaque route dans l’application', () => {
    expect(paths['/api/auth/login']!.post!['x-wisal-acces']).toBe('public');
    expect(paths['/api/immo/listings/{id}/contact']!.post!['x-wisal-acces']).toBe('public, compte reconnu');
    expect(paths['/api/notifications']!.get!['x-wisal-acces']).toBe('compte');
    // Droit posé sur un sous-routeur, puis droit plus fin posé dessous
    expect(paths['/api/admin/crm/leads']!.get!['x-wisal-droits']).toEqual(['can_access_admin']);
    const admin = Object.entries(paths).filter(([p]) => p.startsWith('/api/admin/')).flatMap(([, ops]) => Object.values(ops));
    expect(admin.length).toBeGreaterThan(300);
    expect(admin.filter((o) => o['x-wisal-acces'] !== 'equipe')).toEqual([]);
  });

  it('décrit les deux corps d’une route ouverte aux visiteurs, et les fichiers', () => {
    const corps = paths['/api/leads']!.post!.requestBody!.content['application/json']!.schema as unknown as { anyOf: { title: string }[] };
    expect(corps.anyOf.map((v) => v.title)).toEqual(['compte', 'visiteur']);
    expect(Object.keys(paths['/api/career/jobs/{id}/apply']!.post!.requestBody!.content)).toEqual(['multipart/form-data', 'application/json']);
  });
});

describe('ruptures entre deux contrats', () => {
  const objet = (properties: object, required: string[] = []) => ({ type: 'object', properties, required });
  const contrat = (corps: object, reponse: object = objet({ id: { type: 'string' } }, ['id']), acces = 'public', chemin = '/api/x/{id}') => ({
    paths: { [chemin]: { post: { 'x-wisal-acces': acces, requestBody: { content: { 'application/json': { schema: corps } } }, responses: { 201: { content: { 'application/json': { schema: reponse } } } } } } },
  });
  const base = objet({ nom: { type: 'string' }, genre: { enum: ['a', 'b'] }, prix: { type: 'number' } }, ['nom']);
  const avant = contrat(base);

  it('ne signale ni un ajout facultatif ni un paramètre de chemin renommé', () => {
    const plus = objet({ ...base.properties, genre: { enum: ['a', 'b', 'c'] }, note: { type: 'string' } }, ['nom']);
    expect(ruptures(avant, contrat(plus, objet({ id: { type: 'string' }, ref: { type: 'string' } }, ['id', 'ref']), 'public', '/api/x/{slug}'))).toEqual([]);
  });

  it.each([
    ['route retirée', { paths: {} }, 'POST /api/x/{id} : route retirée'],
    ['champ retiré', contrat(objet({ nom: { type: 'string' }, genre: { enum: ['a', 'b'] } }, ['nom'])), 'POST /api/x/{id} : corps.prix : champ retiré'],
    ['champ devenu obligatoire', contrat({ ...base, required: ['nom', 'prix'] }), 'POST /api/x/{id} : corps.prix : devenu obligatoire'],
    ['nouveau champ obligatoire', contrat(objet({ ...base.properties, note: { type: 'string' } }, ['nom', 'note'])), 'POST /api/x/{id} : corps.note : devenu obligatoire'],
    ['valeur retirée', contrat(objet({ ...base.properties, genre: { enum: ['a'] } }, ['nom'])), 'POST /api/x/{id} : corps.genre : valeur "b" retirée'],
    ['type changé', contrat(objet({ ...base.properties, prix: { type: 'string' } }, ['nom'])), 'POST /api/x/{id} : corps.prix : type number refusé'],
    ['compte exigé', contrat(base, undefined, 'compte'), 'POST /api/x/{id} : accès restreint (compte)'],
    ['champ de réponse retiré', contrat(base, objet({})), 'POST /api/x/{id} : réponse 201.id : champ retiré'],
    ['champ de réponse parfois vide', contrat(base, objet({ id: { anyOf: [{ type: 'string' }, { type: 'null' }] } }, ['id'])), 'POST /api/x/{id} : réponse 201.id : peut maintenant valoir null'],
  ])('%s', (_cas, apres, attendu) => {
    expect(ruptures(avant, apres)).toEqual([attendu]);
  });

  it('le contrat réel comparé à lui-même est compatible', () => {
    expect(ruptures(JSON.parse(genere), JSON.parse(genere))).toEqual([]);
  });
});
