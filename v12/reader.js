// Read-only consumer for the V12 original-deployment summary profile.
// The integration supplies reviewed pins and a bounded strict-JSON GET transport.
// Never reuse a snapshot across wallet or network changes. No signing method.
// Wire identities are independent of the product release name.
export const WIRE=Object.freeze({"canonical_schema":12,"mint_integration_version":3,"protocol_policy_version":2,"mint_artwork_profile":3});
export const LIMITS=Object.freeze({"claims":32,"trials":10,"age":120,"draft":60,"claimGas":12000000,"entryGas":32000000,"padding":20});
const ZERO = '0x' + '0'.repeat(40);
const ADDRESS = /^0x[0-9a-f]{40}$/;
const HASH = /^0x[0-9a-f]{64}$/;
const SHA = /^[0-9a-f]{64}$/;
const ORDER = '0x971234fbc413a456b1c55820f805b7e4026206930c37c8bc7ef10a89353f3646';
const MAX = (1n << 256n) - 1n;
const integer = n => Number.isSafeInteger(n) && n >= 0;
const address = a => typeof a === 'string' && ADDRESS.test(a);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const same = (a,b) => a === b || Array.isArray(a) && Array.isArray(b) && a.length === b.length &&
  a.every((v,i)=>same(v,b[i])) || object(a) && object(b) && Object.keys(a).length === Object.keys(b).length &&
  Object.keys(a).every(k=>Object.hasOwn(b,k) && same(a[k],b[k]));
function need(ok, what) {
  if (!ok) throw new Error('V12 read refused: ' + what);
}
function expect(row, fields, stage) {
  need(object(row) && Object.keys(fields).every(k=>Object.hasOwn(row,k) && same(row[k],fields[k])),stage);
}
function raw(value) {
  need(typeof value === 'string' && /^(0|[1-9][0-9]{0,77})$/.test(value) && BigInt(value)<=MAX,'raw units');
  return BigInt(value);
}
const optional = value => value === null ? null : raw(value);
async function digest(ids) {
  const sha = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(ids.join(',')));
  return Array.from(new Uint8Array(sha), n=>n.toString(16).padStart(2,'0')).join('');
}
function profile(p) {
  need([31337,4663].includes(p.chain) && address(p.nft) && p.nft!==ZERO && address(p.owner) &&
       p.owner!==ZERO && integer(p.confirmations) && p.confirmations>0 && SHA.test(p.configuration) &&
       integer(p.maxAgeSeconds) && p.maxAgeSeconds>0 && p.maxAgeSeconds<=LIMITS.age,'pins');
  need(Array.isArray(p.assets) && p.assets.length>0 && p.assets.length<=66 && p.assets[0].address===ZERO &&
       p.assets.every((a,i)=>address(a.address) && (!i || a.address>p.assets[i-1].address) &&
           integer(a.decimals) && a.decimals<=18 && typeof a.symbol==='string' && a.symbol.length>0),'assets');
  return p.assets.map(a=>a.address);
}
function descriptor(item,asset) {
  expect(item,{asset:asset.address,symbol:asset.symbol,decimals:asset.decimals},'descriptor');
}
function period(list,selected) {
  need(Array.isArray(list) && list.length===selected.length,'earnings length');
  return list.map((item,i)=>{
    const a=selected[i];
    descriptor(item,a);
    const individual=raw(item.lp_individual_raw), collective=raw(item.lp_collective_raw), royalties=raw(item.royalties_raw);
    const price=optional(item.current_price.usd_per_token_18);
    need(item.current_price.available===(price!==null) && price!==0n,'price status');
    for (const [k,v] of [['lp_individual',individual],['lp_collective',collective],['royalties',royalties]]) {
      const expected = v===0n ? 0n : price===null ? null : v*price/(10n**BigInt(a.decimals));
      need(expected===optional(item.usd_at_current_price_18[k]),'price component');
    }
    return {asset:a.address,lp:individual+collective,individual,collective,royalties,price};
  });
}

function anchored(p,life,b,h,t,row,earnedCard=false){
  expect(row,{chain_id:p.chain,lifecycle:life},'lifecycle');
  expect(row.provenance,{block_number:b,block_hash:h,block_timestamp:t,confirmations:p.confirmations,
    configuration_sha256:p.configuration,...WIRE,artwork_order_hash:ORDER,finality:'confirmation_depth_only',
    ...(earnedCard?{}:{accounting_version:7,protocol_finalized:false,eip1898_require_canonical:true})},'anchor identity');
  need(integer(row.provenance.observed_head) && row.provenance.observed_head-b+1>=p.confirmations,'confirmations');
}

