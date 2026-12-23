// Writes Japanese text in hiragana. Finds the most likely words and their readings the way MeCab
// does (lowest total of word and connection costs), with a compact form of the IPADIC dictionary
// (kana.bin, made by tools/make_kana_dict.py; licence in kana.LICENSE).
let D=null,loading=null;
export function parseDict(buffer){
 const h=new Uint32Array(buffer,0,8);if(h[0]!==0x4b414e41)throw Error('kana.bin');
 const [,words,entries,textLength,readLength,ids,rows,cols]=h;let o=32;
 const take=(T,n)=>{const a=new T(buffer,o,n);o+=n*T.BYTES_PER_ELEMENT;o+=-o&3;return a;};
 const text=take(Uint16Array,textLength),wordLength=take(Uint8Array,words),count=take(Uint8Array,words),id=take(Uint16Array,entries),cost=take(Int16Array,entries),kanaLength=take(Uint8Array,entries),kana=take(Uint8Array,readLength),row=take(Uint16Array,ids),col=take(Uint16Array,ids),matrix=take(Int16Array,rows*cols);
 // Where each word and each reading starts.
 const start=new Uint32Array(words+1),first=new Uint32Array(words+1),kanaStart=new Uint32Array(entries+1);
 for(let i=0;i<words;i++){start[i+1]=start[i]+wordLength[i];first[i+1]=first[i]+count[i];}
 for(let i=0;i<entries;i++)kanaStart[i+1]=kanaStart[i]+kanaLength[i];
 return {words,text,start,first,id,cost,kana,kanaStart,row,col,cols,matrix};
}
export function loadKana(url,getBytes){
 return loading??=(async()=>{
  const stream=new Blob([await getBytes(url)]).stream().pipeThrough(new DecompressionStream('gzip'));
  D=parseDict(await new Response(stream).arrayBuffer());
 })().catch(e=>{loading=null;throw e;});
}
export const useDict=d=>{D=d;};
export const kanaReady=()=>!!D;
const hira=s=>s.replace(/[ァ-ヶ]/g,c=>String.fromCharCode(c.charCodeAt(0)-0x60));
const readingOf=(e,word)=>{let s='';for(let i=D.kanaStart[e];i<D.kanaStart[e+1];i++)s+=D.kana[i]===255?'ー':String.fromCharCode(D.kana[i]+0x3041);return s||hira(word);};
// Index of the word codes[from..from+n), or -1; words are sorted by UTF-16 code.
function find(codes,from,n){
 let lo=0,hi=D.words-1;
 while(lo<=hi){
  const mid=(lo+hi)>>1,s=D.start[mid],l=D.start[mid+1]-s;let c=0;
  for(let i=0;i<n&&i<l&&!c;i++)c=D.text[s+i]-codes[from+i];
  c||=l-n;if(!c)return mid;if(c<0)lo=mid+1;else hi=mid-1;
 }
 return -1;
}

