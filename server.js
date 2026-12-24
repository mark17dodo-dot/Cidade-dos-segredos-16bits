const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const PORT=process.env.PORT||3000, ROOT=path.join(__dirname,'public'), rooms=new Map();
const roles=[
 ['Assassino','Culpados','Escolha o alvo do grupo dos culpados.'],
 ['Assassino','Culpados','Escolha o alvo do grupo dos culpados.'],
 ['Impostor','Culpados','Você faz parte dos culpados. Uma vez, pode falsificar uma investigação.'],
 ['Mago','Cidade','Proteja uma pessoa nesta noite. Não repita o alvo em noites seguidas.'],
 ['Médico','Cidade','Uma vez por rodada, pode salvar uma pessoa, inclusive você mesmo.'],
 ['Investigador','Cidade','Investigue uma pessoa e descubra se ela pertence aos culpados.'],
 ['Telepata','Cidade','Uma vez na partida, descubra o papel exato de uma pessoa.'],
 ['Guardião','Cidade','Proteja uma pessoa nesta noite. Não repita o alvo em noites seguidas.'],
 ['Observador','Cidade','Descubra quantos poderes diferentes foram usados nesta noite.'],
 ['Caçador','Independente','Uma vez na partida, escolha alguém para eliminar. Seu objetivo é sobreviver até o fim.'],
 ['Alquimista','Cidade','Uma vez na partida, bloqueie o poder de uma pessoa.'],
 ['Cidadão comum','Cidade','Sem poder especial. Converse, observe e vote.'],
 ['Cidadão comum','Cidade','Sem poder especial. Converse, observe e vote.'],
 ['Cidadão comum','Cidade','Sem poder especial. Converse, observe e vote.'],
 ['Cidadão comum','Cidade','Sem poder especial. Converse, observe e vote.']
];
const send=(res,status,obj)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Access-Control-Allow-Origin':'*'});res.end(JSON.stringify(obj))};
const read=req=>new Promise((ok,no)=>{let b='';req.on('data',x=>b+=x);req.on('end',()=>{try{ok(JSON.parse(b||'{}'))}catch(e){no(e)}})});
const id=()=>crypto.randomBytes(12).toString('hex'), code=()=>crypto.randomBytes(3).toString('hex').toUpperCase();
function publicState(r,token){
 const p=r.players.find(x=>x.token===token),mod=token===r.modToken;
 return {code:r.code,capacity:r.capacity,phase:r.phase,round:r.round,started:r.started,finished:r.finished,winner:r.winner,
  roster:r.players.map(x=>({name:x.name,alive:x.alive,acted:!!r.actions[x.token],voted:!!r.votes[x.token]})),
  history:r.history, publicResult:r.publicResult, winner:r.winner, finished:r.finished,
  me:p?{name:p.name,role:p.role,team:p.team,description:p.description,alive:p.alive,acted:!!r.actions[p.token],voted:!!r.votes[p.token],result:r.privateResults[p.token]||null}:null,
  host:mod,

  message:r.message,publicResult:r.publicResult,phaseDeadline:r.phaseDeadline||null};
}
function active(r){return r.players.filter(p=>p.alive)}
function assignRoles(r){
 let count=r.players.length, pool=roles.slice(0,Math.min(count,roles.length));
 if(count>15){for(let i=15;i<count;i++)pool.push(['Cidadão comum','Cidade','Sem poder especial. Converse, observe e vote.'])}
 if(count<15){
  let culpritCount=count>=12?3:2;
  pool=roles.filter(x=>x[1]!=='Culpados').slice(0,count-culpritCount);
  pool.unshift(...Array.from({length:culpritCount},(_,i)=>roles[i]));
  while(pool.length<count)pool.push(['Cidadão comum','Cidade','Sem poder especial. Converse, observe e vote.']);
 }
 for(let i=pool.length-1;i>0;i--){let j=Math.floor(Math.random()*(i+1));[pool[i],pool[j]]=[pool[j],pool[i]]}
 r.players.forEach((p,i)=>{p.role=pool[i][0];p.team=pool[i][1];p.description=pool[i][2]});
}
function winCheck(r){
 const a=active(r),bad=a.filter(p=>p.team==='Culpados').length,good=a.filter(p=>p.team==='Cidade').length;
 if(bad===0){r.winner='Cidade';r.finished=true;r.phase='result';r.publicResult=(r.publicResult||'')+' A partida terminou.'}
 else if(bad>=good){r.winner='Assassinos';r.finished=true;r.phase='result';r.publicResult=(r.publicResult||'')+' A partida terminou.'}
 else if(a.length===0){r.winner='Empate';r.finished=true;r.phase='result';r.publicResult='A partida terminou em empate.'}
 if(r.finished && !r.history.some(h=>h.final===r.winner)){r.history.push({round:r.round,final:r.winner,text:r.winner==='Cidade'?'A CIDADE VENCEU!':r.winner==='Assassinos'?'OS ASSASSINOS VENCERAM!':'A PARTIDA TERMINOU EM EMPATE.'});}
}
function allNightActionsDone(r){return active(r).filter(p=>p.role!=='Cidadão comum').every(p=>!!r.actions[p.token]);}
function resolveNight(r){
 const acts=Object.values(r.actions),blocked=acts.find(a=>a.kind==='block')?.target;
 const protectedIds=new Set(acts.filter(a=>(a.kind==='protect'||a.kind==='doctor')&&a.target!==blocked).map(a=>a.target));
 const assassinTargets=acts.filter(a=>a.kind==='attack').map(a=>a.target);
 let attack=null;if(assassinTargets.length){let counts={};assassinTargets.forEach(x=>counts[x]=(counts[x]||0)+1);let top=Math.max(...Object.values(counts)),w=Object.keys(counts).filter(k=>counts[k]===top);if(w.length===1)attack=w[0]}
 let deaths=[];if(attack&&attack!==blocked&&!protectedIds.has(attack))deaths.push(attack);
 // Se o investigador apontar corretamente para um Assassino, esse alvo é eliminado ao resolver a noite.
 for(const a of acts.filter(x=>x.kind==='investigate')){
  const target=r.players.find(p=>p.token===a.target&&p.alive);
  if(target&&target.role==='Assassino'&&target.token!==blocked&&!protectedIds.has(target.token))deaths.push(target.token);
 }
 const hunter=acts.find(a=>a.kind==='hunter');if(hunter&&hunter.target!==blocked&&!protectedIds.has(hunter.target))deaths.push(hunter.target);
 deaths=[...new Set(deaths)];
 const names=[];
 deaths.forEach(t=>{let p=r.players.find(x=>x.token===t&&x.alive);if(p){p.alive=false;names.push(p.name)}});
 const used=new Set(acts.map(a=>a.kind)).size;
 for(const a of acts){
  if(a.kind==='investigate'){let target=r.players.find(p=>p.token===a.target);let guilty=target?.team==='Culpados';if(acts.some(x=>x.kind==='fake'))guilty=!guilty;r.privateResults[a.by]=`${target.name} é ${guilty?'CULPADO':'NÃO CULPADO'}.`}
  if(a.kind==='telepath'){let target=r.players.find(p=>p.token===a.target);r.privateResults[a.by]=`O papel de ${target.name} é ${target.role}.`}
  if(a.kind==='observe')r.privateResults[a.by]=`${used} poderes diferentes foram usados nesta noite.`
 }
 r.publicResult=names.length?`${names.join(', ')} saiu(s) do jogo durante a noite.`:'Ninguém saiu do jogo durante a noite.';
 r.history.push({round:r.round,night:r.publicResult});
 r.phase='voting';r.actions={};r.votes={};r.phaseDeadline=Date.now()+300000;r.message='A votação secreta está aberta.';
 winCheck(r);
}
function finishVote(r){
 let c={};Object.values(r.votes).forEach(v=>c[v]=(c[v]||0)+1);
 let vals=Object.values(c),max=Math.max(0,...vals),w=Object.keys(c).filter(k=>c[k]===max);
 let out='Empate: ninguém saiu nesta votação.';
 if(w.length===1){let p=r.players.find(x=>x.token===w[0]);if(p&&p.alive){p.alive=false;out=`${p.name} recebeu ${max} voto(s) e saiu do jogo. Papel: ${p.role}.`}}
 r.publicResult=out;r.history.push({round:r.round,vote:out});r.phase='result';r.phaseDeadline=Date.now()+10000;r.message='A votação terminou.';winCheck(r);if(r.finished)r.phaseDeadline=null;
}
// Relógios oficiais do servidor: 3 minutos para ações e 5 minutos para votação.
setInterval(()=>{const now=Date.now();for(const r of rooms.values()){
 if(!r.phaseDeadline||now<r.phaseDeadline)continue;
 if(r.phase==='night'){resolveNight(r)}
 else if(r.phase==='voting'){finishVote(r)}
 else if(r.phase==='result'&&!r.finished){r.round++;r.phase='night';r.actions={};r.votes={};r.privateResults={};r.publicResult='';r.phaseDeadline=Date.now()+180000;r.message=`Noite ${r.round}: façam suas escolhas.`;if(allNightActionsDone(r))resolveNight(r)}
 else r.phaseDeadline=null;
}},500);

