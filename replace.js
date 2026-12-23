// Corrections entered in アプリ情報, one per line: かし=こし. They are made as a line is shown, so
// they also apply to subtitles that were made before.
const hira=s=>s.replace(/[ァ-ヶ]/g,c=>String.fromCharCode(c.charCodeAt(0)-0x60));
const repeated=s=>s.match(/^(.+?)\1+$/)?.[1];
const escape=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
export function parseRules(text){
 const rules=new Map();
 for(const line of text.split('\n').slice(0,300)){const m=line.match(/^\s*([^=＝→]+?)\s*[=＝→]\s*(.*?)\s*$/);if(m)rules.set(hira(m[1]),hira(m[2]));}
 if(!rules.size)return null;
 // The longest first, so むかし=むかし protects that word from かし=こし.
 const list=[...rules].sort((a,b)=>b[0].length-a[0].length).map(([from,to])=>{
  // かしかし=こしこし: however many times it is repeated.
  const a=repeated(from),b=repeated(to);return a&&b&&from.length/a.length===to.length/b.length?{source:`(?:${escape(a)}){${from.length/a.length},}`,a,b}:{source:escape(from),to};
 });
 return {pattern:new RegExp(list.map(r=>`(${r.source})`).join('|'),'g'),list};
}
// h: the line; k: when each of its characters is said. A changed word keeps its time.
export function applyRules(rules,h,k=[]){
 if(!rules)return {h,k};let out='',times=[],at=0;
 for(const m of h.matchAll(rules.pattern)){
  const r=rules.list[m.slice(1).findIndex(x=>x!==undefined)],from=m.index,end=from+m[0].length,to=r.a?r.b.repeat(m[0].length/r.a.length):r.to;
  out+=h.slice(at,from)+to;times.push(...k.slice(at,from));
  if(k.length){const s=k[from],e=k[end]??k[end-1]+10;for(let i=0;i<to.length;i++)times.push(Math.round(s+(e-s)*i/to.length));}
  at=end;
 }
 return {h:out+h.slice(at),k:[...times,...k.slice(at)]};
}
