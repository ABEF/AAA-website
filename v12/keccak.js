// Public ABI identities. Extracted from the reviewed website helper.
const fail=message=>{throw Error(message);};
const MASK=(1n<<64n)-1n;
const RC=[0x1n,0x8082n,0x800000000000808an,0x8000000080008000n,0x808bn,0x80000001n,0x8000000080008081n,0x8000000000008009n,0x8an,0x88n,0x80008009n,0x8000000an,0x8000808bn,0x800000000000008bn,0x8000000000008089n,0x8000000000008003n,0x8000000000008002n,0x8000000000000080n,0x800an,0x800000008000000an,0x8000000080008081n,0x8000000000008080n,0x80000001n,0x8000000080008008n];
const ROT=[0,1,62,28,27,36,44,6,55,20,3,10,43,25,39,41,45,15,21,8,18,2,61,56,14];
const rotate=(n,s)=>s?((n<<BigInt(s))|(n>>BigInt(64-s)))&MASK:n;
function permute(a){
  for(const rc of RC){
    const c=Array.from({length:5},(_,x)=>a[x]^a[x+5]^a[x+10]^a[x+15]^a[x+20]);
    const d=c.map((_,x)=>c[(x+4)%5]^rotate(c[(x+1)%5],1));
    for(let i=0;i<25;i++)a[i]^=d[i%5];
    const b=Array(25).fill(0n);
    for(let y=0;y<5;y++)for(let x=0;x<5;x++)b[y+5*((2*x+3*y)%5)]=rotate(a[x+5*y],ROT[x+5*y]);
    for(let y=0;y<5;y++)for(let x=0;x<5;x++)a[x+5*y]=b[x+5*y]^((~b[(x+1)%5+5*y])&b[(x+2)%5+5*y]);
    a[0]^=rc;
  }
}
export function freshKeccak(hex){
  if(typeof hex!=='string'||!/^0x(?:[0-9a-fA-F]{2})*$/.test(hex))fail('Invalid public Keccak input');
  const input=Uint8Array.from(hex.slice(2).match(/../g)||[],v=>parseInt(v,16));
  const padded=new Uint8Array(Math.ceil((input.length+1)/136)*136);padded.set(input);padded[input.length]=1;padded[padded.length-1]|=128;
  const state=Array(25).fill(0n);
  for(let start=0;start<padded.length;start+=136){for(let i=0;i<136;i++)state[Math.floor(i/8)]^=BigInt(padded[start+i])<<BigInt(i%8*8);permute(state);}
  return '0x'+Array.from({length:32},(_,i)=>Number((state[Math.floor(i/8)]>>BigInt(i%8*8))&255n).toString(16).padStart(2,'0')).join('');
}
