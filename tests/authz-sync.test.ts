import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { OpenFgaClient } from '@openfga/sdk';
import { describe, expect, it } from 'vitest';
import { modelSignature, syncAuthorizationModel } from '../src/modules/authz/model-sync.js';

// Publication automatique du modèle OpenFGA au démarrage (déploiement Dokploy) : serveur OpenFGA réel des tests.
const apiUrl = () => process.env.OPENFGA_API_URL!;
const modele = async () => JSON.parse(await readFile(path.resolve('authz/model.json'), 'utf8')) as Record<string, unknown>;
const run = promisify(execFile);
/** Lance le script avec Node directement : `npx` n'est pas un exécutable sous Windows. */
const script = (env: Record<string, string>) => run(process.execPath, ['--import', 'tsx', 'scripts/authz-sync.ts'], { env: { ...process.env, OPENFGA_API_URL: apiUrl(), ...env } });

describe('publication automatique du modèle OpenFGA', () => {
  it('crée le store au premier démarrage, puis ne republie rien tant que le modèle est inchangé', async () => {
    const storeName = `wisal-sync-${Date.now()}`;
    const model = await modele();
    const premier = await syncAuthorizationModel({ apiUrl: apiUrl(), storeName, model });
    expect(premier.storeCreated).toBe(true);
    expect(premier.modelWritten).toBe(true);

    const second = await syncAuthorizationModel({ apiUrl: apiUrl(), storeName, model });
    expect(second).toEqual({ storeId: premier.storeId, modelId: premier.modelId, storeCreated: false, modelWritten: false });
  });

  it('publie une nouvelle version quand model.json change (nouveau type), et la retrouve ensuite', async () => {
    const storeName = `wisal-sync-change-${Date.now()}`;
    const model = await modele();
    const v1 = await syncAuthorizationModel({ apiUrl: apiUrl(), storeName, model });
    const modifie = structuredClone(model) as { type_definitions: Array<Record<string, unknown>> };
    modifie.type_definitions.push({ type: 'essai_sync', relations: {}, metadata: null });
    const v2 = await syncAuthorizationModel({ apiUrl: apiUrl(), storeName, model: modifie });
    expect(v2.storeId).toBe(v1.storeId);
    expect(v2.modelWritten).toBe(true);
    expect(v2.modelId).not.toBe(v1.modelId);
    const latest = await new OpenFgaClient({ apiUrl: apiUrl(), storeId: v2.storeId }).readLatestAuthorizationModel();
    expect(latest.authorization_model?.id).toBe(v2.modelId);
    // Retour arrière du code : l'ancien contenu redevient la version courante
    const v3 = await syncAuthorizationModel({ apiUrl: apiUrl(), storeName, model });
    expect(v3.modelWritten).toBe(true);
    expect(modelSignature(model)).not.toBe(modelSignature(modifie));
  });

  it('utilise OPENFGA_STORE_ID quand il est fourni et refuse les stores homonymes', async () => {
    const storeName = `wisal-sync-double-${Date.now()}`;
    const racine = new OpenFgaClient({ apiUrl: apiUrl() });
    const a = await racine.createStore({ name: storeName });
    await racine.createStore({ name: storeName });
    await expect(syncAuthorizationModel({ apiUrl: apiUrl(), storeName, model: await modele() })).rejects.toThrow(/Plusieurs stores/);
    const choisi = await syncAuthorizationModel({ apiUrl: apiUrl(), storeName, storeId: a.id, model: await modele() });
    expect(choisi.storeId).toBe(a.id);
  });

  it('tech-09 : API et worker démarrés au même instant convergent vers un seul store (tri déterministe)', async () => {
    const storeName = `wisal-sync-course-${Date.now()}`;
    const model = await modele();
    const results = await Promise.all([1, 2, 3].map(() => syncAuthorizationModel({ apiUrl: apiUrl(), storeName, model })));
    expect(new Set(results.map((r) => r.storeId)).size).toBe(1);
    const stores = ((await new OpenFgaClient({ apiUrl: apiUrl() }).listStores({ pageSize: 100 })).stores ?? []).filter((s) => s.name === storeName);
    expect(stores).toHaveLength(1);
    // Redémarrage : le store unique est retrouvé, sans erreur « plusieurs stores »
    expect((await syncAuthorizationModel({ apiUrl: apiUrl(), storeName, model })).storeId).toBe(results[0]!.storeId);
  });

  it('le script imprime uniquement des lignes export sûres pour eval', async () => {
    const storeName = `wisal-sync-script-${Date.now()}`;
    const { stdout } = await script({ OPENFGA_STORE_ID: '', OPENFGA_STORE_NAME: storeName });
    expect(stdout).toMatch(/^export OPENFGA_STORE_ID=[0-9A-Z]{26}\nexport OPENFGA_MODEL_ID=[0-9A-Z]{26}\n$/);
    // Refusé par le contrôle de l'identifiant, sans aucune ligne à évaluer
    await expect(script({ OPENFGA_STORE_ID: 'x; rm -rf /' })).rejects.toMatchObject({ code: 1, stdout: '', stderr: expect.stringContaining('OPENFGA_STORE_ID invalide') });
  });
});
