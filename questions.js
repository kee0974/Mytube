// The speech model never writes "？" (it is not among its characters), so questions are found
// here: by their wording (ですか, かな, 何…の), or by the voice rising at the end (食べる？).
const SR=16000,HOP2=320;

// How the pitch moves over the last part of the voice ending at `end` (samples): how many
// semitones it ends above its lowest point of the last 0.35 s, and for how long it rose (s).
export function endRise(x,end=x.length){
 // Skip the quiet after the voice.
 let max=0;const loud=[];for(let s=end-HOP2;s>=Math.max(0,end-3*SR);s-=HOP2){let e=0;for(let i=0;i<HOP2;i++)e+=x[s+i]*x[s+i];loud.push(e);max=Math.max(max,e);}
 const quiet=Math.max(0,loud.findIndex(e=>e>max*.003));end=Math.min(end,end-quiet*HOP2+HOP2);
 const from=Math.max(0,end-Math.round(1.2*SR)),W=640,HOP=160,LO=32,HI=228,frames=[];// 70–500 Hz
 let peak=0;
 for(let s=from;s+W+HI<=end;s+=HOP){let e=0;for(let i=0;i<W;i++)e+=x[s+i]*x[s+i];peak=Math.max(peak,e);frames.push({s,e});}
 if(!peak)return {rise:0,time:0};
 const pitch=frames.map(({s,e})=>{
  if(e<peak*.003)return 0;
  const r=new Float32Array(HI+1);let e2=0,best=0;
  for(let i=0;i<W;i++)e2+=x[s+LO+i]*x[s+LO+i];
  for(let lag=LO;lag<=HI;lag++){
   let c=0;for(let i=0;i<W;i+=2)c+=x[s+i]*x[s+lag+i];
   r[lag]=2*c/Math.sqrt(e*e2+1e-12);if(r[lag]>best)best=r[lag];
   const a=x[s+lag],b=x[s+lag+W]||0;e2+=b*b-a*a;
  }
  if(best<.6)return 0;
  // The first strong peak, not the strongest: that one is often an octave lower.
  for(let lag=LO+1;lag<HI;lag++)if(r[lag]>=best*.88&&r[lag]>=r[lag-1]&&r[lag]>=r[lag+1])return 12*Math.log2(SR/lag);
  return 0;
 });
 let last=pitch.length-1;
 while(last>=0&&!(pitch[last]&&pitch[last-1]&&pitch[last-2]))last--;
 if(last<4)return {rise:0,time:0};
 const med=a=>[...a].sort((p,q)=>p-q)[a.length>>1],smooth=[];
 for(let i=Math.max(0,last-35);i<=last;i++){const near=pitch.slice(Math.max(0,i-2),Math.min(last,i+2)+1).filter(Boolean);smooth.push(pitch[i]&&near.length>2?med(near):0);}
 // Walk back from the end while the pitch is continuous.
 let i=smooth.length-1;const top=Math.max(smooth[i],smooth[i-1]||0,smooth[i-2]||0);let low=top,at=i,prev=smooth[i]||top;
 for(;i>=0;i--){const p=smooth[i];if(!p)continue;if(Math.abs(p-prev)>2.5)break;prev=p;if(p<low){low=p;at=i;}}
 return {rise:top-low,time:(smooth.length-1-at)*HOP/SR};
}

// Questions by wording alone. Only endings that are almost always questions; ones that depend on
// how they are said (そうですか, 食べるの, いい) are left to the pitch.
const ASKS=/(です|ます|ました|ません|でした|でしょう|だろう|ましょう)か(ね|な)?$|(ない|た|る|う|い|の|だ)かな(あ|ぁ|ー)?$|かしら$|だっけ$|たっけ$|どうしたの$|(ない|よう|おう|こう|そう)か(な|ね)$|でしょうか$/;
const WH=/(何|なに|なんで|なんの|なんに|なんか?い|どう|どこ|どれ|どの|どっち|どちら|どんな|どのくらい|誰|だれ|いつ|なぜ|いくら|いくつ)(?![かも]|[度回人日個本年]も|でも|にも|とも|へも|まで[もに])/;
const WH_END=/(の|んだ|か|んだろう|んですか|だっけ)$|^(えっ?|ねえ?|で|じゃあ?)?(何|なに|どこ|どれ|どっち|誰|だれ|いつ|なんで|どうして|なぜ|どう)$/;
const NOT_ASKS=/(そうですか|そうか|そっか|なるほど.*か|ではないか|じゃないか|じゃないですか|どうか)$/;
// Rising here is usually just "…ね↑", "…で↑" and the voice going on, not a question.
const GOES_ON=/(ね|ねえ|よ|さ|て|で|に|を|が|は|と|も|から|けど|けれど|ので|のに|たら|れば|し|や|へ|ください|ありがとう|おはよう|です|ます|ました|でした|だ|である)$/;
const last=t=>t.split(/[。、！？!?\s]/).pop();
export function asks(text){
 const t=last(text);if(t.length<2||NOT_ASKS.test(t))return false;
 return ASKS.test(t)||WH.test(t)&&WH_END.test(t);
}
const RISE=2.5,RISE_MIN=.12,RISE_MAX=.6;
export function risingQuestion(text,x,end){
 const t=last(text);
 // Sounds rather than words (あっ, んー, こしこし) are not questions, except え？ and ん？.
 if(!t||GOES_ON.test(t)||/([ぁ-ゖァ-ヶ]{2,3})\1$/.test(t)||t.length<3&&/^[ぁ-おんっゃゅょはふーァ-オンッハフ]+$/.test(t)&&!/^(え|えっ|ん)$/.test(t))return false;
 const r=endRise(x,end);return r.rise>=RISE&&r.time>=RISE_MIN&&r.time<=RISE_MAX;
}
// chars: [{text,time}] as recognised from the sound x. Adds ？ to the character that ends each
// question: at the end of the utterance by wording or pitch; before a pause inside it by wording
// only (a drawn-out syllable also leaves a gap: 大…丈夫).
export function markQuestions(chars,x){
 const PAUSE=.45;let text='';
 chars.forEach((c,i)=>{
  text+=c.text;const next=chars[i+1];
  if(next&&next.time-c.time<PAUSE)return;
  if(asks(text)||!next&&risingQuestion(text,x)){c.text+='？';text='';}
 });
 return chars;
}
// For lines saved before this was added: by wording only.
export const withQuestion=t=>/[。？?！!]$/.test(t)||!asks(t)?t:t+'？';
