import { hostedEvalHandler } from '../src/hosted-eval.js';
import { PrivateBlobStore } from '../src/vercel-blob-store.js';
import { instrument } from '../src/telemetry.js';
import { evalHooksEnabled } from '../src/features.js';

const enabled=evalHooksEnabled();
export default instrument(hostedEvalHandler({
  backend:new PrivateBlobStore(),secret:process.env.EVAL_DATA_KEY,enabled
}),'evaluation');
