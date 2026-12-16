import {RELEASE} from './release.js';
import {V12Reader,address,ZERO,need} from './reader.js';
import {inventory,picture} from './art.js';
import {catalog} from './catalog.js';
import {request} from './transport.js';
import {intent,confirmedReview} from './prepare.js';

const by=id=>document.getElementById(id);
const view=by('view'), status=by('status'), owner=by('owner');
const reader=new V12Reader(request);
const el=(tag,text,cls)=>{
  const e=document.createElement(tag);
  if(text!==undefined)e.textContent=text;
  if(cls)e.className=cls;
  return e;
};
function button(label,fn){
  const e=el('button',label,'quiet');
  e.type='button';
  e.addEventListener('click',fn);
  return e;
}
function row(name,value){
  const e=el('div',undefined,'row');
  e.append(el('span',name),el('span',value));
  return e;
}
function section(name){
  const more=el('details');
  more.append(el('summary',name));
  return more;
}
const unavailable='Unavailable';
const title=text=>text[0].toUpperCase()+text.slice(1);
function exact(n,decimals){
  if(n===null)return unavailable;
  const unit=10n**BigInt(decimals);
  const fraction=(n%unit).toString().padStart(decimals,'0').replace(/0+$/,'');
  return (n/unit).toLocaleString('en-US')+(fraction?'.'+fraction:'');
}
function usd(n){
  if(n===null)return unavailable;
  if(n>0n && n<10n**16n)return '<$0.01';
  const cents=(n+5n*10n**15n)/10n**16n;
  return '$'+(cents/100n).toLocaleString('en-US')+'.'+String(cents%100n).padStart(2,'0');
}
function metric(name,value){
  const e=el('div',undefined,'metric');
  e.append(el('span',name,'label'),el('strong',value));
  return e;
}
function earned(rows,assets){
  if(!rows)return unavailable;
  let sum=0n;
  for(const item of rows){
    if(!item.lp&&!item.royalties)continue;
    if(item.price===null)return unavailable;
    const unit=10n**BigInt(assets.get(item.asset).decimals);
    for(const n of [item.individual,item.collective,item.royalties])sum+=n*item.price/unit;
  }
  return usd(sum);
}
function history(rows,assets){
  const more=section('Earnings · current prices');
  if(!rows){more.append(el('p','Earnings history unavailable.'));return more;}
  for(const [key,label] of [['day','Last 24 hours'],['all','All time']]){
    more.append(el('h3',label));
    let any=false;
    for(const r of rows[key]){
      if(!r.lp&&!r.royalties)continue;
      any=true;
      const a=assets.get(r.asset);
      more.append(el('p',a.symbol+' · '+a.address,'note'));
      for(const [part,name] of [['individual','Individual LP'],['collective','Collective LP'],['royalties','Royalties']])
        if(r[part])more.append(row(name,exact(r[part],a.decimals)+' '+a.symbol));
      if(r.price===null)more.append(el('p','USD price unavailable.'));
    }
    if(!any)more.append(el('p','No earnings recorded.'));
  }
  return more;
}
let artwork,session;
function clear(message=''){
  const old=session;
  session=undefined;
  reader.clear();
  if(old){
    old.preview?.abort();
    old.abort.abort();
    clearTimeout(old.timer);
    for(const url of old.urls)URL.revokeObjectURL(url);
  }
  view.replaceChildren();
  status.textContent=message;
  by('submit').textContent='View positions';
}
function live(ctx) {
  if(ctx!==session || ctx.abort.signal.aborted)return false;
  if(!reader.current){clear('Snapshot expired. Refresh the address to check current balances.');return false;}
  return true;
}
async function art(ctx,c,box){
  try{
    const blob=await picture(c,ctx.abort.signal);
    if(!live(ctx))return;
    const img=el('img');
    img.alt='PoPL #'+c.ordinal+' · '+(c.stage==='lp_exited'?'Activated':title(c.stage));
    img.src=URL.createObjectURL(blob);
    ctx.urls.add(img.src);
    await img.decode();
    if(live(ctx))box.replaceChildren(img);
  }catch{if(live(ctx))box.textContent='Verified artwork unavailable';}
}
function prepare(ctx,c,asset,kind,text,output,submit) {
  if(!live(ctx))return;
  ctx.preview?.abort();
  const {snap,pins}=ctx;
  let q;
  try { q=intent(pins,snap,c,asset,kind,text); }
  catch{output.textContent='Check the asset, available balance and decimal places.';return;}
  const controller=ctx.preview=new AbortController();
  const cancel=()=>controller.abort();
  ctx.abort.signal.addEventListener('abort',cancel,{once:true});
  const valid=()=>!controller.signal.aborted && live(ctx);
  controller.signal.addEventListener('abort',()=>{
    clearTimeout(controller.expiry);
    output.replaceChildren();
    submit.disabled=false;
  },{once:true});
  submit.disabled=true;
  output.textContent='Checking unsigned simulation…';
  request(q.path,controller.signal,q.body).then(async response=>{
    if(!valid())return;
    const d=await confirmedReview(pins,snap,c,q,response,request,controller.signal);
    if(!valid())return;
    controller.until=d.until*1000;
    output.replaceChildren(el('strong',d.title+' · unsigned'),row('Amount',exact(d.value,d.asset.decimals)+' '+d.asset.symbol),
      row('Portfolio block',String(snap.block)),row('Preview block',String(d.block)),
      row('To',d.to),row('Gas budget',exact(d.fee,18)+' ETH'));
    if(response.kind==='approval_required')output.append(row('Spender',pins.review.entry.target));
    if(d.added!==null)output.append(row('Added LP estimate',usd(d.added)),row('Loss limit',d.loss/100+'%'));
    if(d.warnings)output.append(el('p','Liquidity conditions require review. Check the range and refresh.'));
    output.append(el('p','Expires '+new Date(d.until*1000).toLocaleTimeString()+'. Nothing sent.'));
    controller.expiry=setTimeout(()=>{
      if(valid())output.textContent='Preview expired. Request a fresh review.';
    },Math.max(0,d.until*1000-Date.now()));
  }).catch(()=>{
    if(valid())output.textContent='Preview unavailable. Refresh to check current balances and terms. Nothing sent.';
  }).finally(()=>{
    ctx.abort.signal.removeEventListener('abort',cancel);
    if(valid())submit.disabled=false;
  });
}
function controls(ctx,c,article,choices){
  const {pins:p,snap:s,assets}=ctx;
  if(!p.review||s.lifecycle.paused!==false)return;
  const output=el('div',undefined,'preview');
  output.setAttribute('role','status');
  function form(name,list,contribution){
    const f=el('form'),line=el('div',undefined,'line'),select=el('select');
    select.setAttribute('aria-label',name+' currency');
    for(const [i,opt] of list.entries())select.add(new Option(opt.label,String(i)));
    line.append(select);
    const input=el('input');
    if(contribution){
      input.placeholder='Amount in tokens';
      input.inputMode='decimal';
      input.maxLength=60;
      input.required=true;
      input.setAttribute('aria-label',name+' amount');
      line.append(input);
    }
    const send=el('button',name);
    if(contribution)f.append(el('p','Enter the selected token amount. A preview never changes your LP.','note'));
    line.append(send);
    f.append(line);
    f.addEventListener('input',()=>{ctx.preview?.abort();output.replaceChildren();});
    f.addEventListener('submit',e=>{
      e.preventDefault();
      const opt=list[select.selectedIndex];
      prepare(ctx,c,opt.asset,opt.kind,input.value,output,send);
    });
    article.append(f);
  }
  if(p.review.claim && s.lifecycle.claims_available_by_lifecycle===true && choices.length)
    form('Preview claim',choices,false);
  if(p.review.entry && s.lifecycle.new_economic_work_available_by_lifecycle===true &&
     !s.lifecycle.lp_exit_started && ['dormant','active'].includes(c.status))
    form(c.activated?'Preview growth':'Preview activation',p.lpAssets.map(asset=>({
      asset,kind:'contribute',label:assets.get(asset).symbol})),true);
  article.append(output);
}
function card(ctx,c){
  const {assets}=ctx;
  const a=el('article'),box=el('div','Checking artwork…','art'),head=el('div',undefined,'line');
  const label=c.stage==='lp_exited'?'LP exited':c.status==='parked'?'Parked':title(c.stage);
  head.append(el('h2','PoPL #'+c.ordinal),el('span',label,'pill'));
  const traits=el('div',undefined,'traits');
  traits.append(el('b',c.traits.rarity));
  for(const color of catalog.palettes[c.traits.palette].split('-'))traits.append(el('span',title(color),color));
  traits.append(el('span','Royalty weight ×'+c.weight,c.activated?'label':''));
  a.append(box,head,traits);
  art(ctx,c,box);
  const choices=[];
  if(c.activated){
    if(c.stage==='lp_exited'){
      const positive=c.principal.some(r=>r.amount>0n);
      a.append(el('p',c.paid?'Principal paid':!c.allocated?'Principal allocation pending':
        positive?'Principal payout pending':'No principal due'));
      if(c.allocated)for(const r of c.principal){
        const d=assets.get(r.asset);
        a.append(row('Principal · '+d.symbol,exact(r.amount,d.decimals)));
      }
      a.append(el('p','Royalty rights continue.'));
    }else{
      a.append(row('LP attached',usd(c.value)));
      if(c.value===null)a.append(el('p','Valuation unavailable. Showing Activated artwork.'));
    }
    a.append(row('Fees generated · 24h',earned(c.earned?.day,assets)),
             row('Fees generated · all time',earned(c.earned?.all,assets)));
    const rewards=section('Reward balances');
    let eth=0n,other=0,unknown=false;
    for(const kind of ['lp','royalties']){
      if(kind==='royalties'&&!c.royaltiesOpen){
        rewards.append(el('p','Royalty claims have not opened.'));
        continue;
      }
      for(const r of c.balances[kind]){
        if(r.amount===0n)continue;
        const d=assets.get(r.asset),name=(kind==='lp'?'LP':'Royalty')+' · '+d.symbol;
        rewards.append(row(name,exact(r.amount,d.decimals)));
        if(r.asset!==ZERO)rewards.append(el('p',r.asset,'note'));
        if(r.amount===null){unknown=true;continue;}
        if(r.asset===ZERO)eth+=r.amount;else other++;
        choices.push({asset:r.asset,kind,label:name+(r.asset===ZERO?'':' · '+r.asset)});
      }
    }
    if(!choices.length&&!unknown)rewards.append(el('p','No funded rewards at this block.'));
    a.append(row('Rewards to claim',unknown?'Partial data':exact(eth,18)+' ETH'+(other?' + tokens':'')),
      rewards,history(c.earned,assets));
    const prior=section('Previous payouts');
    if(c.payouts===null)prior.append(el('p',unavailable));
    else for(const r of c.payouts){
      if(!r.lp&&!r.royalties)continue;
      const d=assets.get(r.asset);
      prior.append(row(d.symbol,exact(r.lp+r.royalties,d.decimals)),el('p',r.asset,'note'));
    }
    if(prior.children.length===1)prior.append(el('p','No previous payouts.'));
    a.append(prior);
  }else a.append(el('p',ctx.snap.lifecycle.lp_exit_started?'LP activation has ended.':
    'Activate to start earning LP rewards and royalties.'));
  controls(ctx,c,a,choices);
  const info=section('On-chain ID');
  info.append(el('p',c.id));
  a.append(info);
  return a;
}
function render(ctx){
  const {snap:s,assets}=ctx;
  status.textContent=s.ids.length+' NFTs · Chain '+ctx.pins.chain+' · Confirmed block '+s.block+
    ' · '+new Date(s.timestamp*1000).toLocaleString();
  const metrics=el('div',undefined,'metrics');
  metrics.append(metric('Attached LP',usd(s.lp)),metric('ETH to claim',s.native===null?unavailable:exact(s.native,18)+' ETH'),
    metric('Generated · 24h',earned(s.earned?.day,assets)),metric('Generated · all time',earned(s.earned?.all,assets)));
  view.append(metrics,el('p','ETH excludes token balances. See each NFT for original currencies and principal.','note'),
    history(s.earned,assets));
  if(!s.ids.length){view.append(el('p','No NFTs at this address.'));return;}
  const nav=el('div',undefined,'line');
  if(s.offset)nav.append(button('Previous',()=>open(s.offset-8)));
  nav.append(el('h2','Positions '+(s.offset+1)+'–'+(s.offset+s.cards.length)+' of '+s.ids.length));
  if(s.offset+8<s.ids.length)nav.append(button('Next',()=>open(s.offset+8)));
  const grid=el('div',undefined,'grid');
  grid.append(...s.cards.map(c=>card(ctx,c)));
  view.append(nav,grid);
}
async function open(offset=0){
  clear();
  const account=owner.value.trim().toLowerCase();
  if(!address(account)||account===ZERO){status.textContent='Enter a nonzero Ethereum address.';return;}
  status.textContent='Checking confirmed holdings and earnings…';
  by('submit').textContent='Refresh';
  const ctx=session={abort:new AbortController(),urls:new Set()};
  try{
    artwork??=inventory(RELEASE);
    ctx.pins={...RELEASE,owner:account,artwork};
    ctx.assets=new Map(ctx.pins.assets.map(a=>[a.address,a]));
    ctx.snap=await reader.load(ctx.pins,offset);
    if(!live(ctx))return;
    render(ctx);
    if(!live(ctx))return;
    const until=(ctx.snap.timestamp+ctx.pins.maxAgeSeconds)*1000;
    ctx.timer=setTimeout(()=>{if(ctx===session)clear('Snapshot expired. Refresh the address.');},Math.max(0,until-Date.now()));
  }catch{
    if(session===ctx)clear('Confirmed portfolio unavailable. Check the address and refresh.');
  }
}
if(RELEASE){
  by('lookup').hidden=false;
  status.textContent='Read-only lookup. No signing or wallet connection.';
  owner.addEventListener('input',()=>clear());
  by('clear').onclick=()=>{clear();owner.value='';};
  by('lookup').onsubmit=e=>{e.preventDefault();open();};
  addEventListener('pagehide',()=>clear());
  document.addEventListener('visibilitychange',()=>{
    if(session?.snap && live(session) && Date.now()>=session.preview?.until)session.preview.abort();
  });
}
