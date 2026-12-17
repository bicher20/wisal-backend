import { hash, verify } from '@node-rs/argon2';

// Argon2id, paramètres OWASP (19 Mio, 2 itérations)
const OPTIONS = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

// Empreinte factice : vérifiée quand l'email n'existe pas, pour un temps de réponse identique
let dummyHash: Promise<string> | undefined;

export function hashPassword(password: string): Promise<string> {
  return hash(password, OPTIONS);
}

export async function verifyPassword(passwordHash: string | undefined, password: string): Promise<boolean> {
  if (!passwordHash) {
    dummyHash ??= hash('mot-de-passe-factice-wisal', OPTIONS);
    await verify(await dummyHash, password).catch(() => false);
    return false;
  }
  return verify(passwordHash, password).catch(() => false);
}