// Use the same ownership, membership, custody, return and balance proof for
// portfolio cards and the selected NFT when an unsigned preview advances.
export function reviewedPosition(p,s,id,item){
  anchored(p,s.lifecycle,s.block,s.hash,s.timestamp,item);
  expect(item.provenance,s.deployment,'NFT deployment block');
  return position(p,s.lifecycle,s.timestamp,id,item,s.mintedCount,p.assets.map(a=>a.address));
}
function position(p,life,t,id,item,mintedCount,addresses){
  const token={owner:p.owner,token_id:id};
  expect(item,{...token,schema:2,traits_ready:true},'NFT identity');
  expect(item.contracts,{nft:p.nft,access:p.access,vault:p.vault},'NFT deployment');
  const info=p.artwork[id], pos=item.position;
  need(info && info.ordinal===item.mint_ordinal && integer(info.ordinal) && info.ordinal>0 &&
       info.ordinal<=mintedCount && same(info.traits,item.traits),'fixed artwork');
  const weight=['Commun','Rare','Legendary'].indexOf(item.traits.rarity)+1;
  need(weight && typeof pos.activated==='boolean' && pos.royalty_weight===(pos.activated?weight:0)
       && typeof pos.principal_redeemable==='boolean','membership');
  const shares=raw(pos.shares_raw), value=optional(pos.current_lp_value.raw);
  expect(pos.current_lp_value,{available:value!==null,unit:'USD',decimals:18},'LP valuation');
  const ret=item.principal_return, phase=life.lp_exit_phase_code;
  need(integer(phase) && phase<=3 && life.lp_exit_started===(phase>0) &&
    life.lp_exit_phase===['operating','closing','allocating','ready'][phase] &&
    pos.evolution_value_available===(value!==null),'phase');
  expect(ret,{available:true,phase_code:phase,phase:life.lp_exit_phase,beneficiary:p.owner},'principal');
  need(typeof ret.paid==='boolean' && typeof ret.allocated==='boolean' &&
    (!ret.allocated||phase>=2) && (phase!==3||ret.allocated) && (!ret.paid||phase===3) &&
    same(ret.assets.map(r=>r.asset).sort(),[...p.lpAssets].sort()),'principal state');
  const principal=ret.assets.map(r=>{
    descriptor(r,p.assets[addresses.indexOf(r.asset)]);
    const amount=optional(r.allocated_raw);
    need((amount!==null)===ret.allocated && (!amount||shares>0n) &&
      optional(r.remaining_raw)===(ret.paid?0n:amount) &&
      optional(r.claimable_raw)===(phase===3?(ret.paid?0n:amount):null),'principal units');
    return {asset:r.asset,amount};
  });
  const positive=principal.some(r=>r.amount>0n);
  const payable=phase===3 && !ret.paid && positive;
  need((!ret.paid||positive) && ret.holder_claim_available_by_lifecycle===payable &&
    ret.automatic_payout_available_by_lifecycle===payable &&
    pos.principal_redeemable===payable,'return eligibility');
  if(!pos.activated) {
    need(pos.status==='dormant' && pos.local_custody===null && shares===0n && value===0n && pos.evolution==='dormant','dormant');
  } else if(pos.evolution==='lp_exited') {
    need(pos.status==='exited' && pos.local_custody.lp_token_id===null &&
      raw(pos.local_custody.share_numerator_raw)===shares && raw(pos.local_custody.share_denominator_raw)>=shares &&
      value===0n && life.lp_exit_started===true && typeof item.principal_return.paid==='boolean','exit');
  } else {
    const c=pos.local_custody, portfolio=c.portfolio;
    if(pos.status==='parked'){
      need(phase<2 && shares>0n && raw(c.share_numerator_raw)===shares && raw(c.share_denominator_raw)>=shares &&
        value===null && pos.evolution==='activated' && c.lp_token_id===null,'parked principal');
    } else {
    need(phase<2 && shares>0n && raw(c.share_numerator_raw)===shares && raw(c.share_denominator_raw)>=shares &&
      pos.status==='active' && ['activated','enhanced','singularity'].includes(pos.evolution) &&
      (value!==null||pos.evolution==='activated'),
      'position');
    const {main_lp_token_id:main,secondary_lp_token_id:second,physical_legs:legs}=portfolio;
    need(raw(main)>0n && c.lp_token_id===main && (!second||second==='0'||raw(second)>0n && second!==main)
      && same(legs.map(x=>x.lp_token_id).sort(),(second && second!=='0'?[main,second]:[main]).sort())
      && legs.every(x=>Number.isSafeInteger(x.tick_lower) && Number.isSafeInteger(x.tick_upper) &&
        x.tick_lower>=-887272 && x.tick_lower<x.tick_upper && x.tick_upper<=887272),'LP legs');
    }
  }
  expect(item.royalty_reporting.opening,{activation_window_seconds:3600},'royalty window');
  const opening=item.royalty_reporting.opening;
  need(integer(opening.mint_end) && opening.claims_open_at===opening.mint_end+3600 &&
    opening.claims_open===(t>=opening.claims_open_at),'royalty deadline');
  const balances={};
  for(const [category,assets] of [['lp',p.lpAssets],['royalties',p.royaltyAssets]]) {
    const rows=item.claimable[category];
    need(same(rows.map(r=>r.asset).sort(),[...assets].sort()),'balance inventory');
    balances[category]=rows.map(r=>{
      descriptor(r,p.assets[addresses.indexOf(r.asset)]);
      const amount=optional(r.raw);
      need(r.available===(amount!==null) && (amount===null||r.asset_verified===true) &&
        (pos.activated||!amount),'claimable balance');
      if(category==='royalties' && amount!==null)
        expect(r,{claim_asset:r.asset,settlement_mode:'original_currency',conversion_required:false},'royalty currency');
      need(category!=='royalties' || opening.claims_open || !amount,'locked royalty');
      return {asset:r.asset,amount};
    });
  }
  const custody=pos.local_custody;
  const legs=pos.status==='active'?custody.portfolio.physical_legs.map(
    ({lp_token_id,tick_lower,tick_upper})=>({lp_token_id,tick_lower,tick_upper})):[];
  return {id,ordinal:info.ordinal,weight,activated:pos.activated,stage:pos.evolution,value,
    balances,status:pos.status,principal,paid:ret.paid,allocated:ret.allocated,
    royaltiesOpen:opening.claims_open,traits:info.traits,shares,main:custody?.lp_token_id??null,pool:custody?.pool_id??null,legs};
}

