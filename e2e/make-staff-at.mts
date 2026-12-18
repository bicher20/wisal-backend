// Crée un membre de l'équipe dans la base du dépôt courant (cwd = dossier d'un clone wisal-backend). Développement uniquement.
// Usage : (cd <clone> && npx tsx <dossier e2e>/make-staff-at.mts <email> [relation])
import path from 'node:path';
const root = process.cwd();
const imp = (p: string) => import(path.join(root, p));
const { db, pool } = await imp('src/db/client.ts');
const { staffGrants, users } = await imp('src/db/schema.ts');
const { hashPassword } = await imp('src/modules/auth/password.ts');
const { enqueueTuples, PLATFORM, userRef } = await imp('src/modules/authz/authz.service.ts');
const { generateReferralCode } = await imp('src/shared/utils/crypto.ts');
const email = process.argv[2]!;
const relation = process.argv[3] ?? 'super_admin';
await db.transaction(async (tx: any) => {
  const [u] = await tx.insert(users).values({ email, passwordHash: await hashPassword('StaffAudit2026'), firstName: 'Staff', lastName: 'Audit', phone: '+212600000001', accountType: 'practitioner', kind: 'staff', status: 'active', emailVerifiedAt: new Date(), referralCode: generateReferralCode() }).returning();
  await tx.insert(staffGrants).values({ userId: u!.id, relation }).onConflictDoNothing();
  await enqueueTuples(tx, { writes: [{ user: userRef(u!.id), relation, object: PLATFORM }] });
});
// Écrit tout de suite les droits OpenFGA (sans attendre le worker de ce clone, qui peut ne pas tourner)
const outboxFile = (await import('node:fs')).readdirSync(path.join(root, 'src/modules/outbox')).find((f) => f.endsWith('.ts') && !f.includes('test'))!;
const { processOutboxBatch } = await imp(`src/modules/outbox/${outboxFile}`);
for (let i = 0; i < 10 && (await processOutboxBatch(db)) > 0; i++);
console.log('STAFF_CREATED');
await pool.end();
