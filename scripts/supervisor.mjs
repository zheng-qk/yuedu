import {spawn} from 'node:child_process';
import {openSync,writeFileSync,readFileSync,existsSync,unlinkSync,appendFileSync,renameSync,statSync} from 'node:fs';
import path from 'node:path';
import {ROOT,DATA} from '../src/config.mjs';
const lock=path.join(DATA,'supervisor.pid'),log=path.join(DATA,'service.log');
if(existsSync(lock)){const old=Number(readFileSync(lock,'utf8'));try{process.kill(old,0);process.exit(0);}catch{unlinkSync(lock);}}
writeFileSync(lock,String(process.pid),{flag:'wx'});
let child,stopping=false;
function note(s){if(existsSync(log)&&statSync(log).size>2*1024*1024)renameSync(log,log+'.previous');appendFileSync(log,`${new Date().toISOString()} ${s}\n`);}
function start(){
  if(stopping)return;
  note('Starting novel service');
  child=spawn(process.execPath,[path.join(ROOT,'src/server.mjs')],{cwd:ROOT,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,NOVEL_DATA:DATA}});
  writeFileSync(path.join(DATA,'server.pid'),String(child.pid));
  child.stdout.on('data',b=>note(b.toString().trim()));child.stderr.on('data',b=>note(b.toString().trim()));
  child.on('exit',code=>{note(`Service exited (${code})`);if(!stopping)setTimeout(start,5000);});
}
function stop(){stopping=true;child?.kill();try{unlinkSync(lock);}catch{}setTimeout(()=>process.exit(0),500);}
process.on('SIGINT',stop);process.on('SIGTERM',stop);start();
