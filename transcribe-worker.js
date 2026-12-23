// Live captions engine, run on the CPU with onnxruntime-web. The page streams the playing
// audio here; Silero VAD (silero_vad.onnx, MIT) finds where each utterance starts and ends,
// and ReazonSpeech (Japanese k2 zipformer transducer, int8, Apache-2.0) writes what is said.
// The utterance being spoken is re-recognised every 0.4 s so words appear as they are said.
// Cutting at real pauses, with a little audio before the onset and silence around each piece,
// matters a lot: the model drops words at the edges of what it is given and when several
// sentences are run together. Audio never leaves the device; the models are downloaded once
// into the app's cache (アプリ情報 can delete them).
import * as ort from 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort.wasm.min.mjs';
import {markQuestions,withQuestion} from './questions.js?v=3.18.2';
import {loadKana,readings,toHiragana} from './kana.js?v=3.18.2';
ort.env.wasm.numThreads=1;// GitHub Pages is not cross-origin isolated, so no threads
ort.env.wasm.wasmPaths='https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';

const MODEL_BASE='https://huggingface.co/csukuangfj/reazonspeech-k2-v2/resolve/7ebed8f70b8ef67f656aa08e3084e5885202d0e6/';
const FILES={encoder:'encoder-epoch-99-avg-1.int8.onnx',decoder:'decoder-epoch-99-avg-1.int8.onnx',joiner:'joiner-epoch-99-avg-1.int8.onnx',tokens:'tokens.txt'};
const CACHE='mytube-ai-v1';
const BLANK=0,CONTEXT=2;

// ---- Kaldi-compatible 80-bin log-mel filterbank (16 kHz, 25 ms / 10 ms, povey window,
// preemphasis 0.97, DC removal, no dither, snip_edges=false), as sherpa-onnx computes it.
const SR=16000,FL=400,FS=160,NFFT=512,NB=80,EPS=1.1920928955078125e-7;
const povey=new Float32Array(FL);for(let i=0;i<FL;i++)povey[i]=Math.pow(0.5-0.5*Math.cos(2*Math.PI*i/(FL-1)),0.85);
const melOf=f=>1127*Math.log(1+f/700);
const banks=(()=>{const lo=melOf(20),hi=melOf(SR/2-400),d=(hi-lo)/(NB+1),out=[];
 for(let b=0;b<NB;b++){const l=lo+b*d,c=l+d,r=c+d,w=new Float32Array(NFFT/2);
  for(let i=0;i<NFFT/2;i++){const m=melOf(i*SR/NFFT);if(m>l&&m<r)w[i]=m<=c?(m-l)/(c-l):(r-m)/(r-c);}
  let first=0;while(first<w.length&&!w[first])first++;let last=w.length-1;while(last>first&&!w[last])last--;
  out.push({first,w:w.slice(first,last+1)});}
 return out;})();
const bitrev=new Uint16Array(NFFT),cosT=new Float32Array(NFFT/2),sinT=new Float32Array(NFFT/2);
for(let i=0,bits=Math.log2(NFFT);i<NFFT;i++){let r=0;for(let b=0;b<bits;b++)r|=((i>>b)&1)<<(bits-1-b);bitrev[i]=r;}
for(let i=0;i<NFFT/2;i++){cosT[i]=Math.cos(2*Math.PI*i/NFFT);sinT[i]=-Math.sin(2*Math.PI*i/NFFT);}
function fft(re,im){
 for(let i=0;i<NFFT;i++){const j=bitrev[i];if(j>i){let t=re[i];re[i]=re[j];re[j]=t;t=im[i];im[i]=im[j];im[j]=t;}}
 for(let size=2;size<=NFFT;size<<=1){const half=size>>1,step=NFFT/size;
  for(let s=0;s<NFFT;s+=size)for(let k=0;k<half;k++){const c=cosT[k*step],n=sinT[k*step],a=s+k,b=a+half;
   const tr=re[b]*c-im[b]*n,ti=re[b]*n+im[b]*c;re[b]=re[a]-tr;im[b]=im[a]-ti;re[a]+=tr;im[a]+=ti;}}
}
function fbank(samples){
 const N=samples.length,frames=Math.floor((N+FS/2)/FS),out=new Float32Array(frames*NB);
 const re=new Float32Array(NFFT),im=new Float32Array(NFFT),power=new Float32Array(NFFT/2);
 for(let f=0;f<frames;f++){
  const start=f*FS+FS/2-FL/2;let mean=0;
  for(let i=0;i<FL;i++){let s=start+i;if(s<0)s=-s-1;else if(s>=N)s=2*N-1-s;re[i]=samples[Math.max(0,Math.min(N-1,s))];mean+=re[i];}
  mean/=FL;for(let i=0;i<FL;i++)re[i]-=mean;
  for(let i=FL-1;i>0;i--)re[i]-=0.97*re[i-1];re[0]-=0.97*re[0];
  for(let i=0;i<FL;i++)re[i]*=povey[i];
  re.fill(0,FL);im.fill(0);fft(re,im);
  for(let k=0;k<NFFT/2;k++)power[k]=re[k]*re[k]+im[k]*im[k];
  for(let b=0;b<NB;b++){const {first,w}=banks[b];let e=0;for(let k=0;k<w.length;k++)e+=w[k]*power[first+k];out[f*NB+b]=Math.log(Math.max(e,EPS));}
 }
 return {data:out,frames};
}

