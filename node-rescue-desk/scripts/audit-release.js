import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

// Only these source paths are eligible for release. Runtime and pilot files
// are never included, even if someone accidentally stages them.
const roots=['src/','api/','public/','test/','scripts/','docs/','config/','.github/workflows/'];
const rootFiles=new Set(['.dockerignore','.env.example','.gitattributes','.gitignore',
  'Dockerfile','LICENSE','README.md','package.json','package-lock.json','vercel.json']);
const patterns=[
  ['private key',/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
  ['GitHub credential',/\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{20,}\b/],
  ['OpenAI credential',/\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/],
  ['AWS credential',/\bAKIA[0-9A-Z]{16}\b/],
  ['URL credential',/https?:\/\/[^/\s:@]+:[^/\s@]+@/i],
  ['private pilot identifier',/\bCONV\d{3}\b/]
];
const files=execFileSync('git',['ls-files','--cached','--others','--exclude-standard','-z'],{encoding:'utf8'})
  .split('\0').filter(Boolean).sort();
const findings=[], manifest=[];
const syntheticNumbers=['0'.repeat(10),'8'+'0'.repeat(9),'9'.repeat(10)];
for (const path of files) {
  if ((!rootFiles.has(path) && !roots.some(root=>path.startsWith(root))) ||
      /(?:^|\/)(?:\.data|\.env(?:\..*)?|pilot-pack|node_modules)(?:\/|$)/i.test(path) && path!=='.env.example' ||
      /\.(?:sqlite(?:-wal|-shm)?|db|key|zip|pem|p12|log)$/i.test(path)) {
    findings.push({path,rule:'prohibited path'}); continue;
  }
  const bytes=readFileSync(path);
  let content;
  try { content=new TextDecoder('utf-8',{fatal:true}).decode(bytes); }
  catch { findings.push({path,rule:'non-UTF-8 file'}); continue; }
  if (content.includes('\0')) findings.push({path,rule:'binary content'});
  for (const [rule,pattern] of patterns) if (pattern.test(content)) findings.push({path,rule});
  const phones=content.match(/(?<!\d)\d{10,15}(?!\d)/g) || [];
  for (const value of phones) {
    if (!path.startsWith('test/') || !syntheticNumbers.includes(value))
      findings.push({path,rule:'unreviewed phone-like number'});
  }
  manifest.push({path,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});
}
if (findings.length) {
  console.error(JSON.stringify({findings},null,2)); process.exitCode=1;
} else if (process.argv.includes('--json')) {
  console.log(JSON.stringify({files:manifest,findings:0}));
} else {
  console.log('Release audit passed for '+manifest.length+' files.');
}
