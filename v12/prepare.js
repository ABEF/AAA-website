// Typed, unsigned review only. The site never sends a wallet request or accepts arbitrary calldata.
import {ZERO, ORDER, raw, need, same, expect, integer, address, HASH, SHA, reviewedPosition} from './reader.js';

const word=n=>BigInt(n).toString(16).padStart(64,'0');
const contract=a=>address(a) && a!==ZERO;
const hash=x=>typeof x==='string' && HASH.test(x) && BigInt(x)>0n;
export function amount(text,decimals) {
  need(typeof text==='string' && text.length<=60 && /^(0|[1-9]\d*)(\.\d+)?$/.test(text),'decimal amount');
  const [whole,fraction='']=text.split('.');
  need(integer(decimals) && decimals<=18 && fraction.length<=decimals,'precision');
  const n=BigInt(whole+fraction.padEnd(decimals,'0'));
  need(n>0n && n<2n**128n,'amount bounds');
  return n;
}
export function intent(p,s,c,asset,kind,text) {
  const descriptor=p.assets.find(a=>a.address===asset);
  need(descriptor && s.cards.includes(c) && s.owner===p.owner && s.lifecycle.paused===false,'intent');
  const wallet=s.owner, token_id=c.id;
  if(kind==='lp'||kind==='royalties'){
    const value=c.balances[kind].find(b=>b.asset===asset)?.amount;
    need(c.activated && s.lifecycle.claims_available_by_lifecycle===true && value>0n &&
         (kind==='lp'||c.royaltiesOpen),'payable balance');
    return {path:'/v1/transactions/prepare',body:{action:'claim',wallet,
      claims:[{token_id,asset,royalty:kind==='royalties'}]},value,descriptor};
  }
  need(kind==='contribute' && s.lifecycle.new_economic_work_available_by_lifecycle===true &&
    !s.lifecycle.lp_exit_started && p.lpAssets.includes(asset) &&
    ['dormant','active'].includes(c.status) && hash(p.review.pool),'contribution');
  const value=amount(text,descriptor.decimals);
  return {path:'/v1/activation/prepare',body:{action:c.activated?'increase':'activate',wallet,
    token_id,pool_id:p.review.pool,source_asset:asset,amount_in:String(value),slippage_bps:100},value,descriptor};
}
function price(g,policy,claim) {
  need(hash(policy.review_hash),'fee review');
  expect(g,{policy_schema:2,currency:'native',includes_all_network_components:true,
    wallet_must_refresh:true,full_twenty_percent_headroom:true,configured_gas_limit:claim?'12000000':'32000000',
    fee_policy_review_hash:policy.review_hash},'gas policy');
  const estimate=raw(g.estimated_units),limit=raw(g.suggested_limit),unit=raw(g.price_wei);
  const cap=raw(g.configured_gas_limit),block=raw(g.confirmed_block_gas_limit);
  const effective=raw(g.effective_gas_limit),cost=limit*unit;
  need(effective===(cap<block?cap:block) && block<2n**64n && estimate>=21000n &&
    limit===(estimate*120n+99n)/100n && limit<=effective && unit>0n &&
    unit<=raw(policy.max_gas_price_wei) && cost<=raw(policy.max_network_fee_wei) &&
    cost===raw(g.suggested_limit_cost_wei) && unit*estimate===raw(g.estimated_fee_wei),'network fee');
  return cost;
}

