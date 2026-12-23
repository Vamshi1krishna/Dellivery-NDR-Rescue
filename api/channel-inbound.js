import { hostedEvalService } from '../src/hosted-eval.js';
import { PrivateBlobStore } from '../src/vercel-blob-store.js';
import { liveWorkspaceEnabled } from '../src/features.js';
import { instrument } from '../src/telemetry.js';

export const config={api:{bodyParser:false}};
const service=liveWorkspaceEnabled()?hostedEvalService(new PrivateBlobStore(),process.env.EVAL_DATA_KEY):null;
export default instrument(async (req,res)=>{
  const reply=(status,body)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(body));};
  if (!service || req.method!=='POST') return reply(404,{error:'Not found'});
  let size=0; const chunks=[];
  for await (const chunk of req) {
    size+=chunk.length;
    if (size>16384) return reply(413,{error:'Request too large'});
    chunks.push(Buffer.from(chunk));
  }
  try {
    const result=await service.inbound(Buffer.concat(chunks).toString('utf8'),req.headers['x-channel-signature']);
    return reply(result.status,result.body);
  } catch { return reply(503,{error:'Request could not be completed'}); }
},'channel');
