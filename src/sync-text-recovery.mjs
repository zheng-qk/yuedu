// The old HTTP reader decoded each Buffer separately. A split multibyte character became 2–4 U+FFFDs.
// Restore only that exact damage pattern, with every other character agreeing with a saved copy.
export function combineTransportText(text,known){
  if(typeof text!=='string'||typeof known!=='string')return null;
  const run=(s,i)=>{let end=i;while(s[end]==='\ufffd')end++;return end-i;};
  const memo=new Map();let budget=4096;
  function match(a,b,depth=0){
    const key=a+':'+b;if(memo.has(key))return memo.get(key);if(--budget<0||depth>256)return null;
    let prefix='';
    while(a<text.length&&b<known.length){
      const left=String.fromCodePoint(text.codePointAt(a)),right=String.fromCodePoint(known.codePointAt(b));
      if(left===right){prefix+=left;a+=left.length;b+=right.length;continue;}
      if(left!=='\ufffd'&&right!=='\ufffd'){memo.set(key,null);return null;}
      const damagedLeft=left==='\ufffd',n=run(damagedLeft?text:known,damagedLeft?a:b),source=damagedLeft?known:text;
      if(n<2||n>32){memo.set(key,null);return null;}
      let end=damagedLeft?b:a,bytes=0,fragment='',found=null;
      // Several adjacent characters can be damaged by successive old syncs. Require an unambiguous
      // alignment of the entire remaining string and 2..UTF8-byte-count replacements per character.
      for(let count=1;count<=Math.floor(n/2)&&end<source.length;count++){
        const cp=source.codePointAt(end);if(cp<128||cp===0xfffd)break;
        const character=String.fromCodePoint(cp);bytes+=Buffer.byteLength(character);fragment+=character;end+=character.length;if(bytes<n)continue;
        const rest=match(damagedLeft?a+n:end,damagedLeft?end:b+n,depth+1);if(rest===null)continue;
        const candidate=prefix+fragment+rest;if(found!==null&&found!==candidate){memo.set(key,null);return null;}found=candidate;
      }
      memo.set(key,found);return found;
    }
    const result=a===text.length&&b===known.length?prefix:null;memo.set(key,result);return result;
  }
  return match(0,0);
}
export function recoverText(text,candidates){
  if(typeof text!=='string'||!text.includes('\ufffd'))return text;
  let restored=text;
  for(const known of new Set(candidates)){
    const compatible=combineTransportText(text,known);if(compatible===null)continue;
    const combined=combineTransportText(restored,compatible);
    if(combined===null)return text; // Ambiguous history: do not guess the lost character.
    restored=combined;
  }
  return restored;
}
const identity=value=>value&&typeof value==='object'?['id','name','bookId','chapterId'].find(k=>typeof value[k]==='string'):null;
function recoverValue(value,candidates){
  if(typeof value==='string')return recoverText(value,candidates.filter(v=>typeof v==='string'));
  if(Array.isArray(value))return value.map((v,i)=>{const field=identity(v);return recoverValue(v,candidates.filter(Array.isArray).map(a=>field?a.find(c=>c?.[field]===v[field]):a[i]));});
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,recoverValue(v,candidates.filter(c=>c&&typeof c==='object').map(c=>c[k]))]));
  return value;
}
export function recoverRows(rows,sources){
  const known=new Map();for(const row of sources){const k=row.kind+':'+row.id;if(!known.has(k))known.set(k,[]);known.get(k).push(row.value);}
  return rows.map(row=>row.kind==='sync-conflict'?row:{...row,value:recoverValue(row.value,known.get(row.kind+':'+row.id)||[])});
}
export function conflictEvidence(rows){
  const out=[];
  for(const row of rows){const c=row.value;if(row.kind!=='sync-conflict'||c.recordKind==='sync-conflict'||!Array.isArray(c.path)||!c.path.every(p=>typeof p==='string'&&!['__proto__','constructor','prototype'].includes(p)))continue;
    for(const original of [c.baseValue,c.desktopValue,c.phoneValue]){
      if(original===undefined||original===null)continue;let value=original;
      for(const part of [...c.path].reverse()){if(part.startsWith('@')){const at=part.indexOf(':'),field=part.slice(1,at),id=part.slice(at+1);value=[{...value,[field]:id}];}else value={[part]:value};}
      if(value&&typeof value==='object'&&!Array.isArray(value))out.push({kind:c.recordKind,id:c.recordId,value:{...value,id:c.recordId}});
    }
  }return out;
}
