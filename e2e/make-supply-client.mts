// Compte client de test (email vérifié) pour e2e-supply. Usage : cd <backend> && npx tsx <dossier e2e>/make-supply-client.mts <email>
const B = process.cwd();
const { db, pool } = await import(`${B}/src/db/client.ts`);
const { users } = await import(`${B}/src/db/schema.ts`);
const { hashPassword } = await import(`${B}/src/modules/auth/password.ts`);
const { generateReferralCode } = await import(`${B}/src/shared/utils/crypto.ts`);
const { currentTermsVersion } = await import(`${B}/src/modules/auth/terms.ts`);
const email = process.argv[2]!;
const [u] = await db.insert(users).values({ email, passwordHash: await hashPassword('MotDePasse2026'), firstName: 'Karim', lastName: 'Alaoui', phone: '+212661234567', accountType: 'practitioner', status: 'active', emailVerifiedAt: new Date(), referralCode: generateReferralCode(), // CGU acceptées comme à l'inscription (#59, #62)
  termsAcceptedAt: new Date(), termsVersion: await currentTermsVersion(db) }).returning();
// Code de connexion émis d'avance (la connexion réutilise le code en cours) : pas besoin du worker d'emails
const { issueOtp } = await import(`${B}/src/modules/auth/otp.service.ts`);
console.log(await issueOtp(db, u.id, 'login'));
await pool.end();