export function review(p,s,q,d,now) {
  const {body:b,value,descriptor:a}=q, r=p.review, claim=b.action==='claim';
  const cfg=claim?r.claim:r.entry;
  need(contract(cfg.target) && SHA.test(cfg.identity) && SHA.test(p.configuration) &&
    b.wallet===s.owner && integer(now) && integer(d.prepared_at) && integer(d.expires_at) &&
    s.timestamp<=d.prepared_at && d.prepared_at<=now && now<d.expires_at &&
    d.expires_at<=Math.min(d.prepared_at+60,s.timestamp+p.maxAgeSeconds),'fresh draft');
  expect(d,{schema:2,action:b.action,wallet_revalidation_required:true},'review');
  const anchor=d.provenance;
  expect(anchor,{block_number:s.block,block_hash:s.hash,block_timestamp:s.timestamp,
    confirmations:p.confirmations,eip1898_require_canonical:true,protocol_finalized:false,
    mint_integration_version:3,protocol_policy_version:2,mint_artwork_profile:3,canonical_schema:12,
    artwork_order_hash:ORDER},'review anchor');
  need(integer(anchor.observed_head) && anchor.observed_head-s.block+1>=p.confirmations,'head');
  const fee=price(d.network_gas,cfg.fees,claim);
  let title,data,to=cfg.target,native=0n,added=null,loss=null,warnings=0;
  if(claim){
    expect(anchor,{configuration_sha256:p.configuration,transaction_configuration_sha256:cfg.identity},'claim config');
    const entries=q.entries??[q];
    expect(d,{kind:'unsigned_transaction_draft',approvals_required:false},'claim');
    expect(d.simulation,{succeeded:true,balance_overrides:false,gas_cap:d.network_gas.effective_gas_limit,
      gas_estimate:d.network_gas.estimated_units},'claim simulation');
    need(Array.isArray(d.claim_operations) && entries.length>0 && entries.length<=32 &&
      entries.length===b.claims.length && d.claim_operations.length===entries.length,'claim count');
    data='0xbbeaec93'+word(32)+word(entries.length);
    for(const [i,item] of b.claims.entries()){
      const {descriptor:asset,value:units}=entries[i];
      need(asset.address===item.asset && units>0n,'claim selection');
      expect(d.claim_operations[i],{...item,symbol:asset.symbol,decimals:asset.decimals,
        view_raw:String(units),simulated_raw:String(units)},'payout');
      data+=word(item.token_id)+word(item.asset)+word(item.royalty?1:0);
    }
    title=entries.length>1?'Reward claims':b.claims[0].royalty?'Royalty claim':'LP reward claim';
  } else {
    expect(anchor,{deployment_configuration_sha256:p.configuration,activation_configuration_sha256:cfg.identity,
      accounting_version:7,routing_version:3,review_policy_version:2,pricing_version:2,
      lp_routing_version:3,execution_price_version:1},'Entry config');
    expect(d,{pool_id:b.pool_id,token_id:b.token_id,state_overrides:false,
      minimum_conversion_output_raw:null,reviewed_maximum_loss_bps:r.lossBps,
      execution_limit_bps:r.lossBps},'bound policy');
    expect(d.source,{asset:a.address,amount_raw:String(value)},'source');
    const policy=d.contribution_policy;
    need(hash(r.fingerprint) && integer(r.lossBps) && r.lossBps<=1000 && b.pool_id===r.pool,'limits');
    expect(policy,{version:'2',fingerprint:r.fingerprint},'contribution policy');
    const increase=b.action==='increase', gross=raw(d.source.value_usd_18), floor=raw(d.minimum_deployed_usd_18);
    const minimum=raw(increase?policy.minimum_growth_usd_18:policy.minimum_activation_usd_18);
    need(minimum>0n && gross>=minimum && floor>=gross-gross*BigInt(r.lossBps)/10000n,'entry floor');
    need(Array.isArray(d.liquidity_context.warnings),'position warnings');
    warnings=d.liquidity_context.warnings.length;
    if(d.kind==='approval_required'){
      need(a.address!==ZERO && d.approval_steps.length===1,'approval path');
      expect(d,{activation_ready:false,contribution:null,minimum_liquidity_raw:null,onchain_deadline:null},'approval only');
      expect(d.approval_steps[0],{asset:a.address,spender:to,amount_raw:String(value),
        reset_first:false,reprepare_after_confirmation:true},'exact approval');
      title='Approval only · refresh after confirmation';
      data='0x095ea7b3'+word(to)+word(value);
      to=a.address;
    } else {
      expect(d,{kind:'activation_transaction',activation_ready:true,approval_steps:[],onchain_deadline:d.expires_at},'Entry');
      const liq=raw(d.minimum_liquidity_raw), c=d.contribution, deployed=raw(c.lp_liquidity_added_raw);
      added=raw(c.marginal_deployed_usd_18);
      need(liq>0n && liq<2n**128n && deployed>=liq &&
        liq===(deployed*(10000n-BigInt(b.slippage_bps))+9999n)/10000n &&
        c.source_usd_18===String(gross) && c.required_deployed_usd_18===String(floor) && added>=floor &&
        raw(c.net_contribution_usd_18)>0n && raw(c.shares_added_raw)>0n && raw(c.lp_token_id)>0n &&
        c.converted_amount_raw===String(value) && raw(c.simulation_gas_used)>0n,'marginal liquidity');
      title=increase?'Grow attached LP':'Activate NFT';
      loss=r.lossBps;
      data='0x6169e438'+word(b.token_id)+b.pool_id.slice(2)+word(a.address)+word(value)+word(liq)+
        word(d.expires_at)+word(increase?1:0)+word(loss)+r.fingerprint.slice(2);
      if(a.address===ZERO)native=value;
    }
  }
  need(same(d.transaction,{from:b.wallet,to,value:'0x'+native.toString(16),data,
    chainId:'0x'+p.chain.toString(16)}),'exact call');
  return {title,to,fee,value,asset:a,added,loss,warnings,until:d.expires_at};
}

