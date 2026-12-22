import { pathToFileURL } from 'node:url';

const marker='<!-- ndr-production-health-monitor -->';
const title='NDR Rescue Desk production health alert';
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));

export async function probe(url,{request=fetch,wait=pause}={}) {
  const target=new URL(url);
  if (target.protocol!=='https:' || target.username || target.password || target.search || target.hash || target.pathname!=='/health')
    throw Error('A public HTTPS /health URL is required');
  for (let attempt=0;attempt<3;attempt++) {
    try {
      const response=await request(target.href,{redirect:'error',signal:AbortSignal.timeout(10000)});
      if (response.ok && (await response.json())?.ok===true) return true;
    } catch { /* Retry a failed or malformed response. */ }
    if (attempt<2) await wait(2000);
  }
  return false;
}

export async function syncIncident(healthy,{repository,token,assignee,request=fetch}) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository || '') || !token ||
      !/^[A-Za-z0-9-]+$/.test(assignee || '')) throw Error('Invalid monitor configuration');
  const root='https://api.github.com/repos/'+repository;
  async function api(path,method='GET',body) {
    const response=await request(root+path,{method,redirect:'error',signal:AbortSignal.timeout(15000),
      headers:{authorization:'Bearer '+token,accept:'application/vnd.github+json',
        'content-type':'application/json','x-github-api-version':'2022-11-28'},
      ...(body===undefined?{}:{body:JSON.stringify(body)})});
    if (!response.ok) throw Error('GitHub monitor API returned '+response.status);
    return response.json();
  }
  let incident=null;
  for (let page=1;page<=10;page++) {
    const issues=await api('/issues?state=open&per_page=100&page='+page);
    if (!Array.isArray(issues)) throw Error('Invalid GitHub issue response');
    incident=issues.find(item=>!item.pull_request && item.title===title && item.body?.includes(marker));
    if (incident || issues.length<100) break;
    if (page===10) throw Error('Issue search limit reached');
  }
  if (!healthy && !incident) {
    await api('/issues','POST',{title,assignees:[assignee],body:marker+'\n\nThe production health check failed three times. Check the deployment, application logs and configuration. This issue closes automatically when the check recovers.'});
    return 'opened';
  }
  if (healthy && incident) {
    await api('/issues/'+incident.number,'PATCH',{state:'closed',state_reason:'completed'});
    return 'closed';
  }
  return healthy?'healthy':'already-open';
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const healthy=await probe(process.env.NDR_HEALTH_URL || 'https://dellivery-ndr-rescue-ruddy.vercel.app/health');
    const result=await syncIncident(healthy,{repository:process.env.GITHUB_REPOSITORY,
      token:process.env.GH_TOKEN,assignee:process.env.NDR_ALERT_ASSIGNEE || process.env.GITHUB_REPOSITORY_OWNER});
    console.log('Production health monitor: '+result);
    if (!healthy) process.exitCode=1;
  } catch {
    console.error('Production health monitor could not complete'); process.exitCode=1;
  }
}