// ---- Model download (with progress, cached) and sessions
async function fetchCached(url,onBytes){
 const cache=await caches.open(CACHE);
 const hit=await cache.match(url);if(hit){const b=await hit.arrayBuffer();onBytes(b.byteLength,b.byteLength);return b;}
 const res=await fetch(url);downloading=true;if(!res.ok)throw Error('AIのデータをダウンロードできませんでした（'+res.status+'）。');
 const total=Number(res.headers.get('content-length'))||0,reader=res.body.getReader(),parts=[];let got=0;
 for(;;){const {done,value}=await reader.read();if(done)break;parts.push(value);got+=value.length;onBytes(got,total||got);}
 const blob=new Blob(parts);parts.length=0;
 await cache.put(url,new Response(blob,{headers:{'content-length':String(blob.size)}}));
 return blob.arrayBuffer();
}
const VAD_URL=new URL('./silero_vad.onnx',import.meta.url).href;
let model=null,downloading=false;
const kanaDictionary=()=>loadKana(new URL('./kana.bin?v=1',import.meta.url).href,url=>fetchCached(url,()=>{}));
async function load(){
 const sizes={vad:643854,encoder:154670139,decoder:2959337,joiner:2696970,tokens:45754},got={};
 const report=()=>{let loaded=0,total=0;for(const k in sizes){loaded+=got[k]||0;total+=sizes[k];}self.postMessage({type:'load',loaded,total,downloading});};
 const opts={executionProviders:['wasm'],graphOptimizationLevel:'all'};
 const tokensText=new TextDecoder().decode(await fetchCached(MODEL_BASE+FILES.tokens,(n)=>{got.tokens=n;report();}));
 const tokens=[];for(const line of tokensText.split('\n')){const m=line.match(/^(.*)[\t ](\d+)$/);if(m)tokens[Number(m[2])]=m[1];}
 // One model at a time keeps the peak memory down on iPad.
 const vad=await ort.InferenceSession.create(new Uint8Array(await fetchCached(VAD_URL,(n)=>{got.vad=n;report();})),opts);
 const decoder=await ort.InferenceSession.create(new Uint8Array(await fetchCached(MODEL_BASE+FILES.decoder,(n)=>{got.decoder=n;report();})),opts);
 const joiner=await ort.InferenceSession.create(new Uint8Array(await fetchCached(MODEL_BASE+FILES.joiner,(n)=>{got.joiner=n;report();})),opts);
 let encoderBytes=await fetchCached(MODEL_BASE+FILES.encoder,(n)=>{got.encoder=n;report();});
 const encoder=await ort.InferenceSession.create(new Uint8Array(encoderBytes),opts);encoderBytes=null;
 const ids=new Map(tokens.map((t,i)=>[t,i]));
 await kanaDictionary().catch(()=>{});// without it, lines keep their kanji
 return {vad,encoder,decoder,joiner,tokens,ids};
}

