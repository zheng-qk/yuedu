/** Decode only after joining bytes: a network chunk can end halfway through a Chinese character. */
export async function readJsonBody(source,maxBytes=4*1024*1024,tooLarge='请求过大'){
  let text;try{text=new TextDecoder('utf-8',{fatal:true}).decode(await readBody(source,maxBytes,tooLarge));}catch(error){if(error instanceof TypeError)throw Error('请求包含无效的 UTF-8 数据，未写入');throw error;}
  return text?JSON.parse(text):{};
}
export async function readBody(source,maxBytes,tooLarge){
  const chunks=[];let size=0;
  for await(const chunk of source){const bytes=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);size+=bytes.length;if(size>maxBytes)throw Error(tooLarge);chunks.push(bytes);}
  return Buffer.concat(chunks,size);
}
