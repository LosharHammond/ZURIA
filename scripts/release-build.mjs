// Vercel release gate; normal `npm run build` remains a local Next.js build.
import { spawnSync } from 'node:child_process';
function run(script, args = []) {
  const result = spawnSync(process.execPath, [script, ...args], { stdio: 'inherit', env: process.env });
  if (result.error || result.status !== 0) process.exit(result.status || 1);
}
const production = process.env.VERCEL_ENV === 'production';
if (production) run('scripts/deploy-firestore-rules.mjs');
run('node_modules/jest/bin/jest.js', ['--runInBand', '--no-coverage']);
run('node_modules/typescript/bin/tsc', ['--noEmit']);
run('node_modules/next/dist/bin/next', ['build']);
if (production) run('scripts/deploy-firestore-rules.mjs', ['--deploy']);
