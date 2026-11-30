export function readerChapters(chapters, writingJob){
  if(!writingJob||chapters.some(chapter=>chapter.jobId===writingJob.id))return chapters;
  return [...chapters,{id:'',number:chapters.length+1,title:'正在续写',live:true}];
}

export function readerPosition(chapters,selectedId){
  const found=chapters.findIndex(c=>c.id===selectedId),index=found>=0?found:chapters.length-1;
  return {index,current:chapters[index]||null,previous:chapters[index-1]||null,next:chapters[index+1]||null};
}

export function chapterBody(chapter){
  const lines=String(chapter.text||'').split('\n'),first=lines.findIndex(line=>line.trim()),heading=first<0?'':lines[first].replace(/^#+\s*/,'').trim();
  const title=chapter.bodyTitle??chapter.title;
  // A generated display title must not turn an ordinary opening sentence into a removable heading.
  const removable=chapter.bodyTitle==null||/^\s*#/.test(lines[first]||'')||/^第[\d一二三四五六七八九十百千万零〇两]+[章节回]/.test(heading)||(heading.length<=40&&!/[。！？；…]/.test(heading));
  return heading===String(title||'').trim()&&removable?lines.slice(first+1).join('\n').trimStart():chapter.text;
}

// Keep the existing text node (and the reader's selection) as new chunks arrive.
export function appendStreamText(element,text){
  if(element.textContent===text)return;
  const node=element.firstChild;
  if(element.childNodes.length===1&&node.nodeType===3&&text.startsWith(node.data))node.appendData(text.slice(node.length));
  else element.textContent=text;
}

// Status changes can replace the page or remove a draft heading. Anchor to the
// visible words, not the end of the growing document, when that happens.
export function captureReadingPosition(){
  const position={x:scrollX,y:scrollY},element=document.querySelector('.chapter .prose, #live-text');
  if(!element)return position;
  const box=element.getBoundingClientRect();
  Object.assign(position,{text:element.textContent,elementTop:box.top,width:box.width});
  const y=Math.max(8,(document.querySelector('.topbar')?.getBoundingClientRect().bottom||0)+12,box.top+1);
  if(y>=Math.min(box.bottom,innerHeight-100))return position;
  const x=Math.max(1,Math.min(innerWidth-1,box.left+box.width/2));
  const caret=document.caretRangeFromPoint?.(x,y),node=caret?.startContainer;
  if(node!==element.firstChild||node?.nodeType!==3||caret.startOffset>=node.length)return position;
  const offset=caret.startOffset,range=document.createRange();range.setStart(node,offset);range.setEnd(node,offset+1);
  return {...position,offset,words:node.data.slice(offset,offset+64),top:range.getBoundingClientRect().top};
}

export function restoreReadingPosition(position){
  window.scrollTo({left:position.x,top:position.y,behavior:'instant'});
  const element=document.querySelector('.chapter .prose, #live-text');
  if(!element)return;
  const box=element.getBoundingClientRect();
  if(element.textContent===position.text&&Math.abs(box.width-position.width)<.5){
    window.scrollTo({left:position.x,top:scrollY+box.top-position.elementTop,behavior:'instant'});return;
  }
  if(!position.words)return;
  const node=element.firstChild;
  if(node?.nodeType!==3)return;
  const offset=node.data.startsWith(position.words,position.offset)?position.offset:node.data.indexOf(position.words,Math.max(0,position.offset-256));
  if(offset<0)return;
  const range=document.createRange();range.setStart(node,offset);range.setEnd(node,offset+1);
  const delta=range.getBoundingClientRect().top-position.top;
  if(Math.abs(delta)>.5)window.scrollTo({left:position.x,top:scrollY+delta,behavior:'instant'});
}