// ---- Numbers, with the counter after them (3本 さんぼん, 二十歳 はたち)
const DIGIT=['','いち','に','さん','よん','ご','ろく','なな','はち','きゅう'],KD='〇一二三四五六七八九';
function numberValue(s){
 if(/^[0-9]+$/.test(s))return Number(s);
 if(/^[〇一二三四五六七八九]+$/.test(s))return Number([...s].map(c=>KD.indexOf(c)).join(''));
 let total=0,part=0,d=0;
 for(const c of s){const i=KD.indexOf(c);if(i>=0)d=d*10+i;else if(/[0-9]/.test(c))d=d*10+Number(c);else if(c==='万'){total+=(part+d||1)*10000;part=0;d=0;}else{part+=(d||1)*{十:10,百:100,千:1000}[c];d=0;}}
 return total+part+d;
}
function readNumber(n){
 if(!n)return 'ぜろ';if(n>=1e8)return [...String(n)].map(c=>c==='0'?'ぜろ':DIGIT[c]).join('');
 let s='';if(n>=1e4){const m=Math.floor(n/1e4);s=readNumber(m)+'まん';n%=1e4;}
 const q=Math.floor(n/1000),h=Math.floor(n/100)%10,t=Math.floor(n/10)%10;
 if(q)s+=q===1?'せん':q===3?'さんぜん':q===8?'はっせん':DIGIT[q]+'せん';
 if(h)s+=h===1?'ひゃく':h===3?'さんびゃく':h===6?'ろっぴゃく':h===8?'はっぴゃく':DIGIT[h]+'ひゃく';
 if(t)s+=(t===1?'':DIGIT[t])+'じゅう';
 return s+DIGIT[n%10];
}
const COUNTERS={人:'にん',つ:'つ',日:'にち',月:'がつ',年:'ねん',時間:'じかん',時:'じ',分:'ふん',秒:'びょう',回:'かい',階:'かい',個:'こ',歳:'さい',才:'さい',本:'ほん',匹:'ひき',杯:'はい',発:'はつ',円:'えん',枚:'まい',番目:'ばんめ',回目:'かいめ',人目:'にんめ',本目:'ほんめ',つ目:'つめ',個目:'こめ',日目:'にちめ',種類:'しゅるい',種:'しゅ',度:'ど',倍:'ばい',冊:'さつ',週間:'しゅうかん',ヶ月:'かげつ',カ月:'かげつ',か月:'かげつ',ヵ月:'かげつ',センチ:'せんち',キロ:'きろ',パーセント:'ぱーせんと'};
const COUNTER=Object.keys(COUNTERS).sort((a,b)=>b.length-a.length).join('|');
const NUMBER=new RegExp(`([0-9]+|[〇一二三四五六七八九十百千万]+)(${COUNTER})?`,'g');
const DAYS={2:'ふつか',3:'みっか',4:'よっか',5:'いつか',6:'むいか',7:'なのか',8:'ようか',9:'ここのか',10:'とおか',14:'じゅうよっか',20:'はつか',24:'にじゅうよっか'};
const THINGS=['','ひと','ふた','みっ','よっ','いつ','むっ','なな','やっ','ここの'];
function readCounted(n,c){
 if(c==='人'&&n===1)return 'ひとり';if(c==='人'&&n===2)return 'ふたり';
 if(c.length>1&&c.endsWith('目')&&c!=='番目')return readCounted(n,c.slice(0,-1))+'め';if(c==='日'&&DAYS[n])return DAYS[n];if(c==='つ'&&n>0&&n<10)return THINGS[n]+'つ';
 if((c==='歳'||c==='才')&&n===20)return 'はたち';
 let r=readNumber(n),k=COUNTERS[c];const d=n%10,ten=d===0&&n%100!==0,hundred=n%100===0&&n%1000!==0;
 if(d===4&&['人','年','時','時間','円'].includes(c))r=r.replace(/よん$/,'よ');
 if(c==='月')r=r.replace(/よん$/,'し').replace(/なな$/,'しち');
 if((c==='時'||c==='時間')&&d===7)r=r.replace(/なな$/,'しち');
 if(d===9&&['月','時','時間'].includes(c))r=r.replace(/きゅう$/,'く');
 const first=k[0],K=/[かきくけこ]/.test(first),H=/[はひふへほ]/.test(first),ST=/[さしすせそたちつてと]/.test(first);
 if(K||H||ST){
  if(d===1)r=r.replace(/いち$/,'いっ');if(d===8)r=r.replace(/はち$/,'はっ');if(ten)r=r.replace(/じゅう$/,'じゅっ');
  if((K||H)&&d===6)r=r.replace(/ろく$/,'ろっ');if((K||H)&&hundred)r=r.replace(/く$/,'っ');
 }
 if(H&&n){
  const p=d===1||d===6||d===8||ten||hundred,shift=x=>String.fromCharCode(first.charCodeAt(0)+x)+k.slice(1);
  if(p||c==='分'&&(d===3||d===4))k=shift(2);else if(d===3)k=shift(c==='発'?2:1);
 }
 if(c==='階'&&d===3)k='がい';
 return r+k;
}

