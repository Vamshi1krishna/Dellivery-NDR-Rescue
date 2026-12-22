import { hostedEvalService } from '../src/hosted-eval.js';
import { PrivateBlobStore } from '../src/vercel-blob-store.js';
import { customerHandler } from '../src/hosted-routes.js';
const service=process.env.ENABLE_EVAL_HOOKS==='true'
  ? hostedEvalService(new PrivateBlobStore(),process.env.EVAL_DATA_KEY) : null;
export default customerHandler(service);