async function handler(req,res){
 if(req.method==='OPTIONS'){res.writeHead(204,{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'Content-Type'});return res.end()}
 const u=new URL(req.url,'http://localhost'),p=u.pathname;
 if(req.method==='GET'&&p==='/'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});return res.end(fs.readFileSync(path.join(ROOT,'index.html')))}
 if(req.method==='GET'&&p.startsWith('/')){let f=path.join(ROOT,p.slice(1));if(f.startsWith(ROOT)&&fs.existsSync(f)){res.writeHead(200);return res.end(fs.readFileSync(f))}}
 try{
 let b=await read(req);
 if(req.method==='POST'&&p==='/api/create'){
  const capacity=Math.max(5,Math.min(30,Math.floor(Number(b.count)||15)));
  const name=String(b.name||'').trim(); if(name.length<2||name.length>24)return send(res,400,{error:'Digite um nome entre 2 e 24 caracteres.'});
  const r={code:code(),modToken:id(),capacity,players:[],phase:'lobby',round:0,started:false,finished:false,winner:null,actions:{},votes:{},privateResults:{},history:[],eventLog:[],lastProtect:{},message:'Sala criada. Aguardando os jogadores entrarem.',publicResult:'',phaseDeadline:null};
  r.players.push({name,token:r.modToken,role:null,team:null,description:"Aguardando o início da partida.",alive:true,used:{}}); rooms.set(r.code,r);return send(res,200,{code:r.code,token:r.modToken,capacity});
 }
 if(req.method==='POST'&&p==='/api/join'){
  let r=rooms.get(String(b.code||'').toUpperCase());if(!r)return send(res,404,{error:'Código de sala não encontrado.'});
  if(r.started)return send(res,400,{error:'A partida já começou.'});
  const name=String(b.name||'').trim();
  if(name.length<2||name.length>24)return send(res,400,{error:'Digite um nome entre 2 e 24 caracteres.'});
  if(r.players.some(pl=>pl.name.toLowerCase()===name.toLowerCase()))return send(res,409,{error:'Esse nome já está sendo usado nesta sala. Escolha outro.'});
  if(r.players.length>=r.capacity)return send(res,400,{error:'A sala já atingiu o limite de participantes.'});
  const pl={name,token:id(),role:null,team:null,description:'Aguardando o início da partida.',alive:true,used:{}};
  r.players.push(pl);
  r.message=`${name} entrou na sala.`;
  return send(res,200,{token:pl.token,state:publicState(r,pl.token)});
 }
 if(req.method==='GET'&&p==='/api/state'){
  let r=rooms.get(String(u.searchParams.get('code')||'').toUpperCase()),token=u.searchParams.get('token');if(!r)return send(res,404,{error:'Sala não encontrada.'});
  return send(res,200,publicState(r,token));
 }
 if(req.method==='POST'&&p==='/api/mod'){
  let r=rooms.get(String(b.code||'').toUpperCase());if(!r||b.token!==r.modToken)return send(res,403,{error:'Acesso do moderador inválido.'});
  if(b.cmd==='start'&&r.phase==='lobby'){if(r.players.length<5)return send(res,400,{error:'São necessários pelo menos 5 jogadores para iniciar.'});assignRoles(r);r.started=true;r.round=1;r.phase='night';r.phaseDeadline=Date.now()+180000;r.message='Noite 1: cada participante com poder deve enviar sua ação.'}
  if(b.cmd!=='start')return send(res,403,{error:'As fases avançam automaticamente.'});
  return send(res,200,publicState(r,r.modToken));
 }
 if(req.method==='POST'&&p==='/api/action'){
  let r=rooms.get(String(b.code||'').toUpperCase()),pl=r?.players.find(x=>x.token===b.token);
  if(!pl||!pl.alive||r.phase!=='night')return send(res,403,{error:'Não é possível enviar essa ação agora.'});
  if(r.actions[pl.token])return send(res,400,{error:'Você já enviou sua ação nesta noite.'});
  let target=r.players.find(x=>x.name===String(b.targetName||'')&&x.alive);
  const role=pl.role,kind=b.kind;
  let allowed={'Assassino':['attack'],'Mago':['protect'],'Guardião':['protect'],'Médico':['doctor'],'Investigador':['investigate'],'Telepata':['telepath'],'Observador':['observe'],'Caçador':['hunter'],'Alquimista':['block'],'Impostor':['fake']};
  if(kind!=='pass'&&!(allowed[role]||[]).includes(kind))return send(res,403,{error:'Ação não permitida para seu personagem.'});
  if(kind!=='pass'&&['attack','protect','investigate','telepath','hunter','block','doctor'].includes(kind)&&(!target||(target.token===pl.token&&kind!=='doctor')))return send(res,400,{error:'Escolha um participante válido.'});
  if(['telepath','hunter','block','fake'].includes(kind)&&pl.used[kind])return send(res,400,{error:'Esse poder já foi usado.'});
  if(kind==='doctor'&&pl.used.doctorRound===r.round)return send(res,400,{error:'Você já usou o poder do médico nesta rodada.'});
  if(kind==='protect'&&r.lastProtect[pl.token]===target.token)return send(res,400,{error:'Você não pode proteger a mesma pessoa em noites seguidas.'});
  if(kind==='protect')r.lastProtect[pl.token]=target.token;
  if(kind==='block'&&target.team==='Culpados')return send(res,400,{error:'Esse poder não bloqueia os culpados.'});
  if(['telepath','hunter','block','fake'].includes(kind))pl.used[kind]=true;
  if(kind==='doctor')pl.used.doctorRound=r.round;
  r.actions[pl.token]={kind,target:target?.token,by:pl.token};
  r.eventLog.push({round:r.round,phase:'Noite',player:pl.name,role:pl.role,action:kind,target:target?.name||'—',time:new Date().toISOString()});
  if(allNightActionsDone(r))resolveNight(r);
  return send(res,200,{ok:true,phase:r.phase});
 }
 if(req.method==='POST'&&p==='/api/vote'){
  let r=rooms.get(String(b.code||'').toUpperCase()),pl=r?.players.find(x=>x.token===b.token),target=r?.players.find(x=>x.name===String(b.targetName||'')&&x.alive);
  if(!pl||!pl.alive||r.phase!=='voting'||!target||target===pl)return send(res,403,{error:'Voto inválido ou votação fechada.'});
  if(r.votes[pl.token])return send(res,400,{error:'Você já votou.'});
  r.votes[pl.token]=target.token;
  r.eventLog.push({round:r.round,phase:'Votação',player:pl.name,action:'Votou',target:target.name,time:new Date().toISOString()});
  if(active(r).every(x=>r.votes[x.token]))finishVote(r);
  return send(res,200,{ok:true,phase:r.phase});
 }
 return send(res,404,{error:'Rota não encontrada.'});
 }catch(e){return send(res,500,{error:'Erro interno: '+e.message})}
}
http.createServer(handler).listen(PORT,'0.0.0.0',()=>console.log(`Cidade dos Segredos disponível na porta ${PORT}`));
