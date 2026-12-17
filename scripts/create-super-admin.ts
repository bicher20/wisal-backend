/**
 * Crée (ou promeut) un membre de l'équipe Wisal avec le rôle super_admin.
 *   npm run admin:create -- --email sara@wisal.ma --first Sara --last Alaoui --phone 0612345678
 * Le mot de passe est demandé dans le terminal (jamais en argument ni dans l'historique).
 */
import { createInterface } from 'node:readline/promises';
import { sql } from 'drizzle-orm';
import { db, pool } from '../src/db/client.js';
import { staffGrants, users } from '../src/db/schema.js';
import { hashPassword } from '../src/modules/auth/password.js';
import { enqueueTuples, PLATFORM, userRef } from '../src/modules/authz/authz.service.js';
import { audit } from '../src/modules/audit/audit.service.js';
import { generateReferralCode } from '../src/shared/utils/crypto.js';
import { email as emailSchema, moroccanPhone, password as passwordSchema } from '../src/modules/auth/auth.schema.js';

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
};

const email = emailSchema.parse(arg('email'));
const rl = createInterface({ input: process.stdin, output: process.stdout });
const pwd = passwordSchema.parse(await rl.question('Mot de passe (10 caractères min.) : '));
rl.close();

await db.transaction(async (tx) => {
  const [existing] = await tx.select().from(users).where(sql`lower(${users.email}) = ${email}`);
  const passwordHash = await hashPassword(pwd);
  const user =
    existing ??
    (
      await tx
        .insert(users)
        .values({
          email,
          passwordHash,
          firstName: arg('first') ?? 'Admin',
          lastName: arg('last') ?? 'Wisal',
          phone: moroccanPhone.parse(arg('phone') ?? '0600000000'),
          accountType: 'practitioner',
          kind: 'staff',
          status: 'active',
          emailVerifiedAt: new Date(),
          referralCode: generateReferralCode(),
        })
        .returning()
    )[0]!;
  if (existing) await tx.update(users).set({ kind: 'staff', status: 'active', passwordHash }).where(sql`${users.id} = ${user.id}`);
  await tx.insert(staffGrants).values({ userId: user.id, relation: 'super_admin' }).onConflictDoNothing();
  await enqueueTuples(tx, { writes: [{ user: userRef(user.id), relation: 'super_admin', object: PLATFORM }] });
  await audit(tx, { action: 'staff.super_admin_created', targetType: 'user', targetId: user.id });
  process.stdout.write(`Super admin prêt : ${email} (droits appliqués par le worker)\n`);
});
await pool.end();