// ---- Greedy transducer search
const PAD=new Float32Array(SR*0.3);// silence around each piece: the model keeps its edge words
async function decoderOut(m,context){return (await m.decoder.run({y:new ort.Tensor('int64',BigInt64Array.from(context.map(BigInt)),[1,CONTEXT])})).decoder_out;}
// hold: leave out what was said in the last `hold` seconds. Until a word is finished (and a
// little after) the model often guesses it, so the line being spoken waits for it.
async function recognize(m,speech,hold=0,finished=false){const chars=await recognizeTimed(m,speech,hold);return toHiragana((finished?markQuestions(chars,speech):chars).map(x=>x.text).join(''));}
// Onomatopoeia (a repeated pair of kana, こしこし, ゴシゴシ, こシこシ) is written in hiragana.
const repeatsInHiragana=t=>t.replace(/([ぁ-ゖァ-ヶ]{2})\1+/g,s=>[...s].map(hira).join(''));
// The characters, with the time (s, from the start of `speech`) each was heard.
async function recognizeTimed(m,speech,hold=0){
 if(speech.length<SR*0.3)return [];
 const samples=new Float32Array(speech.length+2*PAD.length);samples.set(speech,PAD.length);
 const feats=fbank(samples);
 const enc=await m.encoder.run({x:new ort.Tensor('float32',feats.data,[1,feats.frames,NB]),x_lens:new ort.Tensor('int64',BigInt64Array.from([BigInt(feats.frames)]),[1])});
 const out=enc.encoder_out,T=Number(enc.encoder_out_lens.data[0]),D=out.dims[2],data=out.data;
 const context=new Array(CONTEXT).fill(BLANK),hyp=[];let dec=await decoderOut(m,context);
 const last=hold?(PAD.length+speech.length-hold*SR)*T/samples.length:Infinity;
 for(let t=0;t<T&&t<=last;t++){
  const frame=new ort.Tensor('float32',data.subarray(t*D,(t+1)*D),[1,D]);
  const logit=(await m.joiner.run({encoder_out:frame,decoder_out:dec})).logit.data;
  if(HOT.length&&hyp.length)pushNext(m,hyp,logit);
  let best=0;for(let k=1;k<logit.length;k++)if(logit[k]>logit[best])best=k;
  if(best!==BLANK){
   if(!/^<.*>$/.test(m.tokens[best]??'<>'))hyp.push({id:best,t,top:HOT.length?topScores(logit):null});
   context.shift();context.push(best);dec=await decoderOut(m,context);
  }
 }
 return preferWords(m,hyp).map((text,i)=>({text,time:(hyp[i].t*samples.length/T-PAD.length)/SR}));
}

// ---- Preferred words (entered in アプリ情報), e.g. こしこし.
// 1. While one is being said (what was just written matches its start, or its repeats:
//    こしこしこし…), its next character gets PUSH added to its score. In onomatopoeia
//    "write nothing" is often a close second, so otherwise only one character may appear.
// 2. Where the model wrote something close (up to half the characters different, e.g.
//    ゴシゴシ or カシカシ for こしこし) and each preferred character was within MARGIN of
//    the top choice at that moment, the preferred word is written, in the form entered.
// It never adds or removes characters after the fact, and a word the model clearly heard
// otherwise stays as heard (an onomatopoeia list changed nothing in ordinary speech in tests).
// Hiragana/katakana and ゛゜ do not matter when comparing sounds.
const MARGIN=8,PUSH=4,TOP=8;let HOT=[],HOT_CYCLES=[];
const kata=c=>{const k=c.codePointAt(0);return k>=0x3041&&k<=0x3096?String.fromCodePoint(k+0x60):c;};
const hira=c=>{const k=c.codePointAt(0);return k>=0x30a1&&k<=0x30f6?String.fromCodePoint(k-0x60):c;};
const sound=c=>kata(c).normalize('NFD')[0];
function setWords(words){
 HOT=words.map(w=>String(w).trim()).filter(w=>w&&w.length<=20).slice(0,200);
 HOT_CYCLES=HOT.map(w=>{const chars=[...w,...w,...w];return {chars,sounds:chars.map(sound)};});
}
function pushNext(m,hyp,logit){
 const recent=hyp.slice(-12).map(h=>sound(m.tokens[h.id]));
 for(const {chars,sounds} of HOT_CYCLES){
  for(let k=Math.min(recent.length,sounds.length-1);k>0;k--){
   let match=true;for(let i=0;i<k;i++)if(recent[recent.length-k+i]!==sounds[i]){match=false;break;}
   if(!match)continue;
   const c=chars[k];for(const id of new Set([c,kata(c),hira(c)].map(x=>m.ids.get(x))))if(id!==undefined)logit[id]+=PUSH;
   break;
  }
 }
}
function topScores(logit){
 const top=[];for(let k=1;k<logit.length;k++){const v=logit[k];if(top.length<TOP||v>top[top.length-1][1]){top.push([k,v]);top.sort((a,b)=>b[1]-a[1]);if(top.length>TOP)top.pop();}}
 return top;
}
function preferWords(m,hyp){
 const out=hyp.map(h=>m.tokens[h.id]);
 for(const word of HOT){
  const w=[...word],W=w.map(kata),L=w.length;
  for(let s=0;s+L<=out.length;s++){
   const diff=[];for(let j=0;j<L;j++)if(kata(out[s+j])!==W[j])diff.push(j);
   if(diff.length>Math.max(1,Math.floor(L/2)))continue;
   const close=diff.every(j=>{
    const top=hyp[s+j].top,ids=[w[j],kata(w[j]),hira(w[j])].map(c=>m.ids.get(c));
    const alt=top.find(([id])=>ids.includes(id));return alt&&top[0][1]-alt[1]<=MARGIN;
   });
   if(close)for(let j=0;j<L;j++)out[s+j]=w[j];
  }
 }
 return out;
}

