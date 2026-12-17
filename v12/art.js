import {freshKeccak} from '../deployment-source9.js';
import {catalog} from './catalog.js';
import {ORDER, need, address} from './reader.js';
import {bytes} from './transport.js';

const word = n=>BigInt(n).toString(16).padStart(64,'0');
export function inventory({chain,vault}) {
  need([31337,4663].includes(chain) && address(vault) && catalog.order===ORDER &&
    catalog.bases.length===1000,'artwork identity');
  const table={};
  const prefix='0x'+word(chain)+word(vault);
  catalog.bases.forEach((base,i)=>{
    const parts=base.split('-');
    const label=parts.pop();
    const rarity=label[0].toUpperCase()+label.slice(1);
    const pattern=catalog.patterns.indexOf(parts.pop());
    const palette=catalog.palettes.indexOf(parts.join('-'));
    need(['Commun','Rare','Legendary'].includes(rarity) && pattern>=0 && palette>=0,'traits');
    const id=BigInt(freshKeccak(prefix+word(i+1))).toString();
    need(!Object.hasOwn(table,id),'collection order');
    table[id]={ordinal:i+1,traits:{palette,pattern,rarity}};
  });
  return table;
}
export const ARTWORK_CID='bafybeih6opdesrpb6hvle5ccui6ojfyaxgwawgfwi6mft4t2hopji6cxwy';
export function imageName(card) {
  need(Number.isSafeInteger(card.ordinal) && card.ordinal>=1 && card.ordinal<=1000 &&
    ['dormant','activated','enhanced','singularity','lp_exited'].includes(card.stage),'artwork state');
  const stage=card.stage==='lp_exited'?'activated':card.stage;
  const name=catalog.bases[card.ordinal-1]+'-'+stage+'.svg';
  need(Object.hasOwn(catalog.images,name) && /^[a-z-]+\.svg$/.test(name),'artwork path');
  return name;
}
async function verified(url,name,signal){
  const data=await bytes(url,signal,1048576);
  const hash=await crypto.subtle.digest('SHA-256',data);
  signal.throwIfAborted();
  need(Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('')===
    catalog.images[name],'image digest');
  return new Blob([data],{type:'image/svg+xml'});
}

// Keep both routes on the reviewed origin. An optional backup can only serve
// this exact root and filename, with the same digest and overall time bound.
export async function picture(card,signal,cid){
  const name=imageName(card);
  const primary=new URL('../assets/nfts/'+name,import.meta.url);
  need(cid==null || cid===ARTWORK_CID,'unreviewed artwork root');
  const until=performance.now()+30000;
  async function load(url,ms){
    signal.throwIfAborted();
    const remaining=Math.min(ms,until-performance.now());
    need(remaining>0,'artwork timeout');
    const child=new AbortController(),cancel=()=>child.abort();
    signal.addEventListener('abort',cancel,{once:true});
    const timer=setTimeout(cancel,remaining);
    try{
      const data=await verified(url,name,child.signal);
      need(performance.now()<until,'artwork timeout');
      return data;
    }finally{
      clearTimeout(timer);
      signal.removeEventListener('abort',cancel);
    }
  }
  try{
    return {blob:await load(primary,cid?15000:30000),backup:false};
  }catch(error){
    if(!cid || signal.aborted)throw error;
    return {blob:await load('/ipfs/'+ARTWORK_CID+'/'+name,30000),backup:true};
  }
}
