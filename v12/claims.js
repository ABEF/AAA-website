// Claim discovery is local and bounded. Only exact (NFT, asset, ledger)
// selections reach the unsigned planner. Never queue another transaction.
import {WIRE,LIMITS,expect,need,integer,ZERO,HASH,ORDER,reviewedPosition} from './reader.js';
import {confirmedReview} from './prepare.js';

function demand(s,p){
  need(p.review?.claim && p.owner===s.owner && s.lifecycle.paused===false &&
    s.lifecycle.claims_available_by_lifecycle===true,'claims disabled');
}

const DOLLAR=10n**18n;
const unit=a=>10n**BigInt(a.decimals);

// A quote is only presentation data from the same confirmed snapshot.
// Neither a missing USD price nor this preference changes a claim right.
export function estimate(s,accepted,fee){
  const prices=s.quotes, eth=prices?.get(ZERO);
  const totals=new Map();
  for(const x of accepted)totals.set(x.descriptor,(totals.get(x.descriptor)??0n)+x.value);
  const gas=eth?(fee*eth+DOLLAR-1n)/DOLLAR:null;
  let gross=0n;
  for(const [a,amount] of totals){
    const price=prices?.get(a.address);
    if(!price)return {totals,gross:null,gas,net:null};
    gross+=amount*price/unit(a);
  }
  return {totals,gross,gas,net:gas===null?null:gross-gas};
}

export async function selection(p,s,read,signal,previous,options={}){
  demand(s,p);
  signal.throwIfAborted();
  const small=options.small===true, unpriced=options.unpriced===true;
  // Only an in-memory continuation for this wallet, view and selection.
  // Never send a cursor, price or client-supplied payout amount to the server.
  const scan=previous??{snapshot:s,small,unpriced,index:0,buckets:new Map(),ready:[],head:0};
  need(scan.snapshot===s && scan.small===small && scan.unpriced===unpriced &&
    integer(scan.index) && scan.index<=s.ids.length && s.ids.length<=1000,'claim cursor');
  const descriptors=new Map(p.assets.map(a=>[a.address,a]));
  const unknown=[],visited=[];
  let extra=0;
  while(scan.index<s.ids.length && scan.ready.length-scan.head<LIMITS.claims){
    signal.throwIfAborted();
    const id=s.ids[(scan.index+s.offset)%s.ids.length];
    let card=s.cards.find(c=>c.id===id);
    if(!card){
      if(extra===8)break;
      extra++;
      card=reviewedPosition(p,s,id,await read('/v1/nfts/'+id+'/at/'+s.block+'/'+s.hash,signal));
    }
    visited.push(id);
    scan.index++;
    if(!card.activated)continue;
    for(const kind of ['lp','royalties']){
      if(kind==='royalties' && !card.royaltiesOpen)continue;
      const rows=[...card.balances[kind]].sort((a,b)=>a.asset<b.asset?-1:a.asset>b.asset?1:0);
      for(const row of rows){
        if(row.amount===0n)continue;
        const descriptor=descriptors.get(row.asset);
        need(descriptor,'claim descriptor');
        const claim={token_id:id,asset:row.asset,royalty:kind==='royalties'};
        const entry={claim,descriptor,value:row.amount,ordinal:card.ordinal,card};
        let bucket=scan.buckets.get(row.asset);
        if(!bucket){
          bucket={descriptor,price:s.quotes?.get(row.asset)??null,total:0n,held:[],missing:0};
          scan.buckets.set(row.asset,bucket);
        }
        if(row.amount===null){
          bucket.missing++;
          unknown.push(entry);
          continue;
        }
        bucket.total+=row.amount;
        // Test the exact product before any formatting or per-NFT rounding.
        const eligible=bucket.price===null?unpriced:
          small || bucket.total*bucket.price>=DOLLAR*unit(descriptor);
        if(!eligible){bucket.held.push(entry);continue;}
        // The known subtotal is a lower bound. Once it crosses $1 even a
        // partial scan suffices to release every earlier entry in this asset.
        for(const held of bucket.held)scan.ready.push(held);
        bucket.held.length=0;
        scan.ready.push(entry);
      }
    }
  }
  signal.throwIfAborted();
  const items=scan.ready.slice(scan.head,scan.head+LIMITS.claims);
  // Release references to previously displayed cards as the user advances.
  scan.ready.fill(null,scan.head,scan.head+items.length);
  scan.head+=items.length;
  const cards=[...new Map(items.map(x=>[x.card.id,x.card])).values()];
  const partial=scan.index<s.ids.length;
  const retained=[];
  for(const {descriptor,price,total,held,missing} of scan.buckets.values()){
    if(!held.length&&!missing)continue;
    const reason=price===null?'unpriced':partial||missing?'incomplete':'small';
    retained.push({descriptor,value:held.length?total:0n,missing,reason});
  }
  const next=partial||scan.head<scan.ready.length?scan:null;
  return {cards,visited,items,unknown,next,retained,scanned:scan.index,body:{
    action:'claim',wallet:s.owner,claims:items.map(x=>x.claim)}};
}

