export function chapterTitle(value){
  if(typeof value!=='string')throw Error('主 agent 未返回章标题，尚未开始生图');
  let title=value.trim().replace(/^#{1,6}\s*/, '').replace(/^第\s*[\d一二三四五六七八九十百千万零〇两]+\s*[章节回]\s*[：:、.\-—]*\s*/, '').trim();
  if(!title||title.length>60||/[\x00-\x1f\x7f<>]/.test(title))throw Error('主 agent 返回的章标题无效，尚未开始生图');
  return title;
}

export function titledChapter(chapter,title,jobId,time){
  if(chapter.titleSource==='agent')return chapter;
  return {...chapter,bodyTitle:chapter.bodyTitle??chapter.title,title:chapterTitle(title),titleSource:'agent',titleJobId:jobId,titleGeneratedAt:time};
}
