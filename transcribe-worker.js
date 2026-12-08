// Live captions engine: ReazonSpeech (Japanese, k2 zipformer transducer, int8, Apache-2.0)
// run with onnxruntime-web on the CPU. Unlike Whisper it writes what it hears instead of
// rewriting it into a plausible sentence, and it is fast enough to re-run on the phrase
// being spoken every fraction of a second. Audio never leaves the device; the model is
// downloaded once into the app's cache (アプリ情報 can delete it).
import * as ort from 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort.wasm.min.mjs';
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
async function fetchCached(name,onBytes){
 const url=MODEL_BASE+name,cache=await caches.open(CACHE);
 const hit=await cache.match(url);if(hit){const b=await hit.arrayBuffer();onBytes(b.byteLength,b.byteLength);return b;}
 const res=await fetch(url);if(!res.ok)throw Error('AIのデータをダウンロードできませんでした（'+res.status+'）。');
 const total=Number(res.headers.get('content-length'))||0,reader=res.body.getReader(),parts=[];let got=0;
 for(;;){const {done,value}=await reader.read();if(done)break;parts.push(value);got+=value.length;onBytes(got,total||got);}
 const blob=new Blob(parts);parts.length=0;
 await cache.put(url,new Response(blob,{headers:{'content-length':String(blob.size)}}));
 return blob.arrayBuffer();
}
let model=null;
async function load(){
 const sizes={encoder:154670139,decoder:2959337,joiner:2696970,tokens:45754},got={};
 const report=()=>{let loaded=0,total=0;for(const k in sizes){loaded+=got[k]||0;total+=sizes[k];}self.postMessage({type:'load',loaded,total});};
 const opts={executionProviders:['wasm'],graphOptimizationLevel:'all'};
 const tokensText=new TextDecoder().decode(await fetchCached(FILES.tokens,(n)=>{got.tokens=n;report();}));
 const tokens=[];for(const line of tokensText.split('\n')){const m=line.match(/^(.*)[\t ](\d+)$/);if(m)tokens[Number(m[2])]=m[1];}
 // One model at a time keeps the peak memory down on iPad.
 const decoder=await ort.InferenceSession.create(new Uint8Array(await fetchCached(FILES.decoder,(n)=>{got.decoder=n;report();})),opts);
 const joiner=await ort.InferenceSession.create(new Uint8Array(await fetchCached(FILES.joiner,(n)=>{got.joiner=n;report();})),opts);
 let encoderBytes=await fetchCached(FILES.encoder,(n)=>{got.encoder=n;report();});
 const encoder=await ort.InferenceSession.create(new Uint8Array(encoderBytes),opts);encoderBytes=null;
 return {encoder,decoder,joiner,tokens};
}

// ---- Greedy transducer search
async function decoderOut(m,context){return (await m.decoder.run({y:new ort.Tensor('int64',BigInt64Array.from(context.map(BigInt)),[1,CONTEXT])})).decoder_out;}
async function recognize(m,samples){
 if(samples.length<SR*0.3)return '';
 const feats=fbank(samples);
 const enc=await m.encoder.run({x:new ort.Tensor('float32',feats.data,[1,feats.frames,NB]),x_lens:new ort.Tensor('int64',BigInt64Array.from([BigInt(feats.frames)]),[1])});
 const out=enc.encoder_out,T=Number(enc.encoder_out_lens.data[0]),D=out.dims[2],data=out.data;
 const context=new Array(CONTEXT).fill(BLANK),hyp=[];let dec=await decoderOut(m,context);
 for(let t=0;t<T;t++){
  const frame=new ort.Tensor('float32',data.subarray(t*D,(t+1)*D),[1,D]);
  const logit=(await m.joiner.run({encoder_out:frame,decoder_out:dec})).logit.data;
  let best=0;for(let k=1;k<logit.length;k++)if(logit[k]>logit[best])best=k;
  if(best!==BLANK){hyp.push(best);context.shift();context.push(best);dec=await decoderOut(m,context);}
 }
 return hyp.map(id=>m.tokens[id]).filter(s=>s&&!/^<.*>$/.test(s)).join('');
}

let loading=null;
self.onmessage=async({data})=>{
 try{
  if(data?.type==='init'){loading??=load();model=await loading;self.postMessage({type:'ready'});}
  else if(data?.type==='decode'){
   loading??=load();model=await loading;
   const started=performance.now(),text=await recognize(model,data.audio);
   self.postMessage({type:'text',id:data.id,final:!!data.final,text,ms:performance.now()-started});
  }
 }catch(e){loading=null;self.postMessage({type:'error',id:data?.id,message:String(e?.message||e)});}
};
