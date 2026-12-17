// Claim discovery is local and bounded. Only exact (NFT, asset, ledger)
// selections reach the unsigned planner. Never queue another transaction.
import {expect,need,integer,HASH,ORDER,reviewedPosition} from './reader.js';
import {confirmedReview} from './prepare.js';

function demand(s,p){
  need(p.review?.claim && p.owner===s.owner && s.lifecycle.paused===false &&
    s.lifecycle.claims_available_by_lifecycle===true,'claims disabled');
}

export async function selection(p,s,read,signal,start={index:0,skip:0}){
  demand(s,p);
  const items=[],unknown=[],cards=[];
  let {index,skip}=start, extra=0;
  need(integer(index) && index<s.ids.length && integer(skip) && skip<67,'claim cursor');
  // Start at the current page and wrap once. Read at most one further
  // eight-NFT group per user request, always at the portfolio hash.
  while(index<s.ids.length){
    signal.throwIfAborted();
    const id=s.ids[(index+s.offset)%s.ids.length];
    let card=s.cards.find(c=>c.id===id);
    if(!card){
      if(extra===8)break;
      extra++;
      const path='/v1/nfts/'+id+'/at/'+s.block+'/'+s.hash;
      card=reviewedPosition(p,s,id,await read(path,signal));
    }
    cards.push(card);
    const lines=[];
    if(card.activated){
      for(const kind of ['lp','royalties']){
        if(kind==='royalties' && !card.royaltiesOpen)continue;
        // The API can reorder rows between requests. A previously unknown
        // read can also recover as zero. Keep the cursor on the same ledger
        // and currency regardless of sort order or the number of funded rows.
        const sorted=[...card.balances[kind]].sort((a,b)=>a.asset<b.asset?-1:a.asset>b.asset?1:0);
        for(const row of sorted){
          const descriptor=p.assets.find(a=>a.address===row.asset);
          const claim={token_id:id,asset:row.asset,royalty:kind==='royalties'};
          lines.push({claim,descriptor,value:row.amount,ordinal:card.ordinal});
        }
      }
    }
    need(skip<=lines.length,'changed selection');
    for(;skip<lines.length;skip++){
      const line=lines[skip];
      if(line.value===0n)continue;
      if(items.length===32)break;
      (line.value===null?unknown:items).push(line);
    }
    if(skip===lines.length){index++;skip=0;}
    if(items.length===32)break;
  }
  signal.throwIfAborted();
  const next=index<s.ids.length?{index,skip}:null;
  return {cards,items,unknown,next,body:{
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
    canonical_schema:12,mint_integration_version:3,protocol_policy_version:2,mint_artwork_profile:3,
    accounting_version:7,custody_version:5,royalty_reporting_schema:5,artwork_order_hash:ORDER,
    protocol_finalized:false,eip1898_require_canonical:true},'planner identity');
  const now=clock(), until=Math.min(plan.expires_at,s.timestamp+p.maxAgeSeconds);
  need(integer(b) && typeof h==='string' && HASH.test(h) && BigInt(h)>0n && integer(t) &&
    ((b===s.block && h===s.hash && t===s.timestamp)||(b>s.block && h!==s.hash && t>=s.timestamp)) &&
    integer(a.observed_head) && a.observed_head-b+1>=p.confirmations &&
    integer(now) && integer(plan.prepared_at) && integer(plan.expires_at) && t<=plan.prepared_at &&
    plan.prepared_at<=now && now<until && plan.expires_at<=Math.min(t+p.maxAgeSeconds,plan.prepared_at+60),
    'plan clock or anchor');
  need(items.length>0 && items.length<=32 && Array.isArray(plan.entries) &&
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
  expect(audit,{maximum_selection:32,maximum_trials:10,final_batch_revalidated:accepted.length>0,
    batch_optimality_guaranteed:false},'plan bounds');
  need(integer(audit.trial_count) && audit.trial_count<=10 && Array.isArray(audit.attempts) &&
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
