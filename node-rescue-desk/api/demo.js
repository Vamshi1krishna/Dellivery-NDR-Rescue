import { readFileSync } from 'node:fs';
import { hostedDemoHandler } from '../src/hosted-demo.js';

const key = process.env.DESK_DEMO_KEY || readFileSync(new URL('../server/demo-key', import.meta.url), 'utf8').trim();
export default hostedDemoHandler(key);
