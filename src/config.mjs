import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { mkdirSync, existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA = path.resolve(process.env.NOVEL_DATA || path.join(ROOT, 'data'));
mkdirSync(DATA, {recursive:true});
for (const dir of ['images','pi-sessions','backups']) mkdirSync(path.join(DATA, dir), {recursive:true});
const readConfig=name=>existsSync(path.join(DATA,name))?JSON.parse(readFileSync(path.join(DATA,name),'utf8')):{};
const local={...readConfig('deployment.json'),...readConfig('config.json')};
export const config = {
  port: Number(process.env.PORT || local.port || 3219),
  tailHost: local.tailHost || '',
  tailIP: local.tailIP || '',
  tailUser: local.tailUser || '',
  referenceDir: local.referenceDir || path.join(DATA,'references'),
  localImageDir: process.env.NOVEL_LOCAL_IMAGE_DIR || local.localImageDir || path.join(DATA,'local-images'),
  piDir: process.env.PI_PACKAGE_DIR || local.piDir || path.join(ROOT,'node_modules','@earendil-works','pi-coding-agent'),
  piAuth: local.piAuth || path.join(os.homedir(),'.pi/agent/auth.json'),
  codexModel: local.codexModel || 'gpt-6.1-sol',
  cpaBaseUrl: process.env.NOVEL_CPA_BASE_URL || local.cpaBaseUrl || 'http://127.0.0.1:8317/v1',
  geminiProject: process.env.NOVEL_GOOGLE_PROJECT || local.geminiProject || '',
  noClaude: process.env.NOVEL_NO_CLAUDE === '1',
  testMode: process.env.NOVEL_TEST_MODE === '1',
};
export function loadSecrets() {
  let saved = {};
  if (existsSync(path.join(DATA,'credentials.dpapi'))) {
    const raw = execFileSync('powershell.exe', ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(ROOT,'scripts/secrets.ps1'),'-Action','read','-DataDir',DATA], {encoding:'utf8',windowsHide:true,env:{...process.env,PSModulePath:path.join(process.env.SystemRoot||'C:/Windows','System32/WindowsPowerShell/v1.0/Modules')}});
    saved = JSON.parse(raw.replace(/^\uFEFF/,''));
  }
  return {...saved,deepseek:process.env.DEEPSEEK_API_KEY || saved.deepseek, openrouter:process.env.OPENROUTER_API_KEY || saved.openrouter, gemini:process.env.GEMINI_API_KEY || saved.gemini, cpa:process.env.NOVEL_CPA_API_KEY || saved.cpa,cpaManagement:process.env.NOVEL_CPA_MANAGEMENT_KEY || saved.cpaManagement};
}