// A preparation can land on a newer confirmed block. Keep the portfolio
// anchored, and independently prove the selected NFT at both exact hashes.
// A failed proof never retries preparation or switches to a latest read.
export async function confirmedReview(p,s,c,q,d,read,signal,clock=()=>Math.floor(Date.now()/1000)){
  const {block_number:block,block_hash:h,block_timestamp:t}=d.provenance;
  const start=clock(), expires=s.timestamp+p.maxAgeSeconds;
  const fresh=()=>{
    signal.throwIfAborted();
    const now=clock();
    need(integer(now) && now>=start && start>=s.timestamp && now<expires,'expired portfolio');
    return now;
  };
  need(s.cards.includes(c) && p.owner===s.owner && integer(block) && hash(h) && integer(t) &&
    ((block===s.block && h===s.hash && t===s.timestamp) ||
     (block>s.block && h!==s.hash && t>=s.timestamp)),'changed preview anchor');
  const at={...s,block,hash:h,timestamp:t};
  const result=review(p,at,q,d,fresh());
  const claim=q.body.action==='claim';
  const selected=claim?q.body.claims[0].token_id:q.body.token_id;
  need(selected===c.id,'selected NFT');
  if(claim)expect(d.provenance,s.deployment,'claim deployment');
  // Read each distinct selected NFT once per anchor even if several
  // currencies or both ledgers pay it in this batch.
  const verified=new Map();
  async function recheck(card){
    if(verified.has(card.id))return verified.get(card.id);
    let current=card;
    if(block!==s.block){
      const fetchAt=async view=>{
        need(fresh()<result.until,'expired preview');
        const path='/v1/nfts/'+card.id+'/at/'+view.block+'/'+view.hash;
        const item=await read(path,signal);
        need(fresh()<result.until,'expired preview');
        return reviewedPosition(p,view,card.id,item);
      };
      expect(card,await fetchAt(s),'original NFT changed');
      current=await fetchAt(at);
      const {ordinal,activated,status,shares,main,pool,legs,paid,allocated,principal}=card;
      expect(current,{ordinal,activated,status,shares,main,pool,legs,paid,allocated,principal},'position changed');
    }
    verified.set(card.id,current);
    return current;
  }
  if(claim){
    for(const [i,{token_id,asset,royalty}] of q.body.claims.entries()){
      const card=s.cards.find(x=>x.id===token_id);
      need(card?.activated,'funded NFT');
      const current=await recheck(card);
      const source=royalty?'royalties':'lp';
      const units=q.entries?q.entries[i].value:q.value;
      need((!royalty||current.royaltiesOpen) &&
        current.balances[source].find(x=>x.asset===asset)?.amount===units,'claim balance changed');
    }
  } else {
    const current=await recheck(c);
    need(current.value!==null,'unavailable attached value');
    expect(d.current_attached_value,{available:true,usd_18:String(current.value),
      source:'NFT.currentLPValue',includes_attributed_idle_and_compound:true},'attached value');
    if(current.activated){
      const ctx=d.liquidity_context;
      need(current.pool===q.body.pool_id && ctx.portfolio.pool_id===current.pool &&
        same(ctx.portfolio.physical_legs,current.legs) && ctx.lp_token_id===current.main &&
        ctx.portfolio.main_lp_token_id===current.main &&
        current.legs.some(x=>x.lp_token_id===ctx.lp_token_id && x.tick_lower===ctx.lower_tick &&
          x.tick_upper===ctx.upper_tick),'growth position changed');
    }
  }
  need(fresh()<result.until,'expired preview');
  return {...result,block,until:Math.min(expires,result.until)};
}
