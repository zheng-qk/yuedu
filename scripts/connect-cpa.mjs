// Import only CPA's local client key. No upstream account tokens or generation calls.
import {readFileSync,existsSync,copyFileSync} from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {ROOT,DATA,loadSecrets} from '../src/config.mjs';
import {CPA_MODEL} from '../src/requests.mjs';
import {cpaEndpoint} from '../src/providers.mjs';

const source=process.argv[2]||'D:/CLIProxyAPI/config.yaml';
const yaml=readFileSync(source,'utf8');
const block=yaml.match(/^api-keys:\s*\r?\n((?:[ \t]+[^\r\n]*(?:\r?\n|$))*)/m)?.[1];
const raw=block?.match(/^\s*-\s*(.+?)\s*$/m)?.[1];
if(!raw)throw Error('CPA 配置中未找到客户端 api-keys，请使用 NOVEL_CPA_API_KEY 配置');
let cpa;try{cpa=raw.startsWith('"')?JSON.parse(raw):raw.startsWith("'")?raw.slice(1,-1):raw.replace(/\s+#.*$/,'');}catch{throw Error('CPA 客户端密钥格式无效');}
if(!cpa||/[\r\n]/.test(cpa))throw Error('CPA 客户端密钥格式无效');
const endpoint=cpaEndpoint(),modelsUrl=endpoint.replace(/messages$/,'models');
const response=await fetch(modelsUrl,{headers:{Authorization:`Bearer ${cpa}`},signal:AbortSignal.timeout(15000)});
if(!response.ok)throw Error(`CPA 模型目录 HTTP ${response.status}，凭据未修改`);
const catalog=await response.json();
if(!catalog.data?.some(m=>m.id===CPA_MODEL&&m.owned_by==='antigravity'))throw Error('CPA 未列出指定的 Antigravity Opus 4.6，凭据未修改');
const saved=loadSecrets(),secretPath=path.join(DATA,'credentials.dpapi');
if(existsSync(secretPath))copyFileSync(secretPath,path.join(DATA,'backups',`credentials-before-cpa-${Date.now()}.dpapi`));
execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(ROOT,'scripts/secrets.ps1'),'-Action','write','-DataDir',DATA],{
  input:JSON.stringify({...saved,cpa}),encoding:'utf8',windowsHide:true,
  env:{...process.env,PSModulePath:path.join(process.env.SystemRoot||'C:/Windows','System32/WindowsPowerShell/v1.0/Modules')}
});
console.log(JSON.stringify({configured:true,endpoint,model:CPA_MODEL,provider:'antigravity',verification:'models-only; no generation'}));
