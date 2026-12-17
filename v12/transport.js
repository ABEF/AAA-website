import {need} from './reader.js';

// Response bounds apply to decoded bytes, even with no Content-Length.
export async function bytes(input,signal,max,body) {
  const url=new URL(input,location.origin);
  need(url.origin===location.origin && !url.search && !url.hash,'request origin');
  const controller=new AbortController();
  const cancel=()=>controller.abort();
  signal.throwIfAborted();
  signal.addEventListener('abort',cancel,{once:true});
  const timer=setTimeout(cancel,30000);
  try {
    const res=await fetch(url,{signal:controller.signal,cache:'no-store',credentials:'omit',
      redirect:'error',mode:'same-origin',referrerPolicy:'no-referrer',
      ...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
    need(res.status===200 && res.body && Number(res.headers.get('content-length'))<=max,'service response');
    const type=res.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    const svg=url.pathname.endsWith('.svg') && !url.pathname.startsWith('/v1/');
    need(type===(svg?'image/svg+xml':'application/json'),'content type');
    const reader=res.body.getReader(), chunks=[];
    let size=0;
    for(;;) {
      const {value,done}=await reader.read();
      if(done) break;
      size+=value.length;
      need(size<=max,'response too large');
      chunks.push(value);
    }
    const result=new Uint8Array(size);
    let at=0;
    for(const chunk of chunks){result.set(chunk,at); at+=chunk.length;}
    return result;
  } finally {
    cancel();
    clearTimeout(timer);
    signal.removeEventListener('abort',cancel);
  }
}

// JSON.parse checks grammar. Check decoded property names before accepting its
// last-key-wins result, including escaped duplicates and nested objects.
export function decode(text) {
  const value=JSON.parse(text), stack=[];
  const tokens=/"(?:[^"\\]|\\.)*"|[{}[\]:]/g;
  let prev;
  for(const [part] of text.matchAll(tokens)){
    if(part==='{'||part==='['){
      need(stack.length<48,'response nesting');
      stack.push(part==='{'?new Set():null);
    } else if(part==='}'||part===']') stack.pop();
    else if(part===':'){
      const names=stack.at(-1), key=JSON.parse(prev);
      need(!names.has(key) && key!=='__proto__','duplicate or unsafe key');
      names.add(key);
    }
    prev=part;
  }
  return value;
}
export async function request(path,signal,body) {
  need(path.startsWith('/v1/') &&
    (!body||['/v1/transactions/prepare','/v1/activation/prepare','/v1/claims/plan'].includes(path)),'API path');
  const data=await bytes(path,signal,1048576,body);
  return decode(new TextDecoder('utf-8',{fatal:true}).decode(data));
}
