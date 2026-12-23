import {imageThumbnail,videoThumbnail} from './thumbnails.js';
import {runImportBatch} from './import-batch.js?v=3.6.0';
import {enableLibraryDrag,validateDrop} from './library-drag.js?v=3.6.0';
import {formatImportError,importProgress} from './import-status.js?v=3.6.0';
import * as db from './db.js?v=3.19.0';
import {audioPieces} from './audio-chunks.js?v=3.19.0';
import {parseRules,applyRules} from './replace.js?v=3.19.0';
import {withQuestion} from './questions.js?v=3.19.0';
import {ROOTS,ancestors,descendants,canMove,validName,planMoves} from './model.js?v=3.6.0';
const $=id=>document.getElementById(id),audio=$('audio'),video=$('video'),ctx=$('canvas').getContext('2d');
const icons={volume:'<path d="M11 5 6 9H3v6h3l5 4Z M15 8a6 6 0 0 1 0 8M18 5a10 10 0 0 1 0 14"/>',mark:'<path d="M6 21V4m0 0c4-3 8 3 13 0v10c-5 3-9-3-13 0"/>',cc:'<rect x="2" y="5" width="20" height="14" rx="3"/><path d="M10 10a3 3 0 1 0 0 4M18 10a3 3 0 1 0 0 4"/>',play:'<path d="m8 5 11 7-11 7Z" fill="currentColor" stroke="none"/>',pause:'<path d="M8 5v14M16 5v14" stroke-width="4"/>',full:'<path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"/>',exit:'<path d="M3 8h5V3m8 0v5h5M8 21v-5H3m13 5v-5h5"/>'};
const icon=(id,n)=>$(id).innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true">'+icons[n]+'</svg>';
icon('volbtn','volume');icon('mark','mark');icon('cc','cc');icon('play','play');icon('full','full');
let page='home',stack=[],item=null,media=audio,ac,analyser,gain,audioSource,data,bins,raf=0,cc=false,dragging=false,gesture=null,lastTap=null,feedbackTimer;
let selecting=false;const selectedIds=new Set();
let items=[],busy=false,offlineReady=false,libraryDrag=null,importController=null;
const heights=new Float32Array(9);
const fmt=t=>{t=Math.max(0,Math.floor(t||0));return(t>=3600?Math.floor(t/3600)+':':'')+String(Math.floor(t/60)%60).padStart(t>=3600?2:1,'0')+':'+String(t%60).padStart(2,'0');};
const notice=s=>$('notice').textContent=s;
let navigating=false,suppressClickUntil=0;
const reducedMotion=()=>window.matchMedia('(prefers-reduced-motion: reduce)').matches;
async function animatePage(direction,change){
 if(navigating)return;navigating=true;
 const main=$('main'),width=main.getBoundingClientRect().width;
 const start=main.style.transform||'translateX(0px)';
 try{
  if(!reducedMotion()&&main.animate){
   const out=main.animate([{transform:start,opacity:1},{transform:`translateX(${direction==='back'?width:-45}px)`,opacity:direction==='back'?1:0}],{duration:direction==='back'?210:120,easing:'cubic-bezier(.2,.7,.25,1)',fill:'forwards'});
   await out.finished.catch(()=>{});change();main.style.transform='';out.cancel();
   const incoming=main.animate([{transform:`translateX(${direction==='back'?-35:55}px)`,opacity:.35},{transform:'translateX(0px)',opacity:1}],{duration:210,easing:'cubic-bezier(.2,.7,.25,1)'});
   await incoming.finished.catch(()=>{});
  }else{main.style.transform='';change();}
 }finally{main.style.transform='';navigating=false;}
}
function go(p){if(busy||libraryDrag?.active())return;return animatePage('forward',()=>{selecting=false;selectedIds.clear();stack.push(page);page=p;render();});}
async function back(){if(!stack.length||navigating||busy)return;if(document.fullscreenElement)try{await document.exitFullscreen();}catch{}$('screen').classList.remove('expanded');document.body.style.overflow='';return animatePage('back',()=>{selecting=false;selectedIds.clear();page=stack.pop();render();});}
function render(){
 clearTimeout(tapTimer);
 if(gesture){clearTimeout(gesture.timer);gesture=null;}media.pause();cancelAnimationFrame(raf);lastTap=null;$('feedback').hidden=true;
 const playing=typeof page==='object';$('player').hidden=!playing;$('library').hidden=playing;
 const folder=items.find(x=>x.id===page);if(!playing&&page!=='home'&&!folder)page='home';
 $('back').hidden=page==='home';const previous=stack.at(-1);$('back').textContent='‹ '+(items.find(x=>x.id===previous)?.name||'ブラウズ');
 $('select-mode').hidden=playing||page==='home';$('select-mode').disabled=busy;$('select-mode').textContent=selecting?'完了':'選択';$('selection-tools').hidden=playing||!selecting;
 $('import-retry').hidden=playing||busy||!retryFiles.length;$('add').hidden=playing||selecting;$('add').disabled=busy;$('new-folder').hidden=playing||selecting||page==='home';$('new-folder').disabled=busy;
 $('crumbs').replaceChildren();const chain=ancestors(items,playing?page.parent:page==='home'?null:page);
 for(const node of [{id:'home',name:'ブラウズ'},...chain]){const b=document.createElement('button');b.textContent=node.name;b.dataset.folderId=node.id;b.disabled=busy;b.onclick=()=>go(node.id);$('crumbs').append(b);}
 if(playing){openPlayer(page);return;}item=null;for(const m of [audio,video]){if(m.getAttribute('src')){m.removeAttribute('src');m.load();}}$('library').replaceChildren();$('title').textContent=folder?.name||'ブラウズ';
 const grid=document.createElement('div');grid.className='grid';
 const list=items.filter(x=>x.parent===(page==='home'?null:page)).sort((a,b)=>(a.type==='folder'?0:1)-(b.type==='folder'?0:1)||a.name.localeCompare(b.name,'ja'));
 for(const x of list){
  const card=document.createElement('div');card.className='file-card';card.dataset.itemId=x.id;card.classList.toggle('selected',selectedIds.has(x.id));if(selecting){const check=document.createElement('span');check.className='selection-check';check.textContent=selectedIds.has(x.id)?'✓':'';check.setAttribute('aria-hidden','true');card.append(check);}
  const b=document.createElement('button');b.className='tile';b.disabled=busy;b.setAttribute('aria-label',x.name+'を開く');
  const a=document.createElement('span');a.className=x.type==='folder'?'folder':'thumb '+(x.type==='audio'?'music':'');
  if(x.type!=='folder'){if(x.thumb){const img=document.createElement('img');img.src=x.thumb;img.alt='';a.append(img);}else a.textContent=x.type==='audio'?'♫':'▶';}
  if(selecting){b.setAttribute('aria-pressed',String(selectedIds.has(x.id)));b.setAttribute('aria-label',x.name+'を選択');}
  b.append(a);b.onclick=()=>{if(selecting){toggleSelection(x.id);return;}if(x.pending){menu(x);return;}go(x.type==='folder'?x.id:x);};
  const n=document.createElement('button');n.className='name';n.textContent=x.name;n.disabled=busy;n.setAttribute('aria-label',ROOTS.includes(x.id)?x.name+'を開く':x.name+'の名前を変更');
  if(selecting)n.setAttribute('aria-label',x.name+'を選択');
  n.onclick=e=>{e.stopPropagation();if(selecting){toggleSelection(x.id);return;}if(ROOTS.includes(x.id))go(x.id);else rename(x);};
  const small=document.createElement('span');small.className='muted';small.textContent=x.type==='folder'?items.filter(y=>y.parent===x.id).length+'項目':x.pending?'取り込み中断':x.duration?fmt(x.duration):size(x.size);
  card.append(b,n,small);
  if(!selecting&&!ROOTS.includes(x.id)){const more=document.createElement('button');more.className='item-menu';more.textContent='⋯';more.setAttribute('aria-label',x.name+'の操作');more.onclick=e=>{e.stopPropagation();menu(x);};card.append(more);}
  grid.append(card);
 }
 $('library').append(grid);updateSelection();$('count').textContent=list.length+'項目';setTimeout(scheduleThumbs,0);
}
function updateSelection(){
 for(const id of selectedIds)if(!items.some(x=>x.id===id&&x.parent===page))selectedIds.delete(id);
 $('selection-count').textContent=selectedIds.size+'件選択';
 $('selection-move').disabled=busy||!selectedIds.size;$('selection-delete').disabled=busy||!selectedIds.size;
 $('select-none').disabled=busy||!selectedIds.size;$('select-all').disabled=busy;
 for(const card of document.querySelectorAll('[data-item-id]')){const on=selectedIds.has(card.dataset.itemId);card.classList.toggle('selected',on);const check=card.querySelector('.selection-check');if(check)check.textContent=on?'✓':'';if(selecting)card.querySelector('.tile')?.setAttribute('aria-pressed',String(on));}
}
function toggleSelection(id){if(busy||ROOTS.includes(id))return;selectedIds.has(id)?selectedIds.delete(id):selectedIds.add(id);updateSelection();}
$('select-mode').onclick=()=>{selecting=!selecting;selectedIds.clear();render();};
$('select-all').onclick=()=>{for(const x of items)if(x.parent===page&&!ROOTS.includes(x.id))selectedIds.add(x.id);updateSelection();};
$('select-none').onclick=()=>{selectedIds.clear();updateSelection();};
$('selection-delete').onclick=()=>confirmDeletion([...selectedIds],selectedIds.size+'件の選択項目');
$('selection-move').onclick=()=>moveSelected([...selectedIds]);
function moveSelected(ids){
 const selection=items.filter(x=>ids.includes(x.id));if(!selection.length)return;
 let target=selection[0].root;const excluded=new Set();for(const x of selection)for(const id of descendants(items,x.id))excluded.add(id);
 function show(){
  const body=actions(ids.length+'件の移動先'),path=document.createElement('p');path.textContent=ancestors(items,target).map(x=>x.name).join(' / ');body.append(path);
  const parent=items.find(x=>x.id===target)?.parent;if(parent)body.append(button('‹ 上のフォルダ',()=>{target=parent;show();}));
  for(const x of items.filter(x=>x.type==='folder'&&x.parent===target&&!excluded.has(x.id)))body.append(button('📁 '+x.name,()=>{target=x.id;show();}));
  const message=document.createElement('p');body.append(message);
  const commit=button('このフォルダへ移動',async()=>{for(const b of body.querySelectorAll('button'))b.disabled=true;busy=true;$('action-close').disabled=true;try{await markQueue;const count=await db.moveMany(ids,target);items=await db.all();selecting=false;selectedIds.clear();busy=false;render();$('actions').close();$('import-status').hidden=false;$('import-status').textContent=count+'件を移動しました。';}catch(e){message.textContent=formatImportError(e);for(const b of body.querySelectorAll('button'))b.disabled=false;}finally{busy=false;$('action-close').disabled=false;}});
  try{commit.disabled=!planMoves(items,ids,target).length;if(commit.disabled)message.textContent='現在の保存場所です。別のフォルダを選んでください。';}catch(e){commit.disabled=true;message.textContent=e.message;}
  body.append(commit);
 }show();
}
// Audio and video both play through Web Audio once it has started (from a tap):
// source → autoGain (raises quiet voices) → gain (your volume) → limiter → speakers.
// iOS ignores HTMLMediaElement.volume, so this is also the only way to change volume there.
let autoGain,levelNode,levelData,videoSource,boost=1,level=.07;
let userVolume=Math.min(2,Math.max(0,Number(localStorage.getItem('mytube-volume')??.4)||0)),autoVolume=localStorage.getItem('mytube-auto-volume')!=='0';
const AUTO_TARGET=.07,AUTO_MAX=8;
function graph(){if(ac)return;const AC=window.AudioContext||window.webkitAudioContext;if(!AC)return;ac=new AC();analyser=ac.createAnalyser();analyser.fftSize=2048;analyser.smoothingTimeConstant=.55;
 autoGain=ac.createGain();gain=ac.createGain();const limiter=ac.createDynamicsCompressor();limiter.threshold.value=-6;limiter.knee.value=0;limiter.ratio.value=20;limiter.attack.value=.003;limiter.release.value=.25;
 levelNode=ac.createAnalyser();levelNode.fftSize=2048;levelData=new Float32Array(levelNode.fftSize);
 audioSource=ac.createMediaElementSource(audio);videoSource=ac.createMediaElementSource(video);
 audioSource.connect(analyser);analyser.connect(autoGain);videoSource.connect(autoGain);audioSource.connect(levelNode);videoSource.connect(levelNode);
 autoGain.connect(gain);gain.connect(limiter);limiter.connect(ac.destination);
 data=new Float32Array(analyser.fftSize);bins=new Uint8Array(analyser.frequencyBinCount);applyVolume();setInterval(autoLevel,100);}