// ---- Streaming resampler to 16 kHz: windowed-sinc low-pass, then linear interpolation.
function makeResampler(rate){
 if(rate===SR)return x=>x;
 const N=63,fc=7600/rate,h=new Float32Array(N);let sum=0;
 for(let i=0;i<N;i++){const k=i-(N-1)/2,w=0.42-0.5*Math.cos(2*Math.PI*i/(N-1))+0.08*Math.cos(4*Math.PI*i/(N-1));h[i]=(k?Math.sin(2*Math.PI*fc*k)/(Math.PI*k):2*fc)*w;sum+=h[i];}
 for(let i=0;i<N;i++)h[i]/=sum;
 const step=rate/SR;let hist=new Float32Array(N-1),filtered=new Float32Array(0),pos=0;
 return x=>{
  const input=new Float32Array(hist.length+x.length);input.set(hist);input.set(x,hist.length);
  const f=new Float32Array(filtered.length+x.length);f.set(filtered);
  for(let n=0;n<x.length;n++){let acc=0;for(let k=0;k<N;k++)acc+=h[k]*input[n+k];f[filtered.length+n]=acc;}
  hist=input.slice(input.length-(N-1));
  const out=[];while(pos+1<f.length){const i=Math.floor(pos),t=pos-i;out.push(f[i]*(1-t)+f[i+1]*t);pos+=step;}
  const used=Math.floor(pos);filtered=f.slice(used);pos-=used;
  return Float32Array.from(out);
 };
}

