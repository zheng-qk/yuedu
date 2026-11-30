import {createHash} from 'node:crypto';
import {castFingerprint} from './characters.mjs';

export function effectiveChapter(chapter){
  const chosen=chapter.mainVersion;
  if(!chosen)return chapter;
  return {...chapter,title:chosen.title,text:chosen.text,bodyTitle:undefined,model:chosen.model,nextOptions:chosen.nextOptions||[]};
}

export function mainlineFingerprint(chapters){
  const versions=chapters.filter(c=>c.mainVersion?.id).map(c=>c.number+':'+c.mainVersion.id);
  return versions.length?createHash('sha256').update(versions.join('|')).digest('hex'):'';
}

export function bookForWriting(book,chapters){
  const fingerprint=mainlineFingerprint(chapters);
  const cast=castFingerprint(book);
  if(!fingerprint&&!book.contextMainline&&!cast)return book;
  return {...book,epoch:book.epoch+(fingerprint?'-m'+fingerprint.slice(0,20):'')+(cast?'-c'+cast:''),
    contextStartChapterIds:(book.contextMainline||'')===fingerprint?book.contextStartChapterIds:[]};
}