// Readings that are right in books but not in speech.
const FIX={今こん:'いま',目もく:'め',後のち:'あと',身体しんたい:'からだ',家け:'いえ',他た:'ほか',下もと:'した',僕しもべ:'ぼく',良よ:'よ'},HOW_MANY={分:'ぷん',本:'ぼん',匹:'びき',杯:'ばい',発:'ぱつ',階:'がい',回:'かい',人:'にん'};
// A kanji on its own that is no word: as in the commonest word that starts with it (吐 from 吐く).
function stem(c){
 const code=c.charCodeAt(0);let lo=0,hi=D.words;while(lo<hi){const m=(lo+hi)>>1;if(D.text[D.start[m]]<code)lo=m+1;else hi=m;}
 let best=null;
 for(let w=lo;w<D.words&&D.text[D.start[w]]===code;w++){
  let rest='';for(let i=D.start[w]+1;i<D.start[w+1];i++)rest+=String.fromCharCode(D.text[i]);if(!/^[ぁ-ゖ]*$/.test(rest))continue;
  for(let e=D.first[w];e<D.first[w+1];e++){const r=readingOf(e,c+rest);if(r.endsWith(rest)&&r.length>rest.length&&(!best||D.cost[e]<best.cost))best={cost:D.cost[e],kana:r.slice(0,r.length-rest.length)};}
 }
 return best?.kana||c;
}
const kind=c=>/[一-鿿々〆]/.test(c)?1:/[ァ-ヶー]/.test(c)?2:/[ぁ-ゖ]/.test(c)?3:/[A-Za-zＡ-Ｚａ-ｚ]/.test(c)?4:0;
const UNKNOWN=[4769,11426,9461,13069,13398];
// The words of the text, in order: [{from,to,kana}] (positions in the text).
export function readings(text){
 const n=text.length;if(!D||!n)return [...text].map((c,i)=>({from:i,to:i+1,kana:hira(c)}));
 text=text.replace(/挿れ/g,'入れ').replace(/貴女/g,'貴方');// same length
 const codes=new Uint16Array(n);for(let i=0;i<n;i++)codes[i]=text.charCodeAt(i);
 const forced=new Map();
 for(const m of text.matchAll(NUMBER)){
  const [all,num,counter]=m,arabic=/[0-9]/.test(num);
  // 一番, 十分, 三田… are words, not amounts.
  if(!counter&&!arabic&&num.length<2||all==='十分'||all==='一時')continue;
  const v=numberValue(num);if(!Number.isFinite(v))continue;
  forced.set(m.index,{to:m.index+all.length,kana:counter?readCounted(v,counter):readNumber(v)});
 }
 const ends=Array.from({length:n+1},()=>[]);ends[0].push({id:0,total:0});
 const connect=(node)=>{
  let best=null;const c=D.col[node.id];
  for(const p of ends[node.from]){const t=p.total+D.matrix[D.row[p.id]*D.cols+c];if(!best||t<best.t)best={t,p};}
  node.total=best.t+node.cost;node.prev=best.p;ends[node.to].push(node);
 };
 let blocked=0;
 for(let i=0;i<n;i++){
  if(i<blocked||!ends[i].length)continue;
  const f=forced.get(i);if(f){connect({from:i,to:f.to,id:1295,cost:0,kana:f.kana});blocked=f.to;continue;}
  let limit=Math.min(n,i+15);for(const at of forced.keys())if(at>i&&at<limit)limit=at;
  let found=false;
  for(let j=i+1;j<=limit;j++){
   const w=find(codes,i,j-i);if(w<0)continue;found=true;
   for(let e=D.first[w];e<D.first[w+1];e++)connect({from:i,to:j,id:D.id[e],cost:D.cost[e],entry:e});
  }
  const k=kind(text[i]);let j=i+1;if(k===2||k===4||!k)while(j<limit&&kind(text[j])===k)j++;
  if(!found||k===2||k===4)connect({from:i,to:j,id:k?1285:5,cost:UNKNOWN[k],kana:hira(text.slice(i,j))});
 }
 let last=null;for(const p of ends[n]){const t=p.total+D.matrix[D.row[p.id]*D.cols+D.col[0]];if(!last||t<last.t)last={t,p};}
 const out=[];for(let p=last?.p;p&&p.prev;p=p.prev)out.push({from:p.from,to:p.to,kana:p.kana??readingOf(p.entry,text.slice(p.from,p.to))});
 out.reverse();for(const w of out)w.kana=w.kana.replace(/[一-鿿]/g,stem);
 // 何 is なん before t, d, n sounds and counters (何で, 何の, 何回), なに elsewhere.
 out.forEach((w,i)=>{const word=text.slice(w.from,w.to);w.kana=FIX[word+w.kana]||(word.startsWith('日本')?w.kana.replace('にっぽん','にほん'):w.kana);
  if(word==='何'){const next=out[i+1]?.kana||'';w.kana=/^[だぢづでどたちつてとなにぬねの]/.test(next)||/^(回|人|度|時|分|個|本|歳|日|年|月|枚|番|円|秒|階|匹|杯|発|曜|か月|ヶ月|カ月)/.test(text.slice(w.to))?'なん':'なに';
   const after=text[w.to],h=HOW_MANY[after];if(h&&out[i+1]?.to===w.to+1)out[i+1].kana=h;}});
 return out;
}
export const toHiragana=text=>readings(text).map(w=>w.kana).join('');