// ---- Utterances: Silero VAD on 32 ms windows.
const LEVEL=.07,WIN=512,ON=0.3,OFF=0.2,END_SILENCE=0.3,PRE_ROLL=0.3,MAX_UTTERANCE=8,STEP=0.4,HOLD=1;
const S={gen:0,resample:null,rate:0,input:[],inputLength:0,h:null,c:null,speaking:false,windows:[],probs:[],silent:0,ring:[],finals:[],sentWindows:0,busy:false,level:0,partialCost:0};
function resetStream(gen){
 Object.assign(S,{gen,resample:null,rate:0,input:[],inputLength:0,h:new Float32Array(128),c:new Float32Array(128),speaking:false,windows:[],probs:[],silent:0,ring:[],finals:[],sentWindows:0,level:LEVEL,file:false,raw:new Float32Array(0),base:0,count:0,lead:0});
}
resetStream(0);
const join=ws=>{let n=0;for(const w of ws)n+=w.length;const a=new Float32Array(n);n=0;for(const w of ws){a.set(w,n);n+=w.length;}return a;};
async function vadStep(m,w){
 const r=await m.vad.run({x:new ort.Tensor('float32',w,[1,WIN]),h:new ort.Tensor('float32',S.h,[2,1,64]),c:new ort.Tensor('float32',S.c,[2,1,64])});
 return r;
}
// end: how many windows of the stream there were up to the end of ws.
function finish(ws,end){
 S.finals.push({speech:join(ws),start:S.base+(end-ws.length)*WIN/SR,end:S.base+end*WIN/SR,lead:S.lead});
 if(!S.file)while(S.finals.length>2)S.finals.shift();// live: drop old ones if behind
}
async function runVad(m){
 const gen=S.gen;
 while(S.inputLength>=WIN){
  const all=join(S.input),w=all.slice(0,WIN);S.input=[all.subarray(WIN)];S.inputLength-=WIN;
  // Quiet voices are raised to a steady level first: the VAD misses them and the model reads
  // them worse (test stream at 1/100 volume: 19% wrong characters without this, 10% with).
  if(!S.file){// (a file's volume is already evened out)
  let sum=0;for(let i=0;i<WIN;i++)sum+=w[i]*w[i];const rms=Math.sqrt(sum/WIN);
  S.level=rms>S.level?.7*S.level+.3*rms:Math.max(S.level*.99,LEVEL/100);
  const boost=Math.min(100,Math.max(1,LEVEL/S.level));if(boost>1)for(let i=0;i<WIN;i++)w[i]*=boost;
  }
  const r=await vadStep(m,w);if(gen!==S.gen)return;
  S.h=r.new_h.data;S.c=r.new_c.data;const p=r.prob.data[0];S.count++;
  if(!S.speaking){
   S.ring.push(w);if(S.ring.length>Math.ceil(PRE_ROLL*SR/WIN)+1)S.ring.shift();
   if(p>ON){S.speaking=true;S.windows=S.ring;S.probs=S.ring.map(()=>1);S.lead=(S.ring.length-1)*WIN/SR;S.ring=[];S.silent=0;S.sentWindows=0;}
   continue;
  }
  S.windows.push(w);S.probs.push(p);S.silent=p<OFF?S.silent+1:0;
  if(S.silent*WIN/SR>=END_SILENCE){finish(S.windows,S.count);S.speaking=false;S.windows=[];S.probs=[];}
  else if(S.windows.length*WIN/SR>=MAX_UTTERANCE){
   // Too long without a pause: cut at the quietest point of the last 3 s.
   const from=S.windows.length-Math.round(3*SR/WIN);let k=from;for(let i=from;i<S.probs.length-3;i++)if(S.probs[i]<S.probs[k])k=i;
   finish(S.windows.slice(0,k+1),S.count-S.windows.length+k+1);S.lead=0;S.windows=S.windows.slice(k+1);S.probs=S.probs.slice(k+1);S.sentWindows=0;
  }
 }
}
async function pump(){
 if(S.busy||!model)return;S.busy=true;
 try{
  for(;;){
   // Audio that piled up while busy means the device is behind: then only finish lines.
   const gen=S.gen,behind=S.inputLength>SR*0.5;await runVad(model);if(gen!==S.gen)continue;
   const final=S.finals.shift();
   if(final){const text=await recognize(model,final.speech,0,true);if(gen===S.gen)self.postMessage({type:'text',gen,final:true,text});continue;}
   // Re-read the utterance every STEP s, or less often on a slow device (1.5× the time the
   // last reading took), so finished lines are never held up and captions keep up with playback.
   if(!behind&&S.speaking&&(S.windows.length-S.sentWindows)*WIN/SR>=Math.max(STEP,1.5*S.partialCost)){
    S.sentWindows=S.windows.length;const started=performance.now(),text=await recognize(model,join(S.windows),HOLD);S.partialCost=(performance.now()-started)/1000;
    if(gen===S.gen)self.postMessage({type:'text',gen,final:false,text});continue;
   }
   if(S.inputLength<WIN)break;
  }
 }finally{S.busy=false;}
}

