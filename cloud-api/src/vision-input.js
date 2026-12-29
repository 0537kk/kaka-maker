// Validate a bounded, single, re-encoded PNG image. Never fetch paths/URLs or persist the supplied bytes.
import {inflateSync} from 'node:zlib';
import {HttpError} from './crud.js';
const MAX_BYTES=5*1024*1024,MAX_SIDE=2048;
const prefix='data:image/png;base64,';
const magic=Buffer.from([137,80,78,71,13,10,26,10]);
const crcTable=Uint32Array.from({length:256},(_,n)=>{
  let c=n;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);return c>>>0;
});
function crc32(buf){
  let c=0xffffffff;for(const b of buf)c=(c>>>8)^crcTable[(c^b)&255];return (c^0xffffffff)>>>0;
}
const invalid=()=>{throw new HttpError(400,'请提交单张经重新编码的有效 PNG 图片（最长边2048，最大5MB）','invalid_image');};
const safeAncillary=new Set(['gAMA','cHRM','sRGB','sBIT','pHYs','tRNS']);
export function validateVisionImage(dataUri,{generated=false}={}){
  const MAX_BYTES=generated?8*1024*1024:5*1024*1024,MAX_SIDE=generated?4096:2048;
  if(typeof dataUri!=='string'||!dataUri.startsWith(prefix)||dataUri.length>prefix.length+Math.ceil(MAX_BYTES/3)*4)invalid();
  const encoded=dataUri.slice(prefix.length);
  // Node Buffer accepts malformed base64 by default; require a canonical representation.
  if(!encoded||encoded.length%4||!(/^[A-Za-z0-9+/]+={0,2}$/).test(encoded))invalid();
  const buf=Buffer.from(encoded,'base64');
  if(buf.length>MAX_BYTES||buf.length<45||buf.toString('base64')!==encoded||!buf.subarray(0,8).equals(magic))invalid();
  let offset=8,width,height,colorType,channels,seenPalette=false,paletteEntries=0,seenData=false,dataEnded=false,seenEnd=false,count=0,payloadSize=0;
  const idats=[],ancillarySeen=new Set();
  while(offset<buf.length){
    if(++count>2048||offset+12>buf.length)invalid();
    const length=buf.readUInt32BE(offset),end=offset+12+length;
    if(length>MAX_BYTES||end>buf.length)invalid();
    const nameBytes=buf.subarray(offset+4,offset+8);
    if(!nameBytes.every(x=>x>=65&&x<=90||x>=97&&x<=122))invalid();
    const type=nameBytes.toString('ascii');
    if(crc32(buf.subarray(offset+4,offset+8+length))!==buf.readUInt32BE(offset+8+length))invalid();
    const data=buf.subarray(offset+8,offset+8+length);
    if(count===1&&type!=='IHDR')invalid();
    if(type==='IHDR'){
      if(count!==1||length!==13)invalid();
      width=data.readUInt32BE(0);height=data.readUInt32BE(4);colorType=data[9];
      channels=({0:1,2:3,3:1,4:2,6:4})[colorType];
      // Browser canvas encodes non-interlaced eight-bit PNG; reject uncommon encodings
      // and excessive decompression rather than accepting arbitrary payloads.
      if(!width||!height||width>MAX_SIDE||height>MAX_SIDE||!channels||data[8]!==8||data[10]!==0||data[11]!==0||data[12]!==0)invalid();
    }else if(type==='PLTE'){
      if(seenPalette||seenData||!length||length%3||length>768||[0,4].includes(colorType))invalid();seenPalette=true;paletteEntries=length/3;
    }else if(type==='IDAT'){
      if(dataEnded||colorType===3&&!seenPalette)invalid();
      seenData=true;idats.push(data);payloadSize+=length;
    }else if(type==='IEND'){
      if(!seenData||length!==0||end!==buf.length)invalid();seenEnd=true;
    }else{
      // Reject metadata/free-form ancillary chunks (EXIF, text, embedded profiles,
      // animation or unknown extensions); these are not needed for a canvas PNG.
      if(!safeAncillary.has(type)||seenData||ancillarySeen.has(type))invalid();
      ancillarySeen.add(type);
      // Only standard-sized chromaticity/transparency hints are needed. Do not
      // permit arbitrary bytes disguised as a known ancillary chunk.
      if(type==='gAMA'&&(length!==4||data.readUInt32BE(0)===0||seenPalette))invalid();
      if(type==='cHRM'&&(length!==32||seenPalette))invalid();
      if(type==='sRGB'&&(length!==1||data[0]>3||seenPalette))invalid();
      if(type==='sBIT'){
        const size=colorType===3?3:channels;
        if(length!==size||seenPalette||!data.every(x=>x>=1&&x<=8))invalid();
      }
      if(type==='pHYs'&&(length!==9||data[8]>1))invalid();
      if(type==='tRNS'){
        if(colorType===0&&(length!==2||data.readUInt16BE(0)>255)||colorType===2&&(length!==6||[0,2,4].some(i=>data.readUInt16BE(i)>255))||
          colorType===3&&(!seenPalette||length<1||length>paletteEntries)||[4,6].includes(colorType))invalid();
      }
    }
    if(seenData&&type!=='IDAT')dataEnded=true;
    offset=end;if(seenEnd)break;
  }
  if(!seenEnd||!payloadSize)invalid();
  const stride=width*channels+1,expected=stride*height;
  try{
    const inflated=inflateSync(Buffer.concat(idats,payloadSize),{maxOutputLength:expected,info:true});
    if(inflated.buffer.length!==expected||inflated.engine.bytesWritten!==payloadSize)invalid();
    for(let p=0;p<expected;p+=stride)if(inflated.buffer[p]>4)invalid();
  }catch{invalid();}
  return {width,height,bytes:buf.length};
}
