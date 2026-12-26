// Variables de test (chargées avant chaque fichier). Les identifiants OpenFGA viennent de global-setup.
process.env.NODE_ENV = 'test';
process.env.WEB_URL ??= 'http://localhost:3000';
process.env.ADMIN_URL ??= 'http://localhost:3001';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgresql://postgres@127.0.0.1:5432/wisal_test';
process.env.REDIS_URL ??= 'redis://127.0.0.1:6379';
process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-test-secret';
process.env.TOKEN_PEPPER = 'test-pepper-test-pepper-test-pepper-test-pepper';
process.env.RESEND_API_KEY = '';
process.env.MEDIA_PUBLIC_URL ??= 'http://localhost:4000/media';
process.env.STORAGE_LOCAL_ROOT = './storage-test';
// Contrôle des sauvegardes : désactivé par défaut en test (le test de la règle fournit son propre fichier témoin)
process.env.BACKUP_STATUS_FILE = '';
process.env.GOOGLE_CLIENT_ID = 'wisal-test.apps.googleusercontent.com';
// Paiement CMI : identifiants factices de test (le faux rappel bancaire est signé avec la même clé)
process.env.CMI_ENABLED = 'true';
process.env.CMI_CLIENT_ID = '600000000';
process.env.CMI_STORE_KEY = 'CLE_MAGASIN_TEST';
process.env.API_PUBLIC_URL = 'http://localhost:4000';