// ---- Subtitles for a whole file, made ahead of playback. The page sends the sound in pieces
// ({type:'file',pcm,rate,start,first,last}) and waits for {type:'cues',cues,until} after each:
// the finished lines, and the time before which nothing more will come (work can resume there).
// In a file the volume can be evened out from what comes after each moment as well as before it.
// Live, the level falls slowly after something loud, and soft or whispered lines soon after it are
// missed (nearly all of them, in a test with lines 20-40 dB apart). Here the level is followed
// both forwards and backwards in time and the lower of the two is used, so it is already right
// when the soft line starts, yet stays steady through the pauses inside a line.
const LOOK=3,FALL=.97;// s of sound needed after each moment; how the level falls per window (32 ms)
const follow=(level,rms)=>rms>level?.7*level+.3*rms:Math.max(level*FALL,LEVEL/100);
function evenOut(x,last){
 const all=join([S.raw,x]),total=Math.floor(all.length/WIN),ready=last?total:Math.max(0,total-Math.ceil(LOOK*SR/WIN)),levels=new Float32Array(total);
 const rms=levels.map((_,k)=>{let sum=0;for(let i=k*WIN;i<(k+1)*WIN;i++)sum+=all[i]*all[i];return Math.sqrt(sum/WIN);});
 for(let k=total-1,level=LEVEL/100;k>=0;k--)levels[k]=level=follow(level,rms[k]);
 const out=all.slice(0,ready*WIN);
 for(let k=0;k<ready;k++){S.level=follow(S.level,rms[k]);const boost=Math.max(1,LEVEL/Math.min(S.level,levels[k]));for(let i=k*WIN;i<(k+1)*WIN;i++)out[i]*=boost;}
 S.raw=all.slice(ready*WIN);return out;
}
const MAX_LINE=34,LEAD=.2;// in kana
// A sound repeated for long (こしこしこし…) makes the model write a character or two and then
// nothing, though it reads 1.2 s of the same sound well. So where it wrote nothing for a while,
// that stretch is read again in short pieces, and kept if they are such repeats.
const SILENT=1.3,PIECE=1.2;
const loud=x=>{let s=0;for(let i=0;i<x.length;i++)s+=x[i]*x[i];return Math.sqrt(s/Math.max(1,x.length));};
function repeatIn(text){
 const t=[...text].map(hira).join('').replace(/[^ぁ-ゖー]/g,'');let best=null;
 for(const m of t.matchAll(/(.{2,4}?)\1+|(.)\2{2,}/g))if(!best||m[0].length>best.length)best={unit:m[1]||m[2],length:m[0].length};
 return best&&best.length>=t.length*.5?{unit:best.unit,count:Math.max(1,Math.round(t.length/best.unit.length))}:null;
}
const turns=u=>[...u].map((_,i)=>u.slice(i)+u.slice(0,i));
async function readRepeats(m,speech,chars){
 const total=speech.length/SR,level=loud(speech),out=[];if(total<SILENT)return chars;
 let unit='',rate=0;
 for(let i=0;i<=chars.length;i++){
  const from=i?chars[i-1].time:0,to=i<chars.length?chars[i].time:total;if(i)out.push(chars[i-1]);
  if(to-from<SILENT)continue;
  // The one to three characters written before it stopped belong to the repeats.
  let k=out.length;while(k>0&&out.length-k<4&&from-out[k-1].time<.8)k--;
  const lone=out.length-k<4,start=lone&&out.length>k?Math.max(0,out[k].time-.1):from,found=[];
  for(let a=start;to-a>.5;){
   // Cut at the quietest moment near the end of the piece, between two sounds.
   let b=Math.min(to,a+PIECE);
   if(to-b>.5){let low=Infinity,at=b;for(let c=b-.15;c<=b+.15;c+=.02){const p=Math.round(c*SR),l=loud(speech.subarray(p-240,p+240));if(l<low){low=l;at=c;}}b=at;}else b=to;
   const part=speech.subarray(Math.round(a*SR),Math.round(b*SR));
   if(loud(part)>level*.2){
    const text=(await recognizeTimed(m,part)).map(c=>c.text).join(''),heard=[...text].map(hira);
    // Only a bit of the sound that was being repeated: it is still going on.
    const r=repeatIn(text)||(unit&&heard.length&&heard.every(c=>unit.includes(c))?{unit,count:Math.max(1,Math.round(rate*(b-a)))}:null);
    if(r){
     const all=turns(r.unit),word=HOT.map(w=>[...w].map(hira).join('')).find(w=>all.some(u=>w.length%u.length===0&&u.repeat(w.length/u.length)===w));
     r.unit=word?word.slice(0,r.unit.length):all.includes(unit)?unit:r.unit;unit=r.unit;rate=r.count/(b-a);
     const text=[...r.unit.repeat(r.count)];text.forEach((c,n)=>found.push({text:c,time:a+(b-a)*n/text.length}));
    }
   }
   a=b;
  }
  if(found.length){if(lone)out.length=k;out.push(...found);}
 }
 return out.length?out:chars;
}
async function transcribePiece({pcm,rate,start,first,last}){
 if(first){resetStream(0);S.file=true;S.base=start;}
 S.resample??=makeResampler(rate);
 const x=evenOut(S.resample(pcm),last),cues=[];
 for(let i=0;i<x.length;i+=SR){const part=x.subarray(i,i+SR);S.input.push(part);S.inputLength+=part.length;await runVad(model);}
 if(last){S.input.push(new Float32Array(SR));S.inputLength+=SR;await runVad(model);if(S.speaking)finish(S.windows,S.count);S.speaking=false;S.windows=[];}
 for(const f of S.finals.splice(0))cues.push(...makeCues(markQuestions(await readRepeats(model,f.speech,await recognizeTimed(model,f.speech)),f.speech),f));
 return {cues,until:S.base+(S.count-(S.speaking?S.windows.length:S.ring.length))*WIN/SR};
}
// Lines are {s,e,t,h,k}: t as recognised, h in hiragana, and k when each character of h is said
// (1/100 s after s), so that it can be written on screen along with the voice.
function makeCues(chars,{start,end,lead}){
 const units=chars.flatMap(c=>[...c.text].flatMap(x=>x.split('')).map(ch=>({ch,time:c.time}))),text=units.map(u=>u.ch).join('');
 const words=readings(text).map(w=>({text:text.slice(w.from,w.to),kana:[...w.kana],time:units[w.from].time,next:units[w.to]?.time??Infinity}));
 // Split long pieces at the longest pause in the second half of each MAX_LINE characters.
 const lines=[],length=ws=>ws.reduce((n,w)=>n+w.kana.length,0);let cur=[];
 for(const w of words){
  cur.push(w);if(cur.length<3||length(cur)<=MAX_LINE)continue;
  // Not before a particle or ending (に, ます): that belongs to the word before it.
  const gap=i=>/^([ぁ-ゖ]{1,2}|ました|でした|[？?、。！])$/.test(cur[i].text)?-1:cur[i].time-cur[i-1].time;
  let k=cur.length>>1;for(let i=k;i<cur.length;i++)if(gap(i)>gap(k))k=i;
  lines.push(cur.slice(0,k));cur=cur.slice(k);
 }
 if(cur.length)lines.push(cur);
 // The model writes a character a little after it starts, so lines are shown LEAD earlier, but
 // not in the quiet moment kept before the voice (lead).
 const from=line=>start+Math.max(line===lines[0]?lead:0,line[0].time-LEAD);
 return lines.map((line,i)=>{
  const s=from(line),k=[];
  for(const w of line){const each=Math.min(.18,(w.next-w.time)/w.kana.length);w.kana.forEach((_,n)=>k.push(Math.max(k.length?k.at(-1)+6:0,Math.round((start+w.time-LEAD+each*n-s)*100))));}
  return {s,e:lines[i+1]?from(lines[i+1]):Math.max(end,s+.8),t:repeatsInHiragana(line.map(w=>w.text).join('')),h:line.map(w=>w.kana.join('')).join(''),k};
 }).filter(c=>c.t.trim());
}
// Lines that came without them (subtitle files, or saved by an older version) get h, and k
// spread at an ordinary talking speed.
async function addKana(cues){
 await kanaDictionary();
 return cues.map(c=>{if(c.h)return c;const h=[...toHiragana(withQuestion(c.t))],each=Math.min(.14,Math.max(.3,c.e-c.s-.2)/h.length);return {...c,h:h.join(''),k:h.map((_,i)=>Math.round(each*i*100))};});
}

let loading=null;
self.onmessage=async({data})=>{
 try{
  if(data?.type==='init'){loading??=load();model=await loading;self.postMessage({type:'ready'});}
  else if(data?.type==='reset')resetStream(data.gen);
  else if(data?.type==='words')setWords(data.words||[]);
  else if(data?.type==='kana')self.postMessage({type:'cues',cues:await addKana(data.cues)});
  else if(data?.type==='file'&&model)self.postMessage({type:'cues',...await transcribePiece(data)});
  else if(data?.type==='audio'&&model){
   if(data.gen!==S.gen)resetStream(data.gen);
   if(!S.resample||S.rate!==data.rate){S.resample=makeResampler(data.rate);S.rate=data.rate;}
   const x=S.resample(data.pcm);S.input.push(x);S.inputLength+=x.length;
   pump().catch(e=>self.postMessage({type:'error',message:String(e?.message||e)}));
  }
 }catch(e){loading=null;S.busy=false;self.postMessage({type:'error',message:String(e?.message||e)});}
};
