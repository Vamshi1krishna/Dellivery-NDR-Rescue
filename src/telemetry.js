// Log only fixed component names and numeric measurements. Never log URLs,
// headers, request bodies, customer text, or exception messages.
export function instrument(handler,component,{slowMs=5000,log=entry=>console.error(JSON.stringify(entry))}={}) {
  return async (req,res)=>{
    const start=performance.now(); let failed=false;
    try { return await handler(req,res); }
    catch (e) { failed=true; throw e; }
    finally {
      const durationMs=Math.round(performance.now()-start), status=failed?500:(res.statusCode || 200);
      if (failed || status>=500 || durationMs>=slowMs)
        log({event:failed || status>=500?'request_failure':'slow_request',component,status,durationMs});
    }
  };
}

export function hostedHealth(req,res) {
  const configured=/^[a-f\d]{64}$/i.test(process.env.DESK_DEMO_KEY || '') &&
    ((process.env.ENABLE_EVAL_HOOKS!=='true' && process.env.ENABLE_LIVE_WORKSPACE!=='true') || (/^[a-f\d]{64}$/i.test(process.env.EVAL_DATA_KEY || '') &&
      (process.env.OPS_LIVE_TOKEN || '').length>=16 && (process.env.CRON_SECRET || '').length>=16));
  const ok=req.method==='GET' && configured;
  res.writeHead(req.method!=='GET'?405:ok?200:503,{'Content-Type':'application/json','Cache-Control':'no-store'});
  res.end(JSON.stringify({ok}));
}

export function supportEmail() {
  const value=process.env.SUPPORT_EMAIL || '';
  return value.length<=254 && /^[A-Za-z0-9._+-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$/.test(value) ? value : null;
}
export function supportContact(req,res) {
  res.writeHead(req.method==='GET'?200:405,{'Content-Type':'application/json','Cache-Control':'no-store'});
  res.end(JSON.stringify(req.method==='GET'?{email:supportEmail()}:{error:'GET required'}));
}