// Follows how loud the voice is (fast up, ~0.6×/s down, paused in near silence) and sets the
// boost so it is heard at a steady level; never turns anything down.
function autoLevel(){
 if(!autoVolume||media.paused||!levelNode)return;
 levelNode.getFloatTimeDomainData(levelData);let sum=0;for(const v of levelData)sum+=v*v;const r=Math.sqrt(sum/levelData.length);
 if(r>level)level=.7*level+.3*r;else if(r>.002)level=Math.max(level*.95,AUTO_TARGET/AUTO_MAX);
 const next=Math.min(AUTO_MAX,Math.max(1,AUTO_TARGET/level));
 if(Math.abs(next-boost)>.02){boost=next;autoGain.gain.setTargetAtTime(boost,ac.currentTime,.3);showVolume();}
}
// The bar shows the volume you hear: your setting × the automatic boost.
function showVolume(){if(document.activeElement!==$('volume'))$('volume').value=String(Math.min(2,userVolume*boost));$('volume-info').textContent=autoVolume&&boost>1.05?'小さい声を自動で '+boost.toFixed(1)+' 倍にしています':'';}
function applyVolume(){
 if(gain){audio.volume=1;video.volume=1;gain.gain.value=userVolume;}else media.volume=Math.min(1,userVolume);
 if(!autoVolume&&boost!==1){boost=1;level=AUTO_TARGET;autoGain?.gain.setTargetAtTime(1,ac.currentTime,.1);}
 showVolume();
}
function getMarks(){return item?.marks||[];}
let markQueue=Promise.resolve();
function save(list){
 if(!item)return;const target=item;target.marks=list;drawMarks();
 markQueue=markQueue.then(async()=>{const latest=(await db.all()).find(x=>x.id===target.id);if(!latest)return;await db.put({...latest,marks:list});items=await db.all();}).catch(()=>notice('マークを保存できませんでした。空き容量を確認してください。'));
}
function seek(t){if(Number.isFinite(media.duration)){media.currentTime=Math.max(0,Math.min(media.duration,t));sync();}}
function drawMarks(){$('marks').replaceChildren();$('ticks').replaceChildren();for(const m of [...getMarks()].sort((a,b)=>a.t-b.t)){const b=document.createElement('button');b.textContent=fmt(m.t);b.setAttribute('aria-label',fmt(m.t)+'へ移動');b.title='タップで移動・長押しで削除';let hold,held=false;const remove=()=>{held=true;if(confirm(fmt(m.t)+'のマークを削除しますか？'))save(getMarks().filter(x=>x.id!==m.id));};b.onclick=()=>{if(!held)seek(m.t);held=false;};b.onpointerdown=()=>{held=false;hold=setTimeout(remove,650);};for(const e of ['pointerup','pointerleave','pointercancel'])b.addEventListener(e,()=>clearTimeout(hold));b.oncontextmenu=e=>{e.preventDefault();clearTimeout(hold);if(!held)remove();};$('marks').append(b);if(Number.isFinite(media.duration)&&media.duration>0){const tick=document.createElement('span');tick.className='tick';tick.style.left=Math.min(100,m.t/media.duration*100)+'%';$('ticks').append(tick);}}}
function playState(){icon('play',media.paused?'play':'pause');$('play').setAttribute('aria-label',media.paused?'再生':'一時停止');}
function sync(){const t=media.currentTime||0,d=media.duration;if(!dragging)$('seek').value=t;$('seek').max=Number.isFinite(d)?d:60;$('elapsed').textContent=fmt(t);$('duration').textContent=Number.isFinite(d)?fmt(d):'--:--';const caption=hasSubtitles()?fileCaption():ahead.failed===item?.id?liveCaption():aheadCaption();showCaption(gesture?.active?'':caption);}
// A line is laid out whole from the start, with the characters not said yet invisible, so the
// ones on screen never move while the rest are written.
let captionShown='';
const FIXES_KEY='mytube-caption-fixes';
let fixes=parseRules(localStorage.getItem(FIXES_KEY)||''),fixedCues=new WeakMap();
$('caption-fixes').value=localStorage.getItem(FIXES_KEY)||'';
$('caption-fixes').oninput=()=>{localStorage.setItem(FIXES_KEY,$('caption-fixes').value);fixes=parseRules($('caption-fixes').value);fixedCues=new WeakMap();};
function corrected(cue){if(!fixes)return cue;let c=fixedCues.get(cue);if(!c)fixedCues.set(cue,c={...cue,...applyRules(fixes,cue.h,cue.k)});return c;}
function showCaption(caption){
 let text=caption||'',n=text.length;
 if(caption?.h){caption=corrected(caption);text=caption.h;const at=((media.currentTime||0)+captionEarly-caption.s)*100;n=0;while(n<text.length&&(caption.k[n]??0)<=at)n++;}
 else if(caption?.t){text=withQuestion(caption.t);n=text.length;}
 const key=n+text;if(key===captionShown)return;captionShown=key;
 $('caption').hidden=!text;const [said,rest]=$('caption').children;said.textContent=text.slice(0,n);rest.textContent=text.slice(n);
}
function syncAudioArtwork(){
 const art=$('audio-artwork'),src=item?.type==='audio'?item.thumb:null;
 $('artbtn').hidden=item?.type!=='audio';
 art.hidden=!src;
 if(src){if(art.getAttribute('src')!==src)art.src=src;}else art.removeAttribute('src');
}
function openPlayer(x){item=x;resetLiveBuffer();notice(liveCrashed&&!live.on?'前回、自動字幕の準備中にページが読み込み直されたため、自動字幕をオフにしました。':'');$('title').textContent=x.name;$('count').textContent=x.type==='audio'?'音声':'ビデオ';media=x.type==='video'?video:audio;video.hidden=media!==video;$('visual').hidden=media===video;syncAudioArtwork();$('volbox').hidden=true;$('volbtn').setAttribute('aria-expanded','false');media.src=localMediaURL(x);applyVolume();media.load();heights.fill(0);dragging=false;$('seek').value=0;drawMarks();playState();fullState();draw();startAhead();}
function draw(){if(!item)return;if(media===audio){ctx.clearRect(0,0,450,192);let rms=0;const bands=new Float32Array(9);if(analyser&&!media.paused){analyser.getFloatTimeDomainData(data);analyser.getByteFrequencyData(bins);for(const v of data)rms+=v*v;rms=Math.min(1,Math.sqrt(rms/data.length)*12);const step=ac.sampleRate/analyser.fftSize;for(let i=0;i<9;i++){const low=Math.max(1,Math.floor(100*Math.pow(1.55,i)/step)),high=Math.min(bins.length-1,Math.ceil(100*Math.pow(1.55,i+1)/step));for(let j=low;j<=high;j++)bands[i]=Math.max(bands[i],bins[j]/255);}}ctx.fillStyle='#fff';for(let i=0;i<9;i++){const target=rms*(.2+.8*bands[i]);heights[i]+=(target-heights[i])*.3;const h=24+heights[i]*145;ctx.beginPath();ctx.roundRect(22+i*47,(192-h)/2,30,h,15);ctx.fill();}}sync();raf=requestAnimationFrame(draw);}
for(const m of [audio,video]){m.addEventListener('loadedmetadata',()=>{if(m===media){drawMarks();sync();}});for(const e of ['play','pause','ended'])m.addEventListener(e,()=>{if(m===media)playState();});m.addEventListener('error',()=>{if(m===media)notice(navigator.serviceWorker?.controller?'保存データを再生できませんでした。対応形式・保存内容を確認してください。元ファイルは削除しないでください。':'再生の準備中です。オンラインで一度再読み込みしてください。');});}
async function togglePlayback(){if(!media.paused){media.pause();return;}try{graph();if(ac)ac.resume();const playing=media.play();ensureLive();await playing;}catch{notice('再生を開始できませんでした。もう一度押してください。');}}
$('play').onclick=()=>{clearTimeout(tapTimer);lastTap=null;togglePlayback();};
$('seek').oninput=()=>{dragging=true;seek(Number($('seek').value));};$('seek').onchange=()=>dragging=false;$('seek').onpointercancel=()=>dragging=false;
$('volbtn').onclick=()=>{$('volbox').hidden=!$('volbox').hidden;$('volbtn').setAttribute('aria-expanded',String(!$('volbox').hidden));};$('volume').oninput=()=>{userVolume=Number($('volume').value)/boost;localStorage.setItem('mytube-volume',String(userVolume));applyVolume();};$('volume').onchange=()=>$('volume').blur();
$('auto-volume').checked=autoVolume;$('auto-volume').onchange=()=>{autoVolume=$('auto-volume').checked;localStorage.setItem('mytube-auto-volume',autoVolume?'1':'0');applyVolume();};
$('mark').onclick=()=>{if(!Number.isFinite(media.duration)||getMarks().some(m=>Math.abs(m.t-media.currentTime)<.25))return;save([...getMarks(),{id:Date.now()+'-'+Math.random().toString(36).slice(2),t:media.currentTime}]);};
function fullState(){const on=!!document.fullscreenElement||$('screen').classList.contains('expanded');icon('full',on?'exit':'full');$('full').setAttribute('aria-label',on?'全画面を終了':'全画面表示');}
$('full').onclick=async()=>{const s=$('screen');try{if(document.fullscreenElement)await document.exitFullscreen();else if(s.classList.contains('expanded')){s.classList.remove('expanded');document.body.style.overflow='';}else{try{if(!s.requestFullscreen)throw Error();await s.requestFullscreen();}catch{s.classList.add('expanded');document.body.style.overflow='hidden';}}}catch{notice('全画面を切り替えられませんでした。');}fullState();};
document.addEventListener('fullscreenchange',fullState);document.addEventListener('keydown',e=>{if(e.key==='Escape'){$('screen').classList.remove('expanded');document.body.style.overflow='';fullState();}});
function feedback(text,detail){clearTimeout(feedbackTimer);$('feedback').replaceChildren(document.createTextNode(text));if(detail){const small=document.createElement('small');small.textContent=detail;$('feedback').append(small);}$('feedback').hidden=false;}
function hideSoon(){clearTimeout(feedbackTimer);feedbackTimer=setTimeout(()=>$('feedback').hidden=true,700);}
let tapTimer;
function queuePlayerTap(e){
 const rect=screen.getBoundingClientRect(),x=(e.clientX-rect.left)/rect.width,side=x<.3?'left':x>.7?'right':null,now=performance.now();
 clearTimeout(tapTimer);
 if(side&&lastTap&&lastTap.side===side&&now-lastTap.t<340){seek(media.currentTime+(side==='left'?-10:10));feedback(side==='left'?'−10秒':'＋10秒');hideSoon();lastTap=null;return;}
 lastTap={side,t:now};const target=media,selected=item;
 tapTimer=setTimeout(()=>{lastTap=null;if(media===target&&item===selected)togglePlayback();},350);
}
const screen=$('screen');screen.addEventListener('contextmenu',e=>{if(!e.target.closest('.controls'))e.preventDefault();});
screen.addEventListener('pointerdown',e=>{
 if(e.target.closest('.controls')||!e.isPrimary||e.button!==0||gesture||navigating)return;
 gesture={id:e.pointerId,x:e.clientX,y:e.clientY,t:performance.now(),active:false,valid:true,media,origin:media.currentTime};
 screen.setPointerCapture(e.pointerId);
});
function updateSeekGesture(e){
 const g=gesture;if(!g||g.id!==e.pointerId||!g.valid)return;
 const dx=e.clientX-g.x,dy=e.clientY-g.y;
 if(!g.active){
  if(Math.abs(dy)>12&&Math.abs(dy)>Math.abs(dx)*1.4){g.valid=false;return;}
  if(Math.abs(dx)<6||Math.abs(dx)<Math.abs(dy)*1.2||!Number.isFinite(media.duration))return;
  g.active=true;g.resume=!media.paused;media.pause();clearTimeout(tapTimer);lastTap=null;
 }
 if(e.cancelable)e.preventDefault();
 const destination=Math.max(0,Math.min(media.duration,g.origin+dx*.2));seek(destination);
 const delta=destination-g.origin;feedback(fmt(destination),(delta>=0?'＋':'−')+Math.abs(delta).toFixed(1)+'秒');
}
screen.addEventListener('pointermove',updateSeekGesture);
function finish(e,cancel=false){
 const g=gesture;if(!g||g.id!==e.pointerId)return;
 if(!cancel)updateSeekGesture(e);
 gesture=null;if(screen.hasPointerCapture(e.pointerId))screen.releasePointerCapture(e.pointerId);
 if(g.active){if(cancel)seek(g.origin);if(g.resume&&media===g.media)media.play().catch(()=>notice('再生ボタンを押して再開してください。'));hideSoon();return;}
 if(cancel||!g.valid||performance.now()-g.t>400){lastTap=null;return;}
 queuePlayerTap(e);
}
screen.addEventListener('pointerup',e=>finish(e));screen.addEventListener('pointercancel',e=>finish(e,true));screen.addEventListener('lostpointercapture',e=>{if(gesture?.id===e.pointerId)finish(e,true);});
let swipe=null;
const main=$('main');
function resetSwipe(){
 const start=main.style.transform;main.style.transform='';
 if(start&&!reducedMotion()&&main.animate)main.animate([{transform:start},{transform:'translateX(0px)'}],{duration:160,easing:'ease-out'});
 swipe=null;
}
function beginBackSwipe(e){
 if(libraryDrag?.active()||busy||navigating||!stack.length||!e.isPrimary||e.button!==0||$('about').open||$('actions').open)return;
 if(e.target.closest('input,.controls,#marks,button:not(.tile)'))return;
 const inPlayer=!!e.target.closest('#screen');
 const edge=inPlayer&&e.clientX-screen.getBoundingClientRect().left<=48;
 if(inPlayer&&!edge)return;
 swipe={x:e.clientX,y:e.clientY,id:e.pointerId,active:false,t:performance.now(),edge};
 if(edge)e.stopPropagation();
}
function moveBackSwipe(e){
 if(libraryDrag?.active()||!swipe||swipe.id!==e.pointerId)return;
 const dx=e.clientX-swipe.x,dy=Math.abs(e.clientY-swipe.y);
 if(!swipe.active){
  if(dy>16&&dy>Math.abs(dx)*1.4){resetSwipe();return;}
  if(dx<8||dx<dy*1.1)return;
  swipe.active=true;main.setPointerCapture(e.pointerId);
 }
 if(e.cancelable)e.preventDefault();
 if(!reducedMotion())main.style.transform=`translateX(${Math.max(0,dx)}px)`;
}
function endBackSwipe(e,cancel=false){
 if(libraryDrag?.active()||!swipe||swipe.id!==e.pointerId)return;
 const g=swipe,dx=e.clientX-g.x,dy=Math.abs(e.clientY-g.y),elapsed=Math.max(1,performance.now()-g.t);
 swipe=null;
 if(main.hasPointerCapture(e.pointerId))main.releasePointerCapture(e.pointerId);
 if(g.active)suppressClickUntil=Date.now()+450;
 if(!cancel&&g.edge&&!g.active&&Math.abs(dx)<8&&dy<8&&elapsed<400){queuePlayerTap(e);resetSwipe();return;}
 if(!cancel&&dx>dy*1.15&&(dx>=50||(dx>=25&&dx/elapsed>.35))){suppressClickUntil=Date.now()+450;back();}else resetSwipe();
}
document.addEventListener('pointerdown',beginBackSwipe,true);
window.addEventListener('pointermove',moveBackSwipe,{passive:false});
window.addEventListener('pointerup',e=>endBackSwipe(e));
window.addEventListener('pointercancel',e=>endBackSwipe(e,true));
main.addEventListener('lostpointercapture',e=>{
 // Capture moving from a touched tile to main emits a bubbling loss on the tile.
 // Only a loss belonging to main itself can cancel the page gesture.
 if(e.target===main&&swipe?.id===e.pointerId)resetSwipe();
});
document.addEventListener('click',e=>{if(e.target.closest('dialog'))return;if(navigating||Date.now()<suppressClickUntil){e.preventDefault();e.stopImmediatePropagation();}},true);

