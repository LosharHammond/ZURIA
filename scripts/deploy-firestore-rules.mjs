// Explicit release helper. Never runs as part of a normal build or preview.
// Uses the existing server credential in the deployment environment only.
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { cert, initializeApp } from 'firebase-admin/app';
import { getSecurityRules } from 'firebase-admin/security-rules';

const deploying = process.argv.includes('--deploy');
const expectedProject = JSON.parse(await readFile(new URL('../.firebaserc', import.meta.url), 'utf8')).projects.default;
const projectId = process.env.FIREBASE_PROJECT_ID || process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
if (!projectId || projectId !== expectedProject) throw new Error('Firebase project does not match .firebaserc. No rules changed.');
if (deploying && process.env.VERCEL_ENV !== 'production') throw new Error('Rules release requires an explicit production deployment.');
const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
const privateKey = (process.env.FIREBASE_PRIVATE_KEY || '').replace(/^["']|["']$/g, '').replace(/\\n/g, '\n').replace(/\r/g, '');
if (!clientEmail || !privateKey.includes('BEGIN PRIVATE KEY')) throw new Error('Existing Firebase server credential is missing.');
const source = await readFile(new URL('../firestore.rules', import.meta.url), 'utf8');
const hash = (text) => createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');
const app = initializeApp({ projectId, credential: cert({ projectId, clientEmail, privateKey }) }, 'rules-release');
const rules = getSecurityRules(app);
try {
  const previous = await rules.getFirestoreRuleset();
  console.log(`Firebase rules project: ${projectId}; previous ruleset: ${previous.name}`);
  const currentSource = previous.source.some((file) => hash(file.content) === hash(source));
  if (currentSource) {
    console.log(`Firestore rules already match source SHA256 ${hash(source)}.`);
  } else if (!deploying) {
    console.log('Rules differ; check completed without changing the active release.');
  } else {
    const candidate = await rules.createRuleset({ name: 'firestore.rules', content: source });
    await rules.releaseFirestoreRuleset(candidate);
    const active = await rules.getFirestoreRuleset();
    if (active.name !== candidate.name || !active.source.some((file) => hash(file.content) === hash(source))) {
      throw new Error('Released rules could not be verified. Check the Firebase release before continuing.');
    }
    console.log(`Firestore rules released and verified: ${active.name}; SHA256 ${hash(source)}.`);
  }
} catch (error) {
  // Never serialize SDK errors: they may carry credential-bearing request data.
  console.error(`Firestore rules operation failed (${error?.code || 'unknown'}). Check Firebase Rules permissions for the existing service account.`);
  process.exitCode = 1;
}