export {ZERO, ORDER, raw, need, same, expect, integer, address, HASH, SHA};
// The owner must be authorized separately by the UI. Disconnect and account/network
// events must call clear() synchronously. An older view cannot publish after it.
export class V12Reader {
  #request;
  #wall;
  #elapsed;
  #cancel;
  #result;
  #expires;
  constructor(read,wall=Date.now,elapsed=()=>performance.now()) {
    this.#request=read;
    this.#wall=wall;
    this.#elapsed=elapsed;
  }
  clear() {
    this.#result=undefined;
    this.#cancel?.abort();
  }
  get current() {
    if(this.#result && this.#expires()) this.clear();
    return structuredClone(this.#result);
  }
  async load(pins, offset=0) {
    this.clear();
    const p=structuredClone(pins), addresses=profile(p);
    need(p.assets[0].decimals===18 && p.assets[0].symbol==='ETH' &&
      new Set(p.royaltyAssets).size===p.royaltyAssets.length && p.royaltyAssets.length<=65 &&
      new Set(p.lpAssets).size===2,'inventory');
    const quotes=new Map();
    const signal=(this.#cancel=new AbortController()).signal;
    const began=this.#elapsed(), first=this.#wall(), limit=p.maxAgeSeconds*1000;
    let timestamp=null;
    const expired=()=>{
      const wall=this.#wall(), elapsed=this.#elapsed()-began;
      const age=timestamp===null ? wall-first : wall-timestamp;
      return signal.aborted || !Number.isFinite(age) || !Number.isFinite(elapsed) ||
             elapsed<0 || age<0 || age>=limit || elapsed>=limit || wall<first;
    };
    const active=()=>need(!expired(),'expired or replaced view');
    const get=async path=>{
      active();
      const remaining=Math.min(limit-(this.#elapsed()-began),limit-(this.#wall()-(timestamp??first)));
      const controller=this.#cancel;
      const timer=setTimeout(()=>controller.abort(),Math.max(0,remaining));
      let stop;
      try {
        const aborted=new Promise((_,reject)=>{
          stop=()=>reject(new Error('V12 read cancelled'));
          signal.addEventListener('abort',stop,{once:true});
        });
        const result=await Promise.race([this.#request(path,signal),aborted]);
        active();
        return result;
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort',stop);
      }
    };
    const protocol=await get('/v1/protocol');
    const anchor=protocol.provenance,life=protocol.lifecycle;
    const {block_number:b,block_hash:h,block_timestamp:t}=anchor;
    need(integer(b) && b>0 && HASH.test(h) && h!=='0x'+'0'.repeat(64) && integer(t) &&
      Number.isSafeInteger(t*1000),'anchor');
    timestamp=t*1000;
    active();
    const snapshot=(row,earnedCard=false)=>anchored(p,life,b,h,t,row,earnedCard);
    snapshot(protocol);
    const {deployment_block,deployment_block_hash}=anchor;
    need(integer(deployment_block) && deployment_block<=b && typeof deployment_block_hash==='string' &&
      HASH.test(deployment_block_hash) && BigInt(deployment_block_hash)>0n,'deployment block');
    const deployment={deployment_block,deployment_block_hash};
    expect(protocol,{wallet_view_profile:2,fixed_block_nft_view_profile:1,complete_wallet_summary_profile:1},'capabilities');
    expect(protocol.contracts,{nft:p.nft},'collection');
    expect(protocol.minting,{channel:'opensea',direct_transaction_preparation_supported:false,
      available:null,stage_eligibility:'unverified'},'checkout');
    const prefix='/v1/wallets/'+p.owner;
    const total=await get(prefix+'/summary-all/'+b);
    snapshot(total);
    const ids=total.token_ids;
    need(Array.isArray(ids) && ids.length<=1000 && ids.every((id,i)=>raw(id)>0n && (!i||raw(ids[i-1])<raw(id))),'holdings');
    const inventory={schema:1,nft_contract:p.nft,wallet:p.owner,count:ids.length,token_ids:ids,available:true,
                     inventory_sha256:await digest(ids)};
    const assetsDigest=await digest(addresses);
    const history=total.history;
    expect(history,{available:true,through_block:b,block_hash:h},'indexed history');
    need(integer(history.minted_count) && history.minted_count>=ids.length && history.minted_count<=1000 &&
      integer(history.indexer_next_block) && history.indexer_next_block>b && integer(history.from_block) &&
      history.from_block<=b && HASH.test(history.start_block_hash) && HASH.test(history.start_parent_hash),'history bounds');
    expect(total,{...inventory,complete:true,verified_count:ids.length,kind:'fixed_block_complete_wallet_summary'},'summary');
    need(!['asset_offset','offset','next_offset','next_asset_offset','chunk_size','asset_ids','earnings'].some(
      k=>Object.hasOwn(total,k)),'summary unexpectedly paged');
    const lp=optional(total.summary.lp_usd_18), native=optional(total.summary.claimable_eth_wei);
    need(ids.length>0 || (!lp && !native),'empty wallet totals');
    for (const id of ids) {
      const row=p.artwork[id];
      need(row && integer(row.ordinal) && row.ordinal>0 && row.ordinal<=history.minted_count,'unknown token');
    }
    expect(protocol,{schema:2},'wire version');
    need(typeof life.paused==='boolean' && typeof life.claims_available_by_lifecycle==='boolean' &&
      typeof life.new_economic_work_available_by_lifecycle==='boolean' &&
      typeof life.lp_exit_started==='boolean','availability');
    expect(life,{state:'operating',state_code:0,predecessor_controller:null,successor_controller:null,
      origin:{chain_id:p.chain,vault:p.vault},origin_available:true},'original deployment');
    expect(protocol.contracts,{access:p.access,vault:p.vault},'authority');
    need(address(p.access) && address(p.vault) && ![p.access,p.vault].includes(ZERO) && p.access!==p.vault &&
      p.lpAssets.length===2 && p.lpAssets.includes(ZERO) && p.royaltyAssets.includes(ZERO) &&
      same([...new Set([...p.lpAssets,...p.royaltyAssets])].sort(),addresses),'asset classes');
    const historyFields=['available','from_block','start_block_hash','start_parent_hash','through_block','block_hash','minted_count','checkpoint'];
    const identity=Object.fromEntries(historyFields.map(k=>[k,history[k]]));
    need(history.from_block===anchor.deployment_block && history.start_block_hash===anchor.deployment_block_hash &&
      history.checkpoint.sha256===p.checkpoint && SHA.test(p.checkpoint) && integer(history.checkpoint.block_number) &&
      history.checkpoint.block_number<=b && HASH.test(history.checkpoint.block_hash),'checkpoint');
    const stamp={after_timestamp_exclusive:t-86400,through_timestamp_inclusive:t};
    const earnings=(part,selected,card=false)=>{
      snapshot(part,card);
      expect(part,{schema:1,scope:card?'nft':'wallet',window:stamp,available:true,
        lp_allocation_version:1,claims_and_conversions_are_income:false,unprocessed_revenue_included:false},'earnings');
      const epochs=part.provenance.epochs;
      need(Array.isArray(epochs) && epochs.length===1,'predecessor unsupported');
      expect(epochs[0],{controller:p.access,activation_cutoff:null},'epoch');
      expect(epochs[0].history,identity,'epoch history');
      const all=period(part.all_time,selected), day=period(part.last_24h,selected);
      for(const [i,v] of all.entries()){
        need(day[i].individual<=v.individual && day[i].collective<=v.collective && day[i].royalties<=v.royalties && day[i].price===v.price &&
          (!v.lp||p.lpAssets.includes(v.asset)) && (!v.royalties||p.royaltyAssets.includes(v.asset)),'earnings class');
      }
      for(const entry of all){
        need(!quotes.has(entry.asset)||quotes.get(entry.asset)===entry.price,'inconsistent valuation');
        quotes.set(entry.asset,entry.price);
      }
      return {all,day};
    };
    let complete=true;
    const all=[],day=[];
    for(let offset=0;offset<addresses.length;offset+=4) {
      const row=await get(prefix+'/aggregate/'+b+'/'+offset);
      snapshot(row);
      const slice=p.assets.slice(offset,offset+4);
      const expected={...inventory,asset_count:addresses.length,asset_ids:addresses,asset_inventory_sha256:assetsDigest,
        asset_offset:offset,asset_chunk_size:4,selected_asset_ids:slice.map(x=>x.address),
        next_asset_offset:offset+4<addresses.length?offset+4:null};
      expect(row,{...expected,kind:'fixed_block_wallet_earnings_page'},'earnings cursor');
      expect(row.history,identity,'earnings history');
      if(row.earnings===null) {
        expect(row,{complete:false,verified_count:0,earnings_error:'earnings_unavailable'},'unavailable status');
        complete=false;
        continue;
      }
      expect(row,{complete:true,verified_count:ids.length,earnings_error:null},'page status');
      expect(row.earnings,expected,'nested inventory');
      const page=earnings(row.earnings,slice);
      all.push(...page.all);
      day.push(...page.day);
    }
    const cards=[];
    const suffix='/at/'+b+'/'+h;
    need(integer(offset) && offset%8===0 && (offset===0||offset<ids.length),'card page');
    for(const id of ids.slice(offset,offset+8)){
      const path='/v1/nfts/'+id;
      const item=await get(path+suffix);
      snapshot(item);
      const token={owner:p.owner,token_id:id};
      expect(item.provenance,deployment,'NFT deployment block');
      const card=position(p,life,t,id,item,history.minted_count,addresses);
      const previous=item.previously_claimed;
      need(typeof previous.available==='boolean','payout availability');
      let payouts=null;
      if(previous.available){
        const {checkpoint,...origin}=identity;
        expect(previous.provenance,origin,'payout history');
        const seen=new Set();
        payouts=previous.assets.map(r=>{
          need(!seen.has(r.asset) && addresses.includes(r.asset),'payout asset');
          seen.add(r.asset);
          descriptor(r,p.assets[addresses.indexOf(r.asset)]);
          const lp=raw(r.lp_raw),royalties=raw(r.royalties_raw);
          need(lp+royalties===raw(r.total_raw) && (!lp||p.lpAssets.includes(r.asset)) &&
            (!royalties||p.royaltyAssets.includes(r.asset)),'payout total');
          return {asset:r.asset,lp,royalties};
        });
        need(seen.size===addresses.length,'payout inventory');
      }
      const e=await get(path+'/earnings'+suffix);
      expect(e,token,'card ownership');
      const earned=earnings(e,p.assets,true);
      if(!card.activated)need(earned.all.every(r=>!r.lp&&!r.royalties) &&
        (!payouts||payouts.every(r=>!r.lp&&!r.royalties)),'dormant income');
      cards.push({...card,earned,payouts});
    }
    active();
    const snapshotResult={quotes,lifecycle:life,deployment,mintedCount:history.minted_count,offset,owner:p.owner,block:b,hash:h,timestamp:t,ids,lp,native,earned:complete?{all,day}:null,cards};
    this.#expires=expired;
    this.#result=structuredClone(snapshotResult);
    return snapshotResult;
  }
}