function metadata(file,type){return new Promise(resolve=>{const media=document.createElement(type==='video'?'video':'audio'),url=URL.createObjectURL(file);let finished=false,seconds;media.preload='metadata';media.muted=true;media.playsInline=true;
 const finish=(thumb)=>{if(finished)return;finished=true;clearTimeout(timeout);media.removeAttribute('src');media.load();URL.revokeObjectURL(url);resolve({duration:seconds,thumb});};
 const timeout=setTimeout(()=>finish(),5000);media.onerror=()=>finish();media.onloadedmetadata=()=>{seconds=Number.isFinite(media.duration)?media.duration:undefined;if(type==='audio')finish();else {media.currentTime=Math.min(1,(seconds||1)/2);}};
 media.onseeked=()=>{try{const c=document.createElement('canvas');c.width=480;c.height=Math.max(1,Math.round(480*media.videoHeight/media.videoWidth));c.getContext('2d').drawImage(media,0,0,c.width,c.height);finish(c.toDataURL('image/jpeg',.65));}catch{finish();}};media.src=url;});}

function size(n){return n>=1073741824?(n/1073741824).toFixed(1)+' GB':n>=1048576?(n/1048576).toFixed(1)+' MB':Math.ceil((n||0)/1024)+' KB';}
function localMediaURL(x,download=false){const u=new URL('./__media__/'+encodeURIComponent(x.id),location.href);if(download)u.searchParams.set('download','1');return u.href;}
function error(e){alert(formatImportError(e));}
async function refresh(){items=await db.all();render();}
function button(label,fn){const b=document.createElement('button');b.textContent=label;b.onclick=()=>Promise.resolve().then(fn).catch(error);return b;}
function actions(title){$('action-title').textContent=title;$('action-body').replaceChildren();if(!$('actions').open)$('actions').showModal();return $('action-body');}
function uniqueName(name,parent,except){if(items.some(x=>x.parent===parent&&x.name===name&&x.id!==except))throw Error('同じ名前の項目があります。');return name;}
function rename(x){const body=actions(x?'名前を変更':'新しいフォルダ'),input=document.createElement('input');input.value=x?.name||'';input.maxLength=240;input.setAttribute('aria-label','名前');body.append(input);body.append(button('保存',async()=>{const parent=x?x.parent:page,name=uniqueName(validName(input.value),parent,x?.id);const latest=x?(await db.all()).find(y=>y.id===x.id):null;if(x&&!latest)throw Error('項目が見つかりません。');await db.put(latest?{...latest,name}:{id:crypto.randomUUID(),name,parent,root:items.find(y=>y.id===page).root,type:'folder',created:Date.now()});$('actions').close();await refresh();}));input.focus();}
function menu(x){if(busy||ROOTS.includes(x.id))return;const body=actions(x.name);body.append(button('名前を変更',()=>rename(x)),button('別のフォルダへ移動',()=>move(x)));if(x.type!=='folder'&&!x.pending){body.append(button('サムネイルを変更',()=>{thumbnailTarget=x.id;$('thumbnail-file').value='';$('thumbnail-file').click();}));if(x.type==='video')body.append(button('動画からサムネイルを作り直す',()=>regenerateThumb(x)));}if(x.type!=='folder'&&!x.pending){if(job.id===x.id||job.queue.includes(x.id))body.append(button('字幕作成を中止',()=>{$('actions').close();cancelSubtitles(x.id);}));else body.append(button(x.subtitleDraft?'字幕を続きから作る':x.subtitles?.length?'字幕を作り直す':'字幕を作る（このiPadで）',()=>{$('actions').close();makeSubtitles(x.id);}));body.append(button(x.subtitles?.length?'字幕ファイルを読み込み直す':'字幕ファイル（.srt）を読み込む',()=>{subtitleTarget=x.id;$('subtitle-file').value='';$('subtitle-file').click();}));if(x.subtitles?.length)body.append(button('字幕を外す',async()=>{const latest=(await db.all()).find(y=>y.id===x.id);if(latest){const {subtitles,subtitleAhead,...rest}=latest;await db.put(rest);if(item?.id===x.id)item={...item,subtitles:undefined};}$('actions').close();items=await db.all();render();}));}
 if(x.type!=='folder'&&!x.pending)body.append(button('ファイルに書き出す',()=>{const a=document.createElement('a');a.href=localMediaURL(x,true);a.download=x.name;document.body.append(a);a.click();a.remove();}));const del=button('削除',()=>confirmDeletion([x.id],x.name));del.className='danger';body.append(del);}
