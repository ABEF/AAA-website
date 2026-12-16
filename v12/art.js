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
export function imageName(card) {
  const stage=card.stage==='lp_exited'?'activated':card.stage;
  const name=catalog.bases[card.ordinal-1]+'-'+stage+'.svg';
  need(Object.hasOwn(catalog.images,name) && /^[a-z-]+\.svg$/.test(name),'artwork path');
  return name;
}
export async function picture(card,signal) {
  const name=imageName(card);
  const data=await bytes(new URL('../assets/nfts/'+name,import.meta.url),signal,1048576);
  const hash=await crypto.subtle.digest('SHA-256',data);
  need(Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('')===
    catalog.images[name],'image digest');
  return new Blob([data],{type:'image/svg+xml'});
}
