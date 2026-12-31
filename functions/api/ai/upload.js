import {CORS,json,noAI,b64urlEncode,groupSegments,WHISPER} from "./_lib.js";
// POST /api/ai/upload — audio (WAV 16kHz mono from the page) in,
// Whisper transcript segments out inside the id. No storage, no key.
function wavChunks(bytes){
  // Parse a PCM WAV and slice it into <=60s WAV chunks for Whisper.
  const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const tag=(o)=>String.fromCharCode(bytes[o],bytes[o+1],bytes[o+2],bytes[o+3]);
  if(bytes.byteLength<44||tag(0)!=="RIFF"||tag(8)!=="WAVE")return null;
  let fmt=null,dataOff=0,dataLen=0;
  for(let o=12;o+8<=bytes.byteLength;){
    const id=tag(o),size=v.getUint32(o+4,true);
    if(id==="fmt ")fmt={audio:v.getUint16(o+8,true),channels:v.getUint16(o+10,true),rate:v.getUint32(o+12,true),bits:v.getUint16(o+22,true)};
    if(id==="data"){dataOff=o+8;dataLen=Math.min(size,bytes.byteLength-dataOff);break;}
    o+=8+size+(size%2);
  }
  if(!fmt||!dataLen)return null;
  const bytesPerSec=fmt.rate*fmt.channels*(fmt.bits/8);
  const chunkBytes=Math.floor(bytesPerSec*60);
  const chunks=[];
  const step=fmt.channels*(fmt.bits/8);
  // Cut at the quietest moment in the last 8s of each minute, not mid-word.
  const quietCut=(off)=>{
    const end=off+chunkBytes;if(end>=dataLen)return dataLen;
    if(fmt.bits!==16)return end;
    const win=Math.floor(fmt.rate*0.3)*step;let best=end,low=Infinity;
    for(let p=end-8*bytesPerSec;p+win<=end;p+=win){
      let sum=0;for(let q=p;q+1<p+win;q+=step*4)sum+=Math.abs(v.getInt16(dataOff+q,true));
      if(sum<low){low=sum;best=p+Math.floor(win/step/2)*step;}
    }
    return best;
  };
  for(let off=0,next=0;off<dataLen;off=next){
    next=quietCut(off);const len=next-off;
    const out=new Uint8Array(44+len);const ov=new DataView(out.buffer);
    const put=(o,s)=>{for(let i=0;i<s.length;i++)out[o+i]=s.charCodeAt(i);};
    put(0,"RIFF");ov.setUint32(4,36+len,true);put(8,"WAVE");put(12,"fmt ");
    ov.setUint32(16,16,true);ov.setUint16(20,fmt.audio,true);ov.setUint16(22,fmt.channels,true);
    ov.setUint32(24,fmt.rate,true);ov.setUint32(28,bytesPerSec,true);
    ov.setUint16(32,fmt.channels*(fmt.bits/8),true);ov.setUint16(34,fmt.bits,true);
    put(36,"data");ov.setUint32(40,len,true);
    out.set(bytes.subarray(dataOff+off,dataOff+off+len),44);
    chunks.push({bytes:out,startSec:off/bytesPerSec});
  }
  return {chunks,durationSec:dataLen/bytesPerSec};
}
const toB64=(bytes)=>{let bin="";for(let i=0;i<bytes.length;i+=0x8000)bin+=String.fromCharCode(...bytes.subarray(i,i+0x8000));return btoa(bin);};
export async function onRequestPost({request,env}){
  if(!env.AI)return noAI();
  const bytes=new Uint8Array(await request.arrayBuffer());
  if(!bytes.byteLength)return json({error:"Fayl lama helin."},400);
  if(bytes.byteLength>50*1024*1024)return json({error:"Faylku aad buu u weyn yahay (ugu badnaan 50 MB)."},413);
  const wav=wavChunks(bytes);
  const parts=wav?wav.chunks:[{bytes,startSec:0}];
  try{
    const pieces=[];
    for(const part of parts){
      const out=await env.AI.run(WHISPER,{audio:toB64(part.bytes),task:"transcribe",vad_filter:false,condition_on_previous_text:false});
      const segs=Array.isArray(out?.segments)?out.segments:[];
      if(segs.length)for(const s of segs)pieces.push({sec:part.startSec+(Number(s.start)||0),text:s.text});
      else if(out?.text)pieces.push({sec:part.startSec,text:out.text});
    }
    const segments=groupSegments(pieces);
    if(!segments.length||segments.map(s=>s.text).join(" ").trim().length<10)
      return json({error:"Codka muuqaalka lama maqlin. Fayl kale dooro."},400);
    return json({id:b64urlEncode({segments}),durationSec:Math.round(wav?.durationSec||0)});
  }catch{return json({error:"Transcript-ka lama soo saari karin. Mar kale isku day."},502);}
}
export async function onRequestOptions(){return new Response(null,{headers:CORS});}