const reasons={
  in_next_batch:['fresh_exact_batch_simulation_succeeded'],
  unavailable:['currency_verification_unavailable','claim_view_execution_refused_unclassified',
    'execution_refused_unclassified'],
  blocked:['reviewed_execution_budget_exceeded'],
  unassessed:['replan_after_confirmation','planning_attempt_limit']
};

export async function checkPlan(p,s,group,plan,read,signal,clock=()=>Math.floor(Date.now()/1000)){
  signal.throwIfAborted();
  demand(s,p);
  const {items,cards}=group, draft=plan.next_batch;
  expect(plan,{schema:2,kind:'unsigned_claim_plan',wallet:p.owner,chain_id:p.chain,
    lifecycle:s.lifecycle,replan_after_confirmation:true,automatic_submission:false,production_approved:false},'claim plan');
  const a=plan.provenance, {block_number:b,block_hash:h,block_timestamp:t}=a;
  expect(a,{configuration_sha256:p.configuration,transaction_configuration_sha256:p.review.claim.identity,
    ...WIRE,
    accounting_version:7,custody_version:5,royalty_reporting_schema:5,artwork_order_hash:ORDER,
    protocol_finalized:false,eip1898_require_canonical:true},'planner identity');
  const now=clock(), until=Math.min(plan.expires_at,s.timestamp+p.maxAgeSeconds);
  need(integer(b) && typeof h==='string' && HASH.test(h) && BigInt(h)>0n && integer(t) &&
    ((b===s.block && h===s.hash && t===s.timestamp)||(b>s.block && h!==s.hash && t>=s.timestamp)) &&
    integer(a.observed_head) && a.observed_head-b+1>=p.confirmations &&
    integer(now) && integer(plan.prepared_at) && integer(plan.expires_at) && t<=plan.prepared_at &&
    plan.prepared_at<=now && now<until && plan.expires_at<=Math.min(t+p.maxAgeSeconds,plan.prepared_at+LIMITS.draft),
    'plan clock or anchor');
  need(items.length>0 && items.length<=LIMITS.claims && Array.isArray(plan.entries) &&
    plan.entries.length===items.length,'plan size');
  const accepted=[],indices=[],remaining=[],deferred=[];
  for(const [i,row] of plan.entries.entries()){
    const item=items[i], {claim,descriptor,value}=item;
    expect(row,{selection_index:i,...claim,symbol:descriptor.symbol,decimals:descriptor.decimals},'planner entry');
    need(typeof row.status==='string' && Object.hasOwn(reasons,row.status) && reasons[row.status].includes(row.reason),'entry state');
    const unreadable=['currency_verification_unavailable','claim_view_execution_refused_unclassified'].includes(row.reason);
    need(row.view_raw===(unreadable?null:String(value)),'amount changed');
    if(row.status==='in_next_batch'){
      accepted.push(item);
      indices.push(i);
    }else{
      remaining.push({...claim,selection_index:i,status:row.status,reason:row.reason});
      deferred.push({...item,status:row.status});
    }
  }
  expect(plan,{remaining_claims:remaining},'claim remainder');
  const audit=plan.planning;
  expect(audit,{maximum_selection:LIMITS.claims,maximum_trials:LIMITS.trials,final_batch_revalidated:accepted.length>0,
    batch_optimality_guaranteed:false},'plan bounds');
  need(integer(audit.trial_count) && audit.trial_count<=LIMITS.trials && Array.isArray(audit.attempts) &&
    audit.trial_count===audit.attempts.length,'planner attempts');
  if(!accepted.length){
    need(draft===null,'unexpected call');
    return {accepted,deferred,until,block:b};
  }
  expect(audit.attempts.at(-1),{outcome:'simulated',selection_indices:indices},'simulated selection');
  expect(draft.provenance,{block_number:b,block_hash:h,block_timestamp:t,observed_head:a.observed_head},
    'draft anchor');
  need(draft.expires_at===plan.expires_at && draft.prepared_at<=plan.prepared_at &&
    draft.network_gas.effective_gas_limit===audit.simulation_gas_cap,'draft terms');
  const claims=accepted.map(x=>x.claim);
  const q={body:{action:'claim',wallet:p.owner,claims},entries:accepted};
  const first=cards.find(c=>c.id===claims[0].token_id);
  const checked=await confirmedReview(p,{...s,cards},first,q,draft,read,signal,clock);
  return {...checked,accepted,deferred};
}
