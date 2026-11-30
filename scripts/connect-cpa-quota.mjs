// Import the existing local management key, never account OAuth tokens.
import {readFileSync,existsSync,copyFileSync} from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {ROOT,DATA,config,loadSecrets} from '../src/config.mjs';
import {CpaQuota} from '../src/cpa-quota.mjs';

const source=process.argv[2]||'D:/CLIProxyAPI/view-usage.ps1';
const key=process.env.NOVEL_CPA_MANAGEMENT_KEY||readFileSync(source,'utf8').match(/Authorization\s*=\s*["']Bearer\s+([^"']+)/i)?.[1];
if(!key||/[\r\n]/.test(key))throw Error('未找到 CPA 管理密钥；可通过 NOVEL_CPA_MANAGEMENT_KEY 配置');
const quota=new CpaQuota({key,baseUrl:config.cpaBaseUrl});
const result=await quota.refresh();
if(result.error||!result.accounts.some(a=>!a.error))throw Error('CPA 额度读取未成功，凭据未修改');
const saved=loadSecrets(),secretPath=path.join(DATA,'credentials.dpapi');
if(existsSync(secretPath))copyFileSync(secretPath,path.join(DATA,'backups',`credentials-before-cpa-quota-${Date.now()}.dpapi`));
execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(ROOT,'scripts/secrets.ps1'),'-Action','write','-DataDir',DATA],{
  input:JSON.stringify({...saved,cpaManagement:key}),encoding:'utf8',windowsHide:true,
  env:{...process.env,PSModulePath:path.join(process.env.SystemRoot||'C:/Windows','System32/WindowsPowerShell/v1.0/Modules')}
});
console.log(JSON.stringify({configured:true,accounts:result.accounts.length,verification:'quota only; no generation',quota:result.accounts.map(({label,windows})=>({label,windows}))}));
