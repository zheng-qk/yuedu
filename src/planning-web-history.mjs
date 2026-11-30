const RETENTION_MS=730*24*60*60*1000;
export const researchCutoff=()=>new Date(Date.now()-RETENTION_MS).toISOString();

export function trimResearchRow(row,cutoff){
  if(cutoff&&row.value.created>cutoff)return row;
  const field=row.kind==='planning'&&row.value.webResearch?'assistant':
    row.kind==='job'&&row.value.params?.webResearch===true?'partial':null;
  if(!field||!row.value[field])return row;
  return {...row,value:{...row.value,[field]:''}};
}

// A grounded answer belongs to the original private chat, with bounded retention.
export function trimResearchDatabase(db,cutoff){
  const rows=db.prepare(`
    SELECT kind,id,value FROM objects
    WHERE (kind='planning' AND json_type(value,'$.webResearch')='object' AND json_extract(value,'$.assistant')<>'')
       OR (kind='job' AND json_type(value,'$.params.webResearch')='true' AND json_extract(value,'$.partial')<>'')
  `).all();
  if(!rows.length)return;
  const update=db.prepare('UPDATE objects SET value=? WHERE kind=? AND id=? AND value=?');
  for(const {kind,id,value} of rows){
    const row={kind,id,value:JSON.parse(value)},next=trimResearchRow(row,cutoff);
    if(next!==row)update.run(JSON.stringify(next.value),kind,id,value);
  }
}
