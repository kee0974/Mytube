// Reads the sound of a saved MP4 or MP3 in ~30 s pieces, without loading the whole file, so
// subtitles can be made ahead of playback (long videos would not fit in an iPad's memory).
// The compressed audio frames are cut out here and decoded by the browser (decodeAudioData).
const BLOCK=8*1024*1024;// the size media is stored in, so each stored piece is read once
const NO_AUDIO='この動画には音声が入っていません。',UNSUPPORTED='この形式の音声は字幕作成に対応していません。';
function reader(url,size,signal){
 const blocks=new Map();
 const block=async i=>{
  if(blocks.has(i))return blocks.get(i);
  const end=Math.min((i+1)*BLOCK,size)-1,res=await fetch(url,{headers:{Range:`bytes=${i*BLOCK}-${end}`},signal});
  if(!res.ok)throw Error('保存データを読み込めませんでした。');
  let data=new Uint8Array(await res.arrayBuffer());
  if(res.status===200&&size>BLOCK)data=data.slice(i*BLOCK,end+1);
  if(data.length!==end+1-i*BLOCK)throw Error('保存データを最後まで読み込めませんでした。');
  while(blocks.size>1)blocks.delete(blocks.keys().next().value);
  blocks.set(i,data);return data;
 };
 return async(offset,length)=>{
  length=Math.max(0,Math.min(length,size-offset));const out=new Uint8Array(length);
  for(let done=0;done<length;){const p=offset+done,b=await block(Math.floor(p/BLOCK)),part=b.subarray(p%BLOCK,p%BLOCK+length-done);out.set(part,done);done+=part.length;}
  return out;
 };
}
// ---- MP4
const view=b=>new DataView(b.buffer,b.byteOffset,b.byteLength);
const name=(b,o)=>String.fromCharCode(b[o],b[o+1],b[o+2],b[o+3]);
function* boxes(b,start=0){
 const v=view(b);
 for(let o=start;o+8<=b.length;){let n=v.getUint32(o),h=8;if(n===1&&o+16<=b.length){n=Number(v.getBigUint64(o+8));h=16;}else if(n===0)n=b.length-o;if(n<h)return;yield {type:name(b,o+4),body:b.subarray(o+h,Math.min(b.length,o+n))};o+=n;}
}
const child=(b,...path)=>{for(const t of path){let found;for(const x of boxes(b))if(x.type===t){found=x.body;break;}if(!found)return null;b=found;}return b;};
function audioConfig(stsd){
 let at=-1;for(let i=8;i+4<=stsd.length;i++)if(name(stsd,i)==='esds'){at=i+8;break;}
 if(name(stsd,12)!=='mp4a'||at<0)return null;
 const b=stsd;let o=at;const len=()=>{let n=0,c;do{c=b[o++];n=n*128+(c&127);}while(c&128);return n;};
 if(b[o++]!==3)return null;len();o+=2;const flags=b[o++];if(flags&128)o+=2;if(flags&64)o+=1+b[o];if(flags&32)o+=2;
 if(b[o++]!==4)return null;len();const kind=b[o];o+=13;
 if(kind===0x69||kind===0x6b)return {mp3:true};
 if(kind!==0x40&&(kind<0x66||kind>0x68))return null;
 if(b[o++]!==5)return null;len();
 let aot=b[o]>>3;const rate=(b[o]&7)<<1|b[o+1]>>7,channels=b[o+1]>>3&15;
 if(aot===5||aot===29)aot=2;// HE-AAC: the core is AAC-LC and the decoder finds the rest itself
 return aot<1||aot>4||rate>12||channels<1||channels>7?null:{profile:aot-1,rate,channels};
}
function trackOf(moov){
 let sound=false;
 for(const {type,body:trak} of boxes(moov)){
  if(type!=='trak')continue;const hdlr=child(trak,'mdia','hdlr');if(!hdlr||name(hdlr,8)!=='soun')continue;sound=true;
  const config=audioConfig(child(trak,'mdia','minf','stbl','stsd'));if(!config)continue;
  const mdhd=child(trak,'mdia','mdhd'),scale=view(mdhd).getUint32(mdhd[0]?20:12),tkhd=child(trak,'tkhd'),id=view(tkhd).getUint32(tkhd[0]?20:12);
  // Edit list: where the track starts relative to the video.
  let shift=0;const elst=child(trak,'edts','elst'),mvhd=child(moov,'mvhd'),movie=view(mvhd).getUint32(mvhd[0]?20:12);
  if(elst){const v=view(elst),long=elst[0],n=v.getUint32(4);for(let i=0,o=8;i<n;i++,o+=long?20:12){const d=long?Number(v.getBigUint64(o)):v.getUint32(o),m=long?Number(v.getBigInt64(o+8)):v.getInt32(o+4);if(m===-1)shift+=d/movie;else{shift-=m/scale;break;}}}
  return {trak,config,scale,id,shift};
 }
 throw Error(sound?UNSUPPORTED:NO_AUDIO);
}
function tableSamples(track){
 const stbl=child(track.trak,'mdia','minf','stbl'),box=t=>{const b=child(stbl,t);return b&&{v:view(b),n:view(b).getUint32(4)};};
 const stsz=box('stsz'),stts=box('stts'),stsc=box('stsc'),co64=box('co64'),chunks=co64||box('stco');if(!stsz||!stts||!stsc||!chunks)throw Error(UNSUPPORTED);
 const fixed=stsz.n,count=stsz.v.getUint32(8),offset=new Float64Array(count),bytes=new Uint32Array(count),time=new Float64Array(count+1);
 let s=0;for(let c=0,e=0;c<chunks.n&&s<count;c++){
  while(e+1<stsc.n&&stsc.v.getUint32(8+(e+1)*12)<=c+1)e++;
  let at=co64?Number(co64.v.getBigUint64(8+c*8)):chunks.v.getUint32(8+c*4);
  for(let k=stsc.v.getUint32(12+e*12);k>0&&s<count;k--,s++){offset[s]=at;bytes[s]=fixed||stsz.v.getUint32(12+s*4);at+=bytes[s];}
 }
 let t=0,i=0;for(let e=0;e<stts.n;e++){const d=stts.v.getUint32(12+e*8);for(let k=stts.v.getUint32(8+e*8);k>0&&i<count;k--){time[i++]=t;t+=d;}}
 while(i<=count)time[i++]=t;
 return {count:s,offset,bytes,time};
}
function fragmentSamples(moof,moofAt,track,defaults,out){
 for(const {type,body:traf} of boxes(moof)){
  if(type!=='traf')continue;const h=child(traf,'tfhd'),hv=view(h);if(hv.getUint32(4)!==track.id)continue;
  const hf=hv.getUint32(0)&0xffffff;let o=8,base=moofAt,dur=defaults.dur,size=defaults.size;
  if(hf&1){base=Number(hv.getBigUint64(o));o+=8;}if(hf&2)o+=4;if(hf&8){dur=hv.getUint32(o);o+=4;}if(hf&16)size=hv.getUint32(o);
  const d=child(traf,'tfdt');let t=d?(d[0]?Number(view(d).getBigUint64(4)):view(d).getUint32(4)):out.end,at=base;
  for(const {type:k,body:b} of boxes(traf)){
   if(k!=='trun')continue;const v=view(b),f=v.getUint32(0)&0xffffff,n=v.getUint32(4);let p=8;
   if(f&1){at=base+v.getInt32(p);p+=4;}if(f&4)p+=4;
   for(let i=0;i<n;i++){let sd=dur,sz=size;if(f&256){sd=v.getUint32(p);p+=4;}if(f&512){sz=v.getUint32(p);p+=4;}if(f&1024)p+=4;if(f&2048)p+=4;out.offset.push(at);out.bytes.push(sz);out.time.push(t);at+=sz;t+=sd;}
  }
  out.end=t;
 }
}
async function openMP4(read,size,signal){
 let moov,track,frags=null,defaults;
 for(let o=0;o+8<=size;){
  if(signal?.aborted)throw signal.reason;
  const h=await read(o,16),v=view(h),type=name(h,4);let n=v.getUint32(0),head=8;if(n===1){n=Number(v.getBigUint64(8));head=16;}else if(n===0)n=size-o;if(n<head)break;
  if(type==='moov'){
   moov=await read(o+head,n-head);track=trackOf(moov);const mvex=child(moov,'mvex');if(!mvex)break;
   frags={offset:[],bytes:[],time:[],end:0};defaults={dur:0,size:0};
   for(const {type:t,body:b} of boxes(mvex))if(t==='trex'&&view(b).getUint32(4)===track.id)defaults={dur:view(b).getUint32(12),size:view(b).getUint32(16)};
  }else if(type==='moof'&&frags)fragmentSamples(await read(o+head,n-head),o,track,defaults,frags);
  o+=n;
 }
 if(!track)throw Error(UNSUPPORTED);
 let table=tableSamples(track);
 if(!table.count&&frags){frags.time.push(frags.end);table={...frags,count:frags.offset.length};}
 if(!table.count)throw Error(NO_AUDIO);
 return {track,table};
}
async function* mp4Pieces(read,size,{from,seconds,signal}){
 const {track,table}=await openMP4(read,size,signal),{config,scale,shift}=track,{count,offset,bytes,time}=table;
 const at=i=>time[i]/scale+shift,total=at(count),PRE=config.mp3?10:4;
 let i=0;while(i<count-1&&at(i+1)<=from)i++;
 while(i<count){
  let j=i+1;const length=seconds();while(j<count&&at(j)-at(i)<length)j++;
  const first=Math.max(0,i-PRE),head=config.mp3?0:7;let n=0;for(let k=first;k<j;k++)n+=bytes[k]+head;
  const out=new Uint8Array(n);let p=0;
  for(let k=first;k<j;k++){
   if(head){const len=bytes[k]+7,{profile,rate,channels}=config;out.set([0xff,0xf1,profile<<6|rate<<2|channels>>2,(channels&3)<<6|len>>11,len>>3&255,(len&7)<<5|31,0xfc],p);p+=7;}
   out.set(await read(offset[k],bytes[k]),p);p+=bytes[k];
  }
  yield {data:out.buffer,start:at(i),end:at(j),progress:total>0?at(j)/total:1};i=j;
 }
}
// ---- MP3
const RATES=[44100,48000,32000],KBPS=[[0,32,40,48,56,64,80,96,112,128,160,192,224,256,320],[0,8,16,24,32,40,48,56,64,80,96,112,128,144,160]];
function mp3Frame(h){
 if(h.length<4||h[0]!==255||(h[1]&0xe0)!==0xe0)return null;
 const version=h[1]>>3&3,layer=h[1]>>1&3,br=h[2]>>4,sr=h[2]>>2&3;if(version===1||layer!==1||!br||br===15||sr===3)return null;
 const v1=version===3,rate=RATES[sr]/(v1?1:version===2?2:4),samples=v1?1152:576;
 return {length:Math.floor(samples/8*KBPS[v1?0:1][br]*1000/rate)+(h[2]>>1&1),seconds:samples/rate};
}
async function* mp3Pieces(read,size,{from,seconds,signal}){
 let o=0;const id3=await read(0,10);if(String.fromCharCode(id3[0],id3[1],id3[2])==='ID3')o=10+(id3[6]<<21|id3[7]<<14|id3[8]<<7|id3[9])+(id3[5]&16?10:0);
 let t=0,frames=[],pre=[],start=0,first=true,bad=0,length=0;
 const make=()=>{const all=[...pre,...frames];let n=0;for(const f of all)n+=f.length;const out=new Uint8Array(n);n=0;for(const f of all){out.set(f,n);n+=f.length;}return out.buffer;};
 while(o+4<=size){
  if(signal?.aborted)throw signal.reason;
  const f=mp3Frame(await read(o,4));
  if(!f||(first||bad)&&o+f.length+4<=size&&!mp3Frame(await read(o+f.length,4))){o++;if(++bad>2e6)throw Error(UNSUPPORTED);continue;}
  bad=0;const data=await read(o,f.length);o+=f.length;
  if(first){first=false;if(/Xing|Info|VBRI/.test(String.fromCharCode(...data.subarray(4,48))))continue;}
  t+=f.seconds;
  if(t<=from){pre.push(data);if(pre.length>10)pre.shift();start=t;continue;}
  if(!frames.length)length=seconds();frames.push(data);
  if(t-start>=length){yield {data:make(),start,end:t,progress:o/size};pre=frames.slice(-10);frames=[];start=t;}
 }
 if(first)throw Error(UNSUPPORTED);
 if(frames.length)yield {data:make(),start,end:t,progress:1};
}
// ---- Decoding, to mono at 16 kHz where the browser allows it
let context;
function decoder(){if(!context){try{context=new OfflineAudioContext(1,1,16000);}catch{context=new OfflineAudioContext(1,1,48000);}}return context;}
async function decode(data){
 const b=await decoder().decodeAudioData(data),n=b.numberOfChannels,pcm=new Float32Array(b.length);
 for(let c=0;c<n;c++){const x=b.getChannelData(c);for(let i=0;i<x.length;i++)pcm[i]+=x[i]/n;}
 return {pcm,rate:b.sampleRate};
}
// Yields {pcm,rate,start,end,progress}: consecutive pieces of the sound from about `from` s.
// seconds: how long each piece is, or a function asked before each one.
export async function* audioPieces(url,size,{from=0,seconds=30,signal}={}){
 const read=reader(url,size,signal),mp4=name(await read(0,12),4)==='ftyp';let good=false,failed=0;
 for await(const {data,start,end,progress} of (mp4?mp4Pieces:mp3Pieces)(read,size,{from,seconds:typeof seconds==='function'?seconds:()=>seconds,signal})){
  signal?.throwIfAborted?.();
  const want=end-start;let pcm,rate;
  try{({pcm,rate}=await decode(data));good=true;failed=0;}
  catch{if(!good||++failed>3)throw Error(UNSUPPORTED);rate=decoder().sampleRate;pcm=new Float32Array(Math.round(want*rate));}// a damaged stretch: treat as silence
  // Frames before the piece were added so its first words decode cleanly; decoders also trim
  // different amounts from the front. So the piece is always the end of what came out.
  const n=Math.round(want*rate);if(pcm.length>n)pcm=pcm.slice(pcm.length-n);else if(pcm.length<n){const x=new Float32Array(n);x.set(pcm,n-pcm.length);pcm=x;}
  yield {pcm,rate,start,end,progress};
 }
}
