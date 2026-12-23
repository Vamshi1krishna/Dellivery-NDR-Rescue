import { hostedEvalHandler } from '../src/hosted-eval.js';
import { PrivateBlobStore } from '../src/vercel-blob-store.js';
import { instrument } from '../src/telemetry.js';

const enabled=process.env.ENABLE_EVAL_HOOKS==='true';
export default instrument(hostedEvalHandler({
  backend:new PrivateBlobStore(),secret:process.env.EVAL_DATA_KEY,enabled
}),'evaluation');
