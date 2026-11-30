import {DatabaseSync, backup} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {trimResearchDatabase} from './planning-web-history.mjs';
export const id = () => randomUUID();
export const now = () => new Date().toISOString();
export class Store {
  constructor(filename) {
    this.db = new DatabaseSync(filename);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS objects (kind TEXT NOT NULL, id TEXT NOT NULL, value TEXT NOT NULL, updated TEXT NOT NULL, PRIMARY KEY(kind,id));');
  }
  get(kind, key) { const r=this.db.prepare('SELECT value FROM objects WHERE kind=? AND id=?').get(kind,key); return r ? JSON.parse(r.value) : null; }
  all(kind) {return this.db.prepare('SELECT value FROM objects WHERE kind=? ORDER BY updated,id').all(kind).map(r=>JSON.parse(r.value));}
  ledgerPage(page=0) {if(!Number.isSafeInteger(page)||page<0||page>1000000)throw Error('请求记录页码无效');const total=this.db.prepare("SELECT COUNT(*) AS total FROM objects WHERE kind='ledger'").get().total;page=Math.min(page,Math.max(0,Math.ceil(total/30)-1));return {page,total,items:this.db.prepare("SELECT value FROM objects WHERE kind='ledger' ORDER BY updated DESC,id DESC LIMIT 30 OFFSET ?").all(page*30).map(r=>JSON.parse(r.value))};}
  put(kind, value) {this.db.prepare('INSERT INTO objects VALUES (?,?,?,?) ON CONFLICT(kind,id) DO UPDATE SET value=excluded.value,updated=excluded.updated').run(kind,value.id,JSON.stringify(value),now()); return value;}
  tx(fn) {this.db.exec('BEGIN IMMEDIATE');try {const v=fn();this.db.exec('COMMIT');return v;}catch(e){this.db.exec('ROLLBACK');throw e;}}
  close() {this.db.close();}
  async backup(dir) {
    const filename=path.join(dir,`novel-${now().replaceAll(':','-')}.sqlite`);
    await backup(this.db,filename);
    const copy=new DatabaseSync(filename);
    try{
      copy.exec('PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON;');
      trimResearchDatabase(copy);
    }finally{copy.close();}
    return filename;
  }
}
export function initialize(store) {
  const settings=store.get('settings','app');
  if(!settings) store.put('settings',{id:'app', mainProvider:'codex',defaultWriter:'cpa',imageCount:2, autoIllustrate:true});
  else if(!settings.defaultWriter)store.put('settings',{...settings,defaultWriter:'cpa'});
  if(!store.get('memory','current')) store.put('memory',{id:'current',version:0,updated:null,cards:[{name:'丫丫',traits:'',notes:''},{name:'邦邦',traits:'',notes:''}],canon:{},summaries:[],conflicts:[],sources:[]});
}
