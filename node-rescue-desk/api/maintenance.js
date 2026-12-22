import { hostedEvalService } from '../src/hosted-eval.js';
import { PrivateBlobStore } from '../src/vercel-blob-store.js';
import { maintenanceHandler } from '../src/hosted-routes.js';
import { instrument } from '../src/telemetry.js';
const service=process.env.ENABLE_EVAL_HOOKS==='true'
  ? hostedEvalService(new PrivateBlobStore(),process.env.EVAL_DATA_KEY) : null;
export default instrument(maintenanceHandler(service,process.env.CRON_SECRET),'maintenance');