function confirmDeletion(roots,label){
 const chosen=new Set();for(const id of roots)for(const child of descendants(items,id))if(!ROOTS.includes(child))chosen.add(child);
 const selected=items.filter(x=>chosen.has(x.id)),bytes=selected.reduce((n,x)=>n+(x.size||0),0);
 const body=actions('削除の確認'),p=document.createElement('p');
 p.textContent='「'+label+'」を削除します。対象 '+selected.length+'項目 / ファイル容量 '+size(bytes)+'。このアプリ内のデータは元に戻せません。元の「ファイル」アプリのデータは削除しません。';body.append(p);
 const commit=button('削除する',async()=>{
  commit.disabled=true;cancel.disabled=true;$('action-close').disabled=true;busy=true;commit.textContent='保存データを削除中…';
  try{
   await markQueue;
   // Keep the open player running when the file it plays is not being deleted.
   const keepPlayer=typeof page==='object'&&!chosen.has(page.id);
   if(!keepPlayer)for(const m of [audio,video]){m.pause();m.removeAttribute('src');m.load();}
   await db.remove([...chosen]);
   if(await db.remainingRecords([...chosen]))throw Error('保存データが残っています。もう一度削除してください。');
   for(const id of chosen){thumbQueue.delete(id);attemptedThumbs.delete(id);}
   items=await db.all();if(typeof page==='object'&&chosen.has(page.id))page=page.parent;
   busy=false;selecting=false;selectedIds.clear();if(!keepPlayer)render();const result=actions('削除完了');const message=document.createElement('p');
   message.textContent=selected.length+'項目（ファイル容量 '+size(bytes)+'）を削除しました。動画・音声の保存データ本体も残っていないことを確認しました。Safari全体の容量表示や実際の空き容量への反映は、ここでは確認できません。';result.append(message);
  }catch(e){p.textContent=formatImportError(e);commit.disabled=false;cancel.disabled=false;commit.textContent='もう一度削除する';}
  finally{busy=false;$('action-close').disabled=false;}
 });commit.className='danger';const cancel=button('キャンセル',()=>$('actions').close());body.append(commit,cancel);
}
function move(x){let target=x.root;const excluded=descendants(items,x.id);function show(){const body=actions('移動先を選択'),p=document.createElement('p');p.textContent=ancestors(items,target).map(y=>y.name).join(' / ');body.append(p);const parent=items.find(y=>y.id===target)?.parent;if(parent)body.append(button('‹ 上のフォルダ',()=>{target=parent;show();}));for(const f of items.filter(y=>y.type==='folder'&&y.parent===target&&!excluded.has(y.id)))body.append(button('📁 '+f.name,()=>{target=f.id;show();}));const save=button('このフォルダへ移動',async()=>{if(!canMove(items,x,target))throw Error('この場所には移動できません。');uniqueName(x.name,target,x.id);const latest=(await db.all()).find(y=>y.id===x.id);if(!latest)throw Error('項目が見つかりません。');await db.put({...latest,parent:target});$('actions').close();await refresh();});save.disabled=!canMove(items,x,target);body.append(save);}show();}
async function ensureMediaReader(){
 if(!navigator.serviceWorker)throw Error('保存・再生の準備ができません。Safariで開いてください。');
 async function ready(){
  if(!navigator.serviceWorker.controller)return false;
  try{const response=await fetch(new URL('./__media_version__',location.href),{cache:'no-store',signal:AbortSignal.timeout(2000)});return response.headers.get('X-MyTube-Media')==='3';}catch{return false;}
 }
 // Existing compatible workers also allow import while offline.
 if(await ready())return;
 await navigator.serviceWorker.register('./sw.js');
 const deadline=Date.now()+15000;
 while(Date.now()<deadline){if(await ready())return;await new Promise(resolve=>setTimeout(resolve,250));}
 throw Error('新しい保存方式を準備中です。この画面を閉じて開き直してください。保存データの削除は不要です。');
}
let retryFiles=[],retryParent='home';
async function importFiles(selection,parent=page){
 const list=Array.from(selection);if(busy||!list.length||typeof page==='object')return;
 busy=true;importController=new AbortController();retryParent=parent;retryFiles=[];render();
 $('import-status').hidden=false;$('import-cancel').hidden=false;$('import-retry').hidden=true;$('import-cancel').textContent='取り込みを中止';
 $('import-results').replaceChildren();let success=0;
 const rows=list.map(file=>{const row=document.createElement('li');row.textContent=file.name+' — 順番待ち（まだ読み込みません）';$('import-results').append(row);return row;});
 try{
  $('import-status').textContent='保存・再生の準備を確認中…';
  await ensureMediaReader();
  // Finish any already running thumbnail read before opening the first file.
  while(thumbWorker)await new Promise(resolve=>setTimeout(resolve,100));
  await runImportBatch(list,{signal:importController.signal,betweenFiles:()=>new Promise(resolve=>setTimeout(resolve,300)),process:async(file,i)=>{
   const started=performance.now();let done=0,phase='read';
   const display=()=>{$('import-status').textContent=`${i+1}/${list.length} を1件ずつ取り込み中（保存済み ${success}件） ${file.name} — `+importProgress(done,file.size,(performance.now()-started)/1000,phase);};
   rows[i].textContent=file.name+' — 保存中';display();const ticker=setInterval(display,1000);
   try{
   const ext=file.name.split('.').pop().toLowerCase();if(!['mp4','mp3'].includes(ext))throw Error('MP4・MP3のみ対応しています。');if(!file.size)throw Error('空のファイルです。');
   const type=ext==='mp4'?'video':'audio',destination=parent==='home'?type:parent;
   if(parent!=='home'&&items.find(x=>x.id===parent)?.root!==type)throw Error('対応する「ビデオ」または「音声」のフォルダに追加してください。');
   let usage;try{usage=await navigator.storage?.estimate?.();}catch{/* An unavailable estimate must not prevent saving. */}if(usage?.quota&&usage.quota-usage.usage<file.size*1.05)throw new DOMException('空き容量が足りません。','QuotaExceededError');
   let name=file.name,index=2;while(items.some(x=>x.parent===destination&&x.name===name))name=file.name.replace(/(\.(?:mp4|mp3))?$/i,` (${index++})$1`);
   // Large files are saved first; thumbnail probing must not delay import.
   const entry={id:crypto.randomUUID(),name,parent:destination,root:type,type,size:file.size,mime:type==='video'?'video/mp4':'audio/mpeg',created:Date.now()};
   const saved=await db.add(entry,file,(bytes)=>{done=bytes;phase='write';display();},{signal:importController.signal,onRetry:(attempt,stage)=>{rows[i].textContent=file.name+' — '+stage+'を再試行中（'+attempt+'/2）';},onRead:()=>{phase='read';display();}});
   items.push(saved);if(type==='video')thumbQueue.add(saved.id);return saved;

   }finally{clearInterval(ticker);}
  },onResult:r=>{
   if(r.status==='saved'){success++;rows[r.index].textContent=r.file.name+' — 保存済み';}
   else{retryFiles.push(r.file);rows[r.index].textContent=r.file.name+' — '+(r.status==='cancelled'?'中止・未保存':formatImportError(r.error));}
  }});
 }catch(e){if(!success&&!retryFiles.length){retryFiles=list;for(const row of rows)row.textContent+=' — '+formatImportError(e);}error(e);}finally{
  busy=false;importController=null;$('import-cancel').hidden=true;$('import-retry').hidden=!retryFiles.length;
  $('import-status').textContent=`${list.length}件中 ${success}件を保存しました。`+(retryFiles.length?`${retryFiles.length}件は未保存です。下の一覧を確認してください。`:'');
  try{await refresh();scheduleThumbs();}catch(e){error(e);}
 }
}
async function info(){items=await db.all();const videos=items.filter(x=>x.type==='video'),audios=items.filter(x=>x.type==='audio');$('library-storage').textContent='このMyTube内：動画 '+videos.length+'件 / '+size(videos.reduce((n,x)=>n+(x.size||0),0))+'、音声 '+audios.length+'件 / '+size(audios.reduce((n,x)=>n+(x.size||0),0));$('delete-videos').disabled=busy||!videos.length;try{const u=await navigator.storage?.estimate?.(),protectedStorage=await navigator.storage?.persisted?.();$('storage-info').textContent=(u?size(u.usage)+' 使用 / 容量の目安 '+size(u.quota):'容量情報なし')+'。保存保護: '+(protectedStorage?'許可済み':'未許可');}catch{$('storage-info').textContent='容量情報を取得できません。';}showAiData();$('offline-info').textContent=offlineReady?'オフライン用画面を準備済み':'オフラインの準備中、または未完了';$('about').showModal();}
$('delete-videos').onclick=()=>{$('about').close();confirmDeletion(items.filter(x=>x.type==='video').map(x=>x.id),'このMyTube内の動画すべて（音声は残します）');};
$('back').onclick=back;$('info').onclick=info;$('close').onclick=()=>$('about').close();$('action-close').onclick=()=>$('actions').close();$('new-folder').onclick=()=>rename();
$('add').onclick=()=>{$('file').value='';const root=items.find(x=>x.id===page)?.root;$('file').accept=(root==='video'?'.mp4,video/mp4':root==='audio'?'.mp3,audio/mpeg':'.mp4,.mp3,video/mp4,audio/mpeg')+',.srt,.vtt';$('file').click();};
$('import-cancel').onclick=()=>{importController?.abort();$('import-cancel').textContent='中止処理中…';};
$('file').onchange=async e=>{
 const list=Array.from(e.target.files),parent=page;
 const subs=list.filter(f=>isSubtitleFile(f.name)),mediaFiles=list.filter(f=>!isSubtitleFile(f.name));
 try{await importFiles(mediaFiles,parent);if(subs.length)await attachSubtitles(subs,{parent});}catch(e){error(e);}
};
// --- Subtitle files (.srt/.vtt), e.g. made on a PC with tools/字幕を作る.bat. A file is matched to
// the video or audio with the same name (mix.srt → mix.mp4), stored with it (a few KB) and shown
// instead of live captions while the 字幕 button is on.
const isSubtitleFile=name=>/\.(srt|vtt)$/i.test(name);
const baseName=name=>name.normalize('NFC').replace(/\.[^.]+$/,'').replace(/ \(\d+\)$/,'');
function parseCues(text){
 const time=s=>{const m=s.trim().match(/^(?:(\d+):)?(\d+):(\d+)[,.](\d+)/);return m?Number(m[1]||0)*3600+Number(m[2])*60+Number(m[3])+Number('0.'+m[4]):NaN;};
 const cues=[];
 for(const block of text.replace(/^﻿/,'').replace(/\r/g,'').split(/\n\s*\n/)){
  const lines=block.split('\n'),i=lines.findIndex(l=>l.includes('-->'));if(i<0)continue;
  const [a,b]=lines[i].split('-->'),s=time(a),e=time(b),t=lines.slice(i+1).join('\n').replace(/<[^>]+>/g,'').trim();
  if(t&&s<e)cues.push({s,e,t});
 }
 return cues.sort((p,q)=>p.s-q.s);
}
async function attachSubtitles(files,{parent,target}={}){
 const messages=[];
 for(const file of files){
  const cues=parseCues(await file.text());
  if(!cues.length){messages.push(file.name+'：字幕を読み取れませんでした。');continue;}
  const all=await db.all(),media=all.filter(x=>x.type==='video'||x.type==='audio');
  const match=target?media.find(x=>x.id===target):media.find(x=>x.parent===parent&&baseName(x.name)===baseName(file.name))||media.find(x=>baseName(x.name)===baseName(file.name));
  if(!match){messages.push(file.name+'：同じ名前の動画・音声が見つかりません。先に動画を保存するか、動画の「⋯」から読み込んでください。');continue;}
  await db.put({...match,subtitles:cues,subtitleDraft:undefined,subtitleAhead:undefined});if(item?.id===match.id)item={...item,subtitles:cues};
  messages.push(match.name+' に字幕をつけました（'+cues.length+'行）。');
 }
 items=await db.all();render();notice(messages.join(' '));
}
document.fonts?.load('20px Yomogi','あ').catch(()=>{});// ready before the first caption
const hasSubtitles=()=>!!item&&(!!item.subtitles?.length||job.id===item.id);
// Saved lines are shown this many seconds before their time, so that they are up just before the
// voice (the model's times run a little late, and reading takes a moment). Set in アプリ情報.
const EARLY_KEY='mytube-caption-early',EARLY=.7;
let captionEarly=Number(localStorage.getItem(EARLY_KEY)??EARLY);if(!(captionEarly>=0&&captionEarly<=2))captionEarly=EARLY;
const showEarly=()=>{$('caption-early').value=captionEarly;$('caption-early-value').textContent=captionEarly.toFixed(1)+'秒';};
$('caption-early').oninput=()=>{captionEarly=Number($('caption-early').value);localStorage.setItem(EARLY_KEY,captionEarly);showEarly();};
showEarly();
function fileCaption(){
 if(!cc)return '';const making=job.id===item.id,t=media.currentTime||0;
 if(making&&t>job.until)return '（ここの字幕はまだ作成中です）';return lineAt(making?job.cues:item.subtitles,t);
}
async function withKana(cues){
 if(cues.every(c=>c.h))return cues;const control=new AbortController();
 try{return (await subtitleWorker(control.signal).ask({type:'kana',cues})).cues;}catch{return cues;}finally{control.abort();}
}
// Subtitles saved without hiragana get it when they are first shown.
async function upgradeSubtitles(x){
 if(!live.on||!x?.subtitles?.length||x.subtitles.every(c=>c.h))return;
 const old=x.subtitles,cues=await withKana(old);if(!cues.every(c=>c.h))return;
 await db.patch(x.id,y=>y.subtitles?.length===old.length&&y.subtitles[0].s===old[0].s?{...y,subtitles:cues}:y);
 if(item?.id===x.id&&item.subtitles===old)item={...item,subtitles:cues};
}
function lineAt(c,t){
 let lo=0,hi=c.length-1,f=-1;
 while(lo<=hi){const mid=(lo+hi)>>1;if(c[mid].s<=t+captionEarly){f=mid;lo=mid+1;}else hi=mid-1;}
 return f>=0&&t<c[f].e?c[f]:'';
}
// --- 字幕を作る: the same model as live captions reads the whole saved file ahead of playback, so
// each line can be shown the moment it is said. Lines can be watched while the rest is being
// made. Progress is stored with the item, so work continues where it stopped if the app closes.
const job={id:null,queue:[],cues:[],until:0,abort:null};
const jobStatus=(text,running=true)=>{$('subtitle-job').hidden=false;$('subtitle-job-text').textContent=text;$('subtitle-job-stop').textContent=running?'中止':'閉じる';};
$('subtitle-job-stop').onclick=()=>{if(job.id)cancelSubtitles(job.id);else $('subtitle-job').hidden=true;};
function makeSubtitles(id){
 if(job.id===id||job.queue.includes(id))return;job.queue.push(id);
 live.on=true;localStorage.setItem('mytube-live-captions','1');setLiveButton();// so the result shows
 if(!job.id)runSubtitleJobs();
}
function cancelSubtitles(id){job.queue=job.queue.filter(x=>x!==id);if(job.id===id)job.abort.abort(new DOMException('','AbortError'));}
function subtitleWorker(signal){
 const w=new Worker(new URL('./transcribe-worker.js?v=3.19.0',import.meta.url),{type:'module'});let waiting;
 const fail=e=>{waiting?.reject(e);waiting=null;};
 signal.addEventListener('abort',()=>{w.terminate();fail(signal.reason);});
 w.onerror=()=>fail(Error('AIを準備できませんでした。通信状態を確認してください。'));
 return {end:()=>w.terminate(),send:m=>w.postMessage(m),ask:(m,onLoad)=>new Promise((resolve,reject)=>{
  if(signal.aborted){reject(signal.reason);return;}
  waiting={resolve,reject};w.onmessage=({data})=>{if(data.type==='load')onLoad?.(data);else if(data.type==='error')fail(Error(data.message));else{waiting=null;resolve(data);}};
  w.postMessage(m,m.pcm?[m.pcm.buffer]:[]);})};
}
async function runSubtitleJobs(){
 let lock,worker;const messages=[];
 // The screen going to sleep would pause the work.
 const awake=async()=>{if(job.id&&document.visibilityState==='visible')try{lock=await navigator.wakeLock?.request('screen');}catch{}};
 document.addEventListener('visibilitychange',awake);
 while(job.queue.length){
  const id=job.queue.shift(),{signal}=job.abort=new AbortController();let name='';
  try{
   const x=(await db.all()).find(y=>y.id===id);if(!x)continue;name=x.name;
   const draft=x.subtitleDraft;Object.assign(job,{id,cues:draft?.cues||[],until:draft?.until||0});
   stopAheadWorker();stopLiveWorker();resetLiveBuffer();live.status='';// one copy of the model at a time
   await awake();jobStatus(name+' の字幕：準備中…');
   if(!worker||worker.signal.aborted){worker=subtitleWorker(signal);worker.signal=signal;
    await worker.ask({type:'init'},d=>jobStatus('AIを準備中'+(d.downloading?' '+Math.floor(d.loaded/d.total*100)+'%（初回のみ '+size(d.total)+' をダウンロード）':'…')));}
   worker.send({type:'words',words:captionWords()});
   let first=true,began,base,held;
   const step=async(p,last)=>{
    const {cues,until}=await worker.ask({type:'file',pcm:p.pcm,rate:p.rate,start:p.start,first,last});first=false;
    job.cues.push(...cues);job.until=last?Infinity:until;if(last)return;
    if(!await db.patch(id,y=>({...y,subtitleDraft:{until,cues:job.cues}})))throw signal.reason||new DOMException('','AbortError');
    began??=performance.now();base??=p.progress;
    const left=p.progress>base?(performance.now()-began)/1000/(p.progress-base)*(1-p.progress):0;
    jobStatus(`${name} の字幕を作成中 ${Math.floor(p.progress*100)}%${left?'（あと約'+(left<60?Math.ceil(left/10)*10+'秒':Math.ceil(left/60)+'分')+'）':''}${job.queue.length?' 順番待ち'+job.queue.length+'件':''}　画面をつけたままにしてください`);
   };
   for await(const p of audioPieces(localMediaURL(x),x.size,{from:job.until,signal})){if(held)await step(held,false);held=p;}
   if(held)await step(held,true);
   const cues=await withKana(job.cues);
   if(!await db.patch(id,({subtitleDraft,subtitleAhead,...y})=>cues.length?{...y,subtitles:cues}:y))continue;
   if(item?.id===id&&cues.length)item={...item,subtitles:cues};
   messages.push(cues.length?`${name}：字幕ができました（${cues.length}行）。`:`${name}：声が見つかりませんでした。`);
  }catch(e){
   if(signal.aborted||e?.name==='AbortError')messages.push(name+'：中止しました（続きから作れます）。');
   else messages.push(name+'：字幕を作れませんでした。'+(e?.message||e));
   worker?.end();worker=null;
  }finally{
   job.id=null;job.cues=[];job.until=0;
   items=await db.all().catch(()=>items);
  }
 }
 document.removeEventListener('visibilitychange',awake);lock?.release?.().catch(()=>{});worker?.end();
 if(messages.length)jobStatus(messages.join(' '),false);else $('subtitle-job').hidden=true;
 live.status='';if(item){startAhead();if(!media.paused)ensureLive();}
}
let subtitleTarget=null;
$('subtitle-file').onchange=e=>{const f=e.target.files[0];if(f&&subtitleTarget)attachSubtitles([f],{target:subtitleTarget}).catch(error);};
$('import-retry').onclick=()=>importFiles(retryFiles,retryParent).catch(error);
$('protect').onclick=async()=>{try{const granted=await navigator.storage?.persist?.();$('storage-info').textContent=granted?'保存保護が許可されました。Webサイトデータの手動削除は防げません。':'この環境では保存保護が許可されませんでした。元ファイルは別にも保管してください。';}catch(e){error(e);}};
window.addEventListener('beforeunload',e=>{if(busy){e.preventDefault();e.returnValue='';}});
// --- Live captions (only for files whose sound cannot be read ahead; see 先読み字幕 below) ---
// The audio that is playing is tapped from Web Audio and streamed
// to transcribe-worker.js, which finds each utterance and transcribes it on this device
// (ReazonSpeech). Words appear as they are said; when the speaker pauses the line is finished
// and moves up. Nothing is saved.
const LIVE_BATCH=0.1,LIVE_LOADING='mytube-live-loading';
// If the page was reloaded while the model was loading (Safari ran out of memory), do not
// start loading again on the next play: turn captions off and say why.
const liveCrashed=localStorage.getItem(LIVE_LOADING)==='1';
if(liveCrashed){localStorage.removeItem(LIVE_LOADING);localStorage.setItem('mytube-live-captions','0');}
const live={on:localStorage.getItem('mytube-live-captions')==='1',worker:null,ready:false,generation:0,
 batch:[],batchLength:0,rate:48000,partial:'',done:'',doneUntil:0,status:'',capture:null};
