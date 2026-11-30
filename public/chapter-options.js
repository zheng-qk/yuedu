export const NEXT_OPTIONS_INSTRUCTION='本轮输出格式更新：先输出本章标题与完整小说正文；正文结束后另起一行输出 <next_chapter_options>，接着输出 JSON {"options":[{"title":"方向一的短标题","text":"下一章的情节设计"},{"title":"方向二的短标题","text":"另一种下一章情节设计"}]}，最后另起一行输出 </next_chapter_options>。必须给出两个不同、符合人物与前文的可选方向，每项约 80–150 字，写清起因、推进和落点；不要只问问题。标签外不要附加说明。候选方向不是已发生事件，也不是已确认设定；后续只依用户的选择与要求继续，未选方向不能自动写入剧情。';
const OPEN='<next_chapter_options>',CLOSE='</next_chapter_options>';
export function nextOptions(value){
  if(!Array.isArray(value)||value.length!==2)return [];
  const options=value.map(v=>({title:typeof v?.title==='string'?v.title.trim():'',text:typeof v?.text==='string'?v.text.trim():''}));
  return options.every(v=>v.title&&v.title.length<=100&&v.text&&v.text.length<=3000)?options:[];
}
function markerIndex(text){const at=text.lastIndexOf(OPEN);return at>=0&&(at===0||text[at-1]==='\n')?at:-1;}
export function splitChapterOutput(value){
  const raw=String(value??''),at=markerIndex(raw);if(at<0||!raw.slice(0,at).trim())return {text:raw,nextOptions:[]};
  let options=[];const end=raw.indexOf(CLOSE,at+OPEN.length);
  if(end>=0&&!raw.slice(end+CLOSE.length).trim())try{options=nextOptions(JSON.parse(raw.slice(at+OPEN.length,end).trim()).options);}catch{}
  // The untouched provider reply remains in the replay and request record, even if its footer is malformed.
  return {text:raw.slice(0,at).trimEnd(),nextOptions:options};
}
export function visibleChapterText(value){
  const text=String(value??''),at=markerIndex(text);if(at>=0)return text.slice(0,at);
  const line=text.lastIndexOf('\n')+1,tail=text.slice(line);
  // Keep already displayed whitespace: trimming here would replace the live text node and lose selection.
  return tail&&OPEN.startsWith(tail)?text.slice(0,line):text;
}
export const optionText=option=>option.title+'\n'+option.text;
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function nextOptionsPanel(chapter){
  const options=nextOptions(chapter?.nextOptions);if(!options.length)return '';
  return `<section class="next-options" aria-label="下一章情节建议"><div class="next-options-heading">接下来可以这样写 <span>接第 ${escape(chapter.number)} 章</span></div>${options.map((v,i)=>`<article class="next-option"><div class="next-option-head"><strong>${i+1}. ${escape(v.title)}</strong><button type="button" class="small" data-action="copy-next-option" data-chapter="${escape(chapter.id)}" data-index="${i}">复制</button></div><p>${escape(v.text)}</p></article>`).join('')}</section>`;
}
