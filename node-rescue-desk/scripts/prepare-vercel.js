import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

// For a CLI deployment. Git deployments should set DESK_DEMO_KEY in Vercel instead.
mkdirSync('server', { recursive: true, mode: 0o700 });
if (!existsSync('server/demo-key')) {
  writeFileSync('server/demo-key', randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
}
console.log('Demo deployment key is ready. Keep server/demo-key out of Git.');
