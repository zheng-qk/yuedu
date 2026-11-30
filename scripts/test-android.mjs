import fs from 'node:fs';import path from 'node:path';import {execFileSync} from 'node:child_process';import {fileURLToPath} from 'node:url';
import {createReplay,buildTurn,WRITER_SYSTEM} from '../src/requests.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),sdk=path.join(root,'.android-tools'),build=path.join(root,'android/build');
const jdk=path.join(sdk,fs.readdirSync(sdk).find(n=>n.startsWith('jdk-17'))),classpath=[path.join(sdk,'json-test.jar'),path.join(build,'classes'),path.join(sdk,'android-35-ext15/android.jar')].join(path.delimiter);
const memory={id:'current',version:2,cards:[{name:'丫丫',traits:'稳定特质',notes:'固定备注'},{name:'邦邦',traits:'沉稳',notes:''}],canon:{worldlineRules:'世界线设定分开'},summaries:[{bookId:'b1',summary:'本书摘要'},{bookId:'b2',summary:'别的书，不应进入正文上下文'}],sources:[],conflicts:[]};
const book={id:'b1',epoch:'epoch1',title:'雨后',premise:'一次重逢',style:'细腻自然'};
const chapters=[{id:'c1',bookId:'b1',number:1,title:'第一章',text:'已确认的正文'}],planning=[{id:'p1',number:1,user:'保持日常氛围',assistant:'讨论的建议，不是已发生的事实'}];
const turns=[];
function fixture(name,currentBook,m,patch,plan){const replay=createReplay(book,memory,'gemini'),modified={...replay,...patch};turns.push({name,book,currentBook,initialMemory:memory,memory:m,replay,replayPatch:patch,chapters,planning,instruction:'继续故事',plan,turn:buildTurn(modified,currentBook,chapters,m,'继续故事',{mode:plan?'plan':'write',planning})});}
fixture('fresh planning excludes unrelated book summary',book,memory,{},true);
fixture('rename and manual memory patch with original signatures',{...book,title:'新书名'},{...memory,version:3},{messages:[{role:'user',parts:[{text:'原请求'}]},{role:'model',parts:[{thoughtSignature:'untouched'},{thought:true,text:'private thoughts'},{text:'回复',thoughtSignature:'same'}]}],seen:['c1'],planningSeen:['p1']},false);
fixture('fork and checkpoint uses inherited prefix only',{...book,fork:{title:'原故事',chapterNumber:1,direction:'新的故事方向'}},memory,{},false);
const fixtures=path.join(build,'contracts.json');fs.writeFileSync(fixtures,JSON.stringify({writer:WRITER_SYSTEM,memory,turns}));
const run=(name,args)=>execFileSync(path.join(jdk,'bin',name+'.exe'),args,{cwd:root,windowsHide:true,encoding:'utf8',stdio:'pipe'});
console.log(run('javac',['-encoding','UTF-8','-cp',classpath,'-d',path.join(build,'classes'),path.join(root,'android/test/ContractTest.java')]));
console.log(run('java',['-cp',classpath,'cn.zhangjian.studio.ContractTest',fixtures]));