function setLiveButton(){cc=live.on;$('cc').classList.toggle('on',live.on);$('cc').setAttribute('aria-pressed',String(live.on));$('cc').setAttribute('aria-label',live.on?'自動字幕をオフにする':'自動字幕をオンにする');$('cc').title=live.on?'自動字幕：オン':'自動字幕：オフ';}
setLiveButton();
function resetLiveBuffer(){live.generation++;live.batch=[];live.batchLength=0;live.partial='';live.done='';live.doneUntil=0;live.worker?.postMessage({type:'reset',gen:live.generation});}
function liveCaption(){
 if(!live.on)return '';if(live.status)return live.status;
 const lines=[];if(live.done&&performance.now()<live.doneUntil)lines.push(live.done);if(live.partial)lines.push(live.partial);
 return lines.map(s=>s.length>48?'…'+s.slice(-47):s).join('\n');
}
async function setupCapture(){
 graph();if(!ac)throw Error('このブラウザでは自動字幕を使えません。');
 if(live.capture)return;
 if(!ac.audioWorklet)throw Error('このブラウザでは自動字幕を使えません。');
 const code="class C extends AudioWorkletProcessor{process(inputs){const ch=inputs[0];if(ch&&ch.length&&ch[0].length){const n=ch[0].length,m=new Float32Array(n);for(const c of ch)for(let k=0;k<n;k++)m[k]+=c[k]/ch.length;this.port.postMessage(m,[m.buffer]);}return true;}}registerProcessor('mytube-capture',C);";
 const url=URL.createObjectURL(new Blob([code],{type:'text/javascript'}));
 try{await ac.audioWorklet.addModule(url);}finally{URL.revokeObjectURL(url);}
 const node=new AudioWorkletNode(ac,'mytube-capture'),silent=ac.createGain();silent.gain.value=0;node.connect(silent);silent.connect(ac.destination);
 audioSource.connect(node);videoSource.connect(node);node.port.onmessage=e=>onLiveFrame(e.data);
 live.rate=ac.sampleRate;live.capture=node;
}
function liveWorker(){
 if(live.worker)return live.worker;
 const w=new Worker(new URL('./transcribe-worker.js?v=3.19.0',import.meta.url),{type:'module'});
 w.onerror=()=>{localStorage.removeItem(LIVE_LOADING);stopLiveWorker();live.status='自動字幕を準備できませんでした。通信状態を確認して、字幕ボタンを押し直してください。';};
 w.onmessage=({data})=>{
  if(data.type==='load')live.status='自動字幕を準備中'+(data.downloading?' '+Math.floor(data.loaded/data.total*100)+'%（初回のみ '+size(data.total)+' をダウンロード）':'…');
  else if(data.type==='ready'){localStorage.removeItem(LIVE_LOADING);live.ready=true;live.status='';w.postMessage({type:'reset',gen:live.generation});sendCaptionWords();}
  else if(data.type==='text'&&data.gen===live.generation){
   if(data.final){if(data.text){live.done=applyRules(fixes,data.text).h;live.doneUntil=performance.now()+5000;}live.partial='';}
   else live.partial=applyRules(fixes,data.text).h;
  }
  else if(data.type==='error'&&!live.ready){localStorage.removeItem(LIVE_LOADING);stopLiveWorker();live.status='自動字幕を準備できませんでした：'+data.message;}
 };
 live.worker=w;return w;
}
function stopLiveWorker(){live.worker?.terminate();live.worker=null;live.ready=false;}
function onLiveFrame(frame){
 if(!live.on||!live.ready||!item||hasSubtitles()||media.paused||media.seeking||gesture?.active)return;
 live.batch.push(frame);live.batchLength+=frame.length;
 if(live.batchLength<live.rate*LIVE_BATCH)return;
 const pcm=new Float32Array(live.batchLength);let offset=0;for(const c of live.batch){pcm.set(c,offset);offset+=c.length;}
 live.batch=[];live.batchLength=0;
 live.worker.postMessage({type:'audio',gen:live.generation,rate:live.rate,pcm},[pcm.buffer]);
}
// Called from a tap (button or play), so Web Audio may start here.
async function ensureLive(){
 if(!live.on||hasSubtitles()||ahead.failed!==item?.id)return;// saved subtitles are shown instead
 if(job.id){live.status='ほかの動画の字幕を作成中のため、自動字幕はお休み中です';return;}
 try{await setupCapture();await ac.resume();}catch(e){live.status=e.message||'自動字幕を開始できませんでした。';return;}
 if(!live.worker){live.status='自動字幕を準備中…';localStorage.setItem(LIVE_LOADING,'1');liveWorker().postMessage({type:'init'});}
}
function startLive(){live.on=true;localStorage.setItem('mytube-live-captions','1');setLiveButton();resetLiveBuffer();live.status='';ahead.failed=null;startAhead();ensureLive();}
function stopLive(){stopAheadWorker();live.on=false;localStorage.setItem('mytube-live-captions','0');setLiveButton();resetLiveBuffer();live.status='';stopLiveWorker();}
$('cc').onclick=()=>{live.on?stopLive():startLive();};
// Words to prefer in captions (アプリ情報), one per line; kept on this device only.
const captionWords=()=>(localStorage.getItem('mytube-caption-words')||'').split(String.fromCharCode(10)).map(w=>w.trim()).filter(Boolean);
function sendCaptionWords(){ahead.worker?.send({type:'words',words:captionWords()});live.worker?.postMessage({type:'words',words:captionWords()});}
$('caption-words').value=captionWords().join('\n');
$('caption-words').oninput=()=>{localStorage.setItem('mytube-caption-words',$('caption-words').value);sendCaptionWords();};
for(const m of [audio,video])for(const e of ['seeking','pause','emptied'])m.addEventListener(e,()=>{if(m===media)resetLiveBuffer();});
// --- 先読み字幕: with the 字幕 button on, the open file is read ahead of where it is playing, so
// whole lines are ready before they are said and nothing is rewritten on screen. It starts when
// the file is opened, keeps AHEAD s in front, and starts again from wherever the user seeks to.
// Lines are saved with the item (ranges: the stretches already read), so they are read once.
const AHEAD=180;
const ahead={id:null,cues:[],ranges:[],worker:null,status:'',failed:null,running:false,wake:null,dirty:false,saved:0};
const covered=t=>ahead.ranges.find(([a,b])=>t>=a-.05&&t<b);
function aheadCaption(){
 if(!live.on)return '';if(ahead.status)return ahead.status;
 return ahead.id===item?.id?lineAt(ahead.cues,media.currentTime||0):'';
}
function stopAheadWorker(){ahead.worker?.stop();ahead.worker=null;ahead.status='';ahead.wake?.();}
async function aheadWorker(){
 if(ahead.worker)return ahead.worker.ready;
 const control=new AbortController(),w=ahead.worker=subtitleWorker(control.signal);w.stop=()=>control.abort(new DOMException('','AbortError'));
 ahead.status='字幕を準備中…';localStorage.setItem(LIVE_LOADING,'1');
 w.ready=(async()=>{
  try{await w.ask({type:'init'},d=>{if(ahead.worker===w)ahead.status='字幕を準備中'+(d.downloading?' '+Math.floor(d.loaded/d.total*100)+'%（初回のみ '+size(d.total)+' をダウンロード）':'…');});}
  finally{localStorage.removeItem(LIVE_LOADING);if(ahead.worker===w)ahead.status='';}
  w.send({type:'words',words:captionWords()});return w;
 })();
 return w.ready;
}
// The lines found for [from,until): they replace what was there.
function addAhead(from,until,cues){
 const inside=c=>c.s>=from&&c.s<until;
 ahead.cues=[...ahead.cues.filter(c=>!inside(c)),...cues].sort((p,q)=>p.s-q.s);
 const merged=[];for(const [a,b] of [...ahead.ranges,[from,until]].sort((p,q)=>p[0]-q[0])){const l=merged.at(-1);if(l&&a<=l[1]+.05)l[1]=Math.max(l[1],b);else merged.push([a,b]);}
 ahead.ranges=merged;ahead.dirty=true;
}
async function saveAhead(){
 if(!ahead.dirty||!ahead.id)return;ahead.dirty=false;ahead.saved=performance.now();
 const {id,cues,ranges}=ahead,done=ranges.length===1&&ranges[0][0]<.5&&ranges[0][1]===Infinity&&cues.length>0;
 await db.patch(id,y=>{if(y.subtitles?.length)return y;const {subtitleAhead,...rest}=y;return done?{...rest,subtitles:cues,subtitleDraft:undefined}:{...rest,subtitleAhead:{v:3,cues,ranges}};});
}
const aheadPause=ms=>new Promise(r=>{const t=setTimeout(r,ms);ahead.wake=()=>{clearTimeout(t);r();};});
function startAhead(){upgradeSubtitles(item).catch(()=>{});ahead.wake?.();if(!ahead.running)runAhead().catch(()=>{});}
async function runAhead(){
 ahead.running=true;const wanted=()=>live.on&&!!item&&!hasSubtitles()&&!job.id&&ahead.failed!==item.id;
 try{
  while(wanted()){
   const x=item;let read=false;
   try{
    if(ahead.id!==x.id){
     await saveAhead();const saved=(await db.all()).find(y=>y.id===x.id);if(item?.id!==x.id)continue;
     if(saved?.subtitles?.length){item={...item,subtitles:saved.subtitles};upgradeSubtitles(item);continue;}
     // Older versions missed soft voices, so what they read is read again.
    const kept=saved?.subtitleAhead?.v===3?saved.subtitleAhead:{cues:[],ranges:[]};
    Object.assign(ahead,{id:x.id,cues:kept.cues,ranges:kept.ranges,dirty:false});
    }
    const now=()=>media.currentTime||0,at=covered(now()),same=()=>wanted()&&item.id===x.id;
    if(at&&(at[1]===Infinity||at[1]-now()>AHEAD)){await saveAhead();await aheadPause(1000);continue;}
    const w=await aheadWorker();if(!same())continue;
    // After a seek, start a moment before, so a word being said is not cut in half.
    let from=at?at[1]:now()<3?0:now()-1,until=from,first=true,ended=true;
    const step=async(p,last)=>{
     const r=await w.ask({type:'file',pcm:p.pcm,rate:p.rate,start:p.start,first,last});
     first=false;if(ahead.id!==x.id)return;
     const before=until;until=last?Infinity:Math.max(until,r.until);if(until>before)addAhead(before,until,r.cues);
    };
    let end=null;
    for await(const p of audioPieces(localMediaURL(x),x.size,{from,seconds:()=>first?7:until-now()>30?30:8})){
     read=true;await step(p,false);end=p;if(performance.now()-ahead.saved>10000)await saveAhead();
     while(same()&&covered(now())&&until-now()>AHEAD){await saveAhead();await aheadPause(1000);}
     // Stop when the user has gone elsewhere, or this stretch has reached one already read.
     const here=covered(now());
     if(!same()||covered(until)||(here?here[1]<until-.1:now()<from-.5||now()>until+10)){ended=false;break;}
    }
    if(ended&&same()&&end)await step({pcm:new Float32Array(0),rate:end.rate,start:end.end},true);
    else if(ended&&same()&&!end)addAhead(from,Infinity,[]);
   }catch(e){
    if(e?.name==='AbortError'){await aheadPause(200);continue;}
    if(!wanted()||item.id!==x.id)continue;
    if(e?.message?.includes('音声が入っていません')){addAhead(0,Infinity,[]);continue;}
    // Sound that cannot be read from the file: fall back to listening while it plays.
    stopAheadWorker();ahead.failed=x.id;if(!read&&!media.paused)ensureLive();else if(read)live.status='字幕を作れませんでした：'+(e?.message||e);
   }
  }
 }finally{ahead.running=false;await saveAhead().catch(()=>{});}
}
// Closing the page while the model loads is not a crash.
window.addEventListener('pagehide',()=>localStorage.removeItem(LIVE_LOADING));
for(const m of [audio,video])m.addEventListener('seeking',()=>{if(m===media)ahead.wake?.();});
// The model and library are the only space captions use; アプリ情報 shows and deletes them.
const AI_CACHES=['transformers-cache','mytube-ai-v1'];
async function aiDataSize(){
 let bytes=0;if(!window.caches)return 0;
 for(const name of AI_CACHES){if(!(await caches.has(name)))continue;const cache=await caches.open(name);for(const request of await cache.keys()){const response=await cache.match(request);const length=Number(response?.headers.get('content-length'));bytes+=length>0?length:(await response.blob()).size;}}
 return bytes;
}
async function showAiData(){
 $('ai-delete').disabled=true;$('ai-info').textContent='自動字幕のAIデータ：確認中…';
 try{const bytes=await aiDataSize();$('ai-info').textContent='自動字幕のAIデータ：'+(bytes?size(bytes):'なし')+'（字幕の文字は1本数KB〜数十KBで、別に保存します）';$('ai-delete').disabled=!bytes;}
 catch{$('ai-info').textContent='自動字幕のAIデータの容量を確認できません。';$('ai-delete').disabled=false;}
}
$('ai-delete').onclick=async()=>{
 if(!confirm('自動字幕のAIデータを削除しますか？次に字幕ボタンを押したときに、もう一度ダウンロードします。'))return;
 if(live.on)stopLive();job.queue=[];if(job.id)cancelSubtitles(job.id);
 for(const name of AI_CACHES)await caches.delete(name);
 await showAiData();
};
let thumbnailTarget=null,thumbWorker=false;
$('artbtn').onclick=()=>{if(item?.type!=='audio')return;thumbnailTarget=item.id;$('thumbnail-file').value='';$('thumbnail-file').click();};
const thumbQueue=new Set(),attemptedThumbs=new Set();
function updateThumbTiles(){for(const card of document.querySelectorAll('[data-item-id]')){const entry=items.find(x=>x.id===card.dataset.itemId),art=card.querySelector('.thumb');if(!entry?.thumb||!art)continue;let img=art.querySelector('img');if(!img){img=document.createElement('img');img.alt='';art.replaceChildren(img);}if(img.getAttribute('src')!==entry.thumb)img.src=entry.thumb;}}
async function reloadThumbMetadata(){items=await db.all();if(item){const x=items.find(x=>x.id===item.id);if(x){item.thumb=x.thumb;item.thumbSource=x.thumbSource;}}syncAudioArtwork();updateThumbTiles();}
function scheduleThumbs(){for(const x of items)if(x.type==='video'&&!x.pending&&!x.thumb&&!attemptedThumbs.has(x.id))thumbQueue.add(x.id);runThumbQueue();}
async function runThumbQueue(){
 if(thumbWorker||!thumbQueue.size||!navigator.serviceWorker?.controller)return;thumbWorker=true;
 try{while(thumbQueue.size){
  if(busy||item||libraryDrag?.active()){setTimeout(runThumbQueue,1500);break;}
  const id=thumbQueue.values().next().value;thumbQueue.delete(id);attemptedThumbs.add(id);
  const x=(await db.all()).find(x=>x.id===id);if(!x||x.thumb||x.pending)continue;
  const image=await videoThumbnail(localMediaURL(x));if(image){await db.setThumbnail(id,image,'auto');await reloadThumbMetadata();}
 }}catch(e){console.warn('Thumbnail preparation failed',e);}finally{thumbWorker=false;}
}
async function regenerateThumb(x){const body=actions('サムネイルを作成中…');body.textContent='動画から画像を取得しています。';const image=await videoThumbnail(localMediaURL(x));if(!image)throw Error('動画から画像を取得できませんでした。「サムネイルを変更」から画像を選べます。');await db.setThumbnail(x.id,image,'auto',true);await reloadThumbMetadata();$('actions').close();}
$('thumbnail-file').onchange=async e=>{const file=e.target.files[0],id=thumbnailTarget;if(!file||!id)return;try{const image=await imageThumbnail(file);await db.setThumbnail(id,image,'custom');await reloadThumbMetadata();$('actions').close();}catch(e){error(e);}};
video.addEventListener('loadeddata',()=>{if(!item||item.type!=='video'||item.thumb)return;const id=item.id;try{const c=document.createElement('canvas');c.width=480;c.height=Math.max(1,Math.round(480*video.videoHeight/video.videoWidth));c.getContext('2d').drawImage(video,0,0,c.width,c.height);db.setThumbnail(id,c.toDataURL('image/jpeg',.8),'auto').then(reloadThumbMetadata).catch(()=>{});}catch{}});
libraryDrag=enableLibraryDrag({
 items:()=>items,page:()=>typeof page==='string'?page:page.parent,
 blocked:()=>selecting||busy||navigating||typeof page!=='string'||$('actions').open||$('about').open,
 prepare:()=>{resetSwipe();clearTimeout(tapTimer);},
 suppress:()=>{suppressClickUntil=Date.now()+650;},
 navigate:async(target,backward)=>{
  if(navigating)return;
  await animatePage(backward?'back':'forward',()=>{
   page=target;const path=target==='home'?[]:ancestors(items,target);stack=target==='home'?[]:['home',...path.slice(0,-1).map(x=>x.id)];render();
  });
 },
 drop:async(id,target)=>{
  await markQueue;const latest=await db.all(),updated=validateDrop(latest,id,target);
  if(updated)await db.put(updated);items=await db.all();render();
  if(updated){$('import-status').hidden=false;$('import-status').textContent='「'+updated.name+'」を「'+items.find(x=>x.id===target).name+'」へ移動しました。';}
 },error:e=>{$('import-status').hidden=false;$('import-status').textContent=e.message||'移動できませんでした。';}
});
try{
 await db.openDB();items=await db.all();render();
 if('serviceWorker' in navigator){navigator.serviceWorker.addEventListener('controllerchange',()=>{scheduleThumbs();if(item&&media.error){media.load();notice('再生の準備ができました。再生ボタンを押してください。');}});navigator.serviceWorker.register('./sw.js').then(()=>navigator.serviceWorker.ready).then(()=>{offlineReady=true;scheduleThumbs();}).catch(()=>{$('import-status').hidden=false;$('import-status').textContent='オフラインの準備に失敗しました。オンラインで再読み込みしてください。';});}
}catch(e){$('add').disabled=true;$('new-folder').disabled=true;$('library').textContent='保存データを開けませんでした。Safariの通常モードで開いてください。'+e.message;}
