import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {config,loadSecrets} from '../src/config.mjs';
import {WRITER_SYSTEM} from '../src/requests.mjs';
import {GEMINI_WEB_INSTRUCTION} from '../src/gemini.mjs';
import {ILLUSTRATION_STYLE,illustrationPrompt} from '../src/illustration-prompts.mjs';
import {CHARACTER_NAMES,DRACONIA} from '../src/characters.mjs';
import {bundledReferences,PREFERRED} from '../src/reference-images.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),android=path.join(root,'android'),build=path.join(android,'build');
const github=process.argv.includes('--github-release');
const releaseDirectory=path.join(android,github?'private/github-candidate':process.argv.includes('--staged')?'private/candidate':'releases');
const sdk=process.env.NOVEL_ANDROID_TOOLS||path.join(root,'.android-tools');
const jdk=process.env.NOVEL_JAVA_HOME||path.join(sdk,fs.readdirSync(sdk).find(n=>n.startsWith('jdk-17'))||'missing-jdk');
const bt=path.join(sdk,'android-15'),jar=path.join(sdk,'android-35-ext15','android.jar');
for(const name of ['private','releases'])fs.mkdirSync(path.join(android,name),{recursive:true});
fs.mkdirSync(releaseDirectory,{recursive:true});
if(!fs.existsSync(jar)||!fs.existsSync(path.join(bt,'aapt2.exe')))throw Error('缺少 Android SDK 35。参见 android/README.md。');
// Only the generated build directory is replaced; private signing material is outside it.
if(path.resolve(build)!==path.join(root,'android','build'))throw Error('构建路径校验失败');
fs.rmSync(build,{recursive:true,force:true});for(const d of ['assets/web','assets/refs','generated','classes','dex'])fs.mkdirSync(path.join(build,d),{recursive:true});
const version=JSON.parse(fs.readFileSync(path.join(android,'version.json'),'utf8'));if(!/^[0-9.]+$/.test(version.name)||!Number.isInteger(version.code)||version.code<1)throw Error('无效版本');
const secretPath=path.join(android,'private','signing.json');
let signing;if(fs.existsSync(secretPath))signing=JSON.parse(fs.readFileSync(secretPath,'utf8'));else{signing={password:crypto.randomBytes(32).toString('hex')};fs.writeFileSync(secretPath,JSON.stringify(signing));}
const env={...process.env,JAVA_HOME:jdk,APK_SIGNING_PASSWORD:signing.password};
function run(binary,args,options={}){try{return execFileSync(binary,args,{cwd:root,env,windowsHide:true,encoding:'utf8',stdio:'pipe',maxBuffer:8*1024*1024,...options});}catch(e){throw Error((e.stderr?.toString()||e.stdout?.toString()||e.message).replaceAll(signing.password,'[签名密码已隐藏]'));}}
const java=path.join(jdk,'bin','java.exe'),keytool=path.join(jdk,'bin','keytool.exe'),keystore=path.join(android,'private','release.p12');
if(!fs.existsSync(keystore))run(keytool,['-genkeypair','-keystore',keystore,'-storetype','PKCS12','-storepass:env','APK_SIGNING_PASSWORD','-keypass:env','APK_SIGNING_PASSWORD','-alias','zhangjian','-keyalg','RSA','-keysize','3072','-validity','10000','-dname','CN=Zhangjian Private Android, O=Personal']);
const cert=path.join(build,'signer.der');run(keytool,['-exportcert','-keystore',keystore,'-storepass:env','APK_SIGNING_PASSWORD','-alias','zhangjian','-file',cert]);
const signer=crypto.createHash('sha256').update(fs.readFileSync(cert)).digest('hex');
const computer=github||!config.tailHost?'':`http://${config.tailHost}:3221`;
if(computer&&!/^http:\/\/[a-z0-9-]+\.[a-z0-9-]+\.ts\.net:3221$/.test(computer))throw Error('Tailscale 主机名无效');
fs.writeFileSync(path.join(build,'generated','BuildInfo.java'),`package cn.zhangjian.studio; public final class BuildInfo { public static final String VERSION_NAME="${version.name}"; public static final int VERSION_CODE=${version.code}; public static final String SIGNER_SHA256="${signer}"; public static final String COMPUTER_URL=${JSON.stringify(computer)}; }\n`);
const manifest=fs.readFileSync(path.join(android,'AndroidManifest.xml'),'utf8').replace(/android:versionCode="[^"]+"/,`android:versionCode="${version.code}"`).replace(/android:versionName="[^"]+"/,`android:versionName="${version.name}"`);fs.writeFileSync(path.join(build,'AndroidManifest.xml'),manifest);
for(const name of fs.readdirSync(path.join(root,'public')))if(fs.statSync(path.join(root,'public',name)).isFile())fs.copyFileSync(path.join(root,'public',name),path.join(build,'assets/web',name));
const web=path.join(build,'assets/web');function replaceOnce(text,from,to){if(!text.includes(from))throw Error('桌面界面结构已变化，无法安全生成手机版：'+String(from).slice(0,100));return text.replace(from,to);}
let ui=fs.readFileSync(path.join(web,'app.js'),'utf8');
ui=replaceOnce(ui,ui.slice(ui.indexOf('function settingsPage(){'),ui.indexOf('function restoreModel(){')),fs.readFileSync(path.join(android,'web/settings.inc.js'),'utf8')+'\n');
ui=ui.replace(/if\('serviceWorker'in navigator&&window\.isSecureContext\)navigator\.serviceWorker\.register\('\/sw\.js'\)\.catch\(\(\)=>\{\}\);/, '');
ui=replaceOnce(ui,'try{await refresh();','async function mobileBoot(){try{await refresh();');
ui=replaceOnce(ui,'setInterval(poll,2000);','setInterval(poll,2000);}\nvoid mobileBoot();');
ui=ui.replace("toast('任务已提交，电脑会继续处理')","toast(j.executor==='computer'?'任务已交给电脑，断线后仍继续处理':'任务已提交，手机会继续处理')");
ui=ui.replaceAll("$('#connection-status').textContent='电脑服务在线'","$('#connection-status').textContent=state.mobile?.sync?.executor==='computer'?'电脑优先执行':'手机独立运行'");
ui=ui.replaceAll('电脑会继续处理','手机会继续处理').replaceAll('章节会保存在电脑','章节会保存在本机').replaceAll('提交后可关闭网页','提交后可切换应用').replaceAll('电脑服务在线','手机独立运行').replaceAll('电脑正在合成整章，播放开始后即可锁屏。','手机正在合成中文音频，播放开始后即可锁屏。').replaceAll('请确认电脑服务正在运行，并连接 Tailscale。','请重新启动悦读；本机书架无需电脑或 Tailscale。').replaceAll('Pi · ${names[state.settings.mainProvider]}','${names[state.settings.mainProvider]}');
fs.writeFileSync(path.join(web,'app.js'),ui);
let api=fs.readFileSync(path.join(web,'api-client.js'),'utf8').replaceAll('无法连接电脑服务，请检查电脑与 Tailscale 连接。','无法读取本机服务，请重新打开悦读。').replaceAll('电脑服务暂时未正常响应','本机服务暂时未正常响应');fs.writeFileSync(path.join(web,'api-client.js'),api);
let html=fs.readFileSync(path.join(web,'index.html'),'utf8');html=replaceOnce(html,'</head>','<link rel="stylesheet" href="/mobile.css"><script src="/mobile.js"></script></head>');fs.writeFileSync(path.join(web,'index.html'),html);
for(const name of ['mobile.js','mobile.css','audio-narrator.js'])fs.copyFileSync(path.join(android,'web',name),path.join(web,name));
const managerSource=fs.readFileSync(path.join(root,'src/manager.mjs'),'utf8'),manager=managerSource.match(/const SYSTEM='([^']+)';/)?.[1];if(!manager)throw Error('无法提取助手系统提示词');
const referenceRules=illustrationPrompt('SCENE',[{description:'REF'}]).split('必须认真逐张参考所附原始图片。')[1]?.split('\n\n上述')[0];if(!referenceRules)throw Error('无法提取参考图规则');
fs.writeFileSync(path.join(build,'assets/prompts.json'),JSON.stringify({writer:WRITER_SYSTEM,planningWeb:GEMINI_WEB_INSTRUCTION,manager,codexModel:config.codexModel,illustrationStyle:ILLUSTRATION_STYLE,referenceRules:'必须认真逐张参考所附原始图片。'+referenceRules}));
let references=[],seed={};
if(!github){
  run('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(root,'scripts/prepare-reference-portraits.ps1'),'-Source',path.join(config.referenceDir,'yb.jpg')]);
  const originals=bundledReferences(config.referenceDir);
  if(originals.filter(r=>!r.legacy).length!==PREFERRED.length)throw Error('缺少内置角色参考图');
  references=originals.map(({path:file,...ref})=>{fs.copyFileSync(file,path.join(build,'assets/refs',ref.name));return ref;});
  seed={key:loadSecrets().gemini||'',project:config.geminiProject};
  if(!seed.key||!seed.project)throw Error('本机 Google 凭据或项目尚未配置，无法制作预配置私人包');
}
fs.writeFileSync(path.join(build,'assets/characters.json'),JSON.stringify({names:CHARACTER_NAMES,draconia:DRACONIA}));
fs.writeFileSync(path.join(build,'assets/references.json'),JSON.stringify(references));
fs.copyFileSync(path.join(android,'NOTICE.txt'),path.join(build,'assets/NOTICE-Pi.txt'));
fs.writeFileSync(path.join(build,'assets/bootstrap.json'),JSON.stringify(seed));
console.log(github?'Prepared GitHub build without local configuration or bundled reference pictures.':'Prepared private mobile assets and Google configuration (values hidden).');
run(path.join(bt,'aapt2.exe'),['compile','--dir',path.join(android,'res'),'-o',path.join(build,'resources.zip')]);
run(path.join(bt,'aapt2.exe'),['link','-I',jar,'--manifest',path.join(build,'AndroidManifest.xml'),'--java',path.join(build,'generated'),'-o',path.join(build,'base.apk'),path.join(build,'resources.zip')]);
// This Windows aapt2 build emits backslashes for nested -A entries. JAR writes portable ZIP paths.
run(path.join(jdk,'bin/jar.exe'),['uf',path.join(build,'base.apk'),'-C',build,'assets']);
const files=directory=>fs.readdirSync(directory,{withFileTypes:true}).flatMap(entry=>entry.isDirectory()?files(path.join(directory,entry.name)):[path.join(directory,entry.name)]);
const sources=[...files(path.join(android,'src')),...files(path.join(build,'generated'))].filter(f=>f.endsWith('.java'));
const javacArgs=path.join(build,'javac.args');fs.writeFileSync(javacArgs,['-encoding UTF-8','-source 8','-target 8','-Xlint:unchecked','-bootclasspath "'+[jar,path.join(bt,'core-lambda-stubs.jar')].join(path.delimiter).replaceAll('\\','/')+'"','-d "'+path.join(build,'classes').replaceAll('\\','/')+'"',...sources.map(f=>'"'+f.replaceAll('\\','/')+'"')].join('\n'));
console.log(run(path.join(jdk,'bin/javac.exe'),['@'+javacArgs]));
run(path.join(jdk,'bin/jar.exe'),['cf',path.join(build,'classes.jar'),'-C',path.join(build,'classes'),'.']);
console.log(run(java,['-cp',path.join(bt,'lib/d8.jar'),'com.android.tools.r8.D8','--lib',jar,'--min-api','26','--output',path.join(build,'dex'),path.join(build,'classes.jar')]));
run(path.join(jdk,'bin/jar.exe'),['uf',path.join(build,'base.apk'),'-C',path.join(build,'dex'),'classes.dex']);
run(path.join(bt,'zipalign.exe'),['-f','-p','4',path.join(build,'base.apk'),path.join(build,'aligned.apk')]);
const filename=`zhangjian-${version.name}-${version.code}.apk`,output=path.join(releaseDirectory,filename);
run(java,['-jar',path.join(bt,'lib/apksigner.jar'),'sign','--ks',keystore,'--ks-key-alias','zhangjian','--ks-pass','env:APK_SIGNING_PASSWORD','--key-pass','env:APK_SIGNING_PASSWORD','--v4-signing-enabled','false','--out',output,path.join(build,'aligned.apk')]);
const verification=run(java,['-jar',path.join(bt,'lib/apksigner.jar'),'verify','--verbose','--print-certs',output]);fs.writeFileSync(path.join(releaseDirectory,'verification.txt'),verification);
const bytes=fs.readFileSync(output),release={applicationId:'cn.zhangjian.studio',versionName:version.name,versionCode:version.code,apk:filename,size:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex'),signerSha256:signer,notes:version.notes};
fs.writeFileSync(path.join(releaseDirectory,'manifest.json'),JSON.stringify(release,null,2)+'\n');console.log(JSON.stringify({apk:output,size:bytes.length,sha256:release.sha256,signerSha256:signer},null,2));
