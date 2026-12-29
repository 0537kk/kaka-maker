// Bounded single-sheet CSV/OOXML input. No files are extracted to disk.
import yauzl from 'yauzl';
import {SaxesParser} from 'saxes';
import {HttpError} from './crud.js';
export const BATCH_MAX_ROWS=100, BATCH_MAX_FILE=1024*1024;
const MAX_XML=8*1024*1024, MAX_ENTRIES=16, MAX_CELL=1024;
const main='http://schemas.openxmlformats.org/spreadsheetml/2006/main',
 rel='http://schemas.openxmlformats.org/package/2006/relationships',
 docrel='http://schemas.openxmlformats.org/officeDocument/2006/relationships',
 ct='http://schemas.openxmlformats.org/package/2006/content-types';
export const ACCOUNT_SHEET_HEADERS=Object.freeze({
 create:Object.freeze(['phone','name','role','account_expires_at']),
 assign_class:Object.freeze(['user_id','class_id']),
 renew_account_expiry:Object.freeze(['user_id','account_expires_at']),
 disable:Object.freeze(['user_id'])
});
export const EXPORT_HEADERS=Object.freeze(['user_id','phone','name','role','status','account_expires_at']);
const invalid=()=>new HttpError(400,'表格格式无效或包含不支持的结构','invalid_account_sheet');
const limit=()=>new HttpError(400,'表格大小、行数或内容超出限制','account_sheet_limit');
function decode(buf,bom=false){
 try{
  const s=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(buf);
  return bom&&s.startsWith('\ufeff')?s.slice(1):s;
 }catch{throw invalid();}
}
export function decodeAccountSheetBase64(s){
 if(typeof s!=='string'||!s.length||s.length>Math.ceil(BATCH_MAX_FILE/3)*4||!/^([A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(s))throw invalid();
 const b=Buffer.from(s,'base64');if(b.length>BATCH_MAX_FILE)throw limit();
 if(b.toString('base64')!==s)throw invalid();return b;
}
function csvRows(buf){
 const s=decode(buf,true);let field='',row=[],out=[],quoted=false,closed=false,atFieldStart=true;
 const add=()=>{if(field.length>MAX_CELL||row.length>=8)throw limit();row.push(field);field='';closed=false;atFieldStart=true;};
 const finish=()=>{add();out.push(row);row=[];if(out.length>BATCH_MAX_ROWS+1)throw limit();};
 for(let i=0;i<s.length;i++){
  const c=s[i];if(c==='\0')throw invalid();
  if(quoted){if(c==='"'){if(s[i+1]==='"'){field+='"';i++;}else{quoted=false;closed=true;}}else field+=c;continue;}
  if(c===','){add();continue;}
  if(c==='\r'||c==='\n'){if(c==='\r'){if(s[i+1]!=='\n')throw invalid();i++;}finish();continue;}
  if(closed)throw invalid();
  if(c==='"'){if(!atFieldStart)throw invalid();quoted=true;atFieldStart=false;continue;}
  field+=c;atFieldStart=false;
  if(field.length>MAX_CELL)throw limit();
 }
 if(quoted)throw invalid();
 if(row.length||field||closed||!atFieldStart)finish();
 return out;
}
const names=new Set(['[Content_Types].xml','_rels/.rels','docProps/core.xml','docProps/app.xml','docProps/custom.xml','xl/workbook.xml','xl/_rels/workbook.xml.rels','xl/sharedStrings.xml','xl/styles.xml','xl/theme/theme1.xml']);
const sheetName=n=>typeof n==='string'&&/^xl\/worksheets\/sheet[1-9][0-9]{0,4}\.xml$/.test(n);
const knownName=n=>names.has(n)||sheetName(n);
const crcTable=Uint32Array.from({length:256},(_,i)=>{let n=i;for(let k=0;k<8;k++)n=(n&1)?0xedb88320^(n>>>1):n>>>1;return n>>>0;});
function crc32(bytes){let c=0xffffffff;for(const b of bytes)c=(crcTable[(c^b)&255]^(c>>>8))>>>0;return (c^0xffffffff)>>>0;}
async function unzip(buf){
 return new Promise((resolve,reject)=>{
  yauzl.fromBuffer(buf,{lazyEntries:true,decodeStrings:true,validateEntrySizes:true,strictFileNames:true,autoClose:true},(error,zip)=>{
   if(error)return reject(invalid());const found=new Map();let total=0,done=false;
   const fail=(e)=>{if(done)return;done=true;try{zip.close();}catch{}reject(e instanceof HttpError?e:invalid());};
   if(zip.entryCount<4||zip.entryCount>MAX_ENTRIES)return fail(limit());
   zip.on('error',fail);zip.on('end',()=>{if(!done){done=true;resolve(found);}});
   zip.on('entry',e=>{
    try{
     const n=e.fileName,mode=(e.externalFileAttributes>>>16)&0xf000;
     if(!knownName(n)||found.has(n)||/[\\\u0000-\u001f]/.test(n)||mode!==0&&mode!==0x8000||e.isEncrypted()||![0,8].includes(e.compressionMethod))throw invalid();
     if(!Number.isSafeInteger(e.uncompressedSize)||e.uncompressedSize<1||e.uncompressedSize>MAX_XML||total+e.uncompressedSize>MAX_XML)throw limit();
     total+=e.uncompressedSize;
     zip.openReadStream(e,(err,stream)=>{
      if(err)return fail(err);let size=0;const chunks=[];
      stream.on('error',fail);stream.on('data',part=>{size+=part.length;if(size>e.uncompressedSize||size>MAX_XML){stream.destroy();return fail(limit());}chunks.push(part);});
      stream.on('end',()=>{if(done)return;const b=Buffer.concat(chunks,size);if(size!==e.uncompressedSize||crc32(b)!==(e.crc32>>>0))return fail(invalid());found.set(n,b);zip.readEntry();});
     });
    }catch(e){fail(e);}
   });zip.readEntry();
  });
 });
}
// Saxes handles XML namespaces, entities, quoting and malformed documents.
// Reject all DTD/PI declarations and limit structural complexity.
function xml(buf,onOpen,onClose,onText=()=>{}){
 if(!buf)throw invalid();let depth=0,nodes=0;
 const p=new SaxesParser({xmlns:true});
 p.on('doctype',()=>{throw invalid();});p.on('processinginstruction',()=>{throw invalid();});
 p.on('error',()=>{throw invalid();});p.on('opentag',tag=>{if(++depth>64||++nodes>120000||Object.keys(tag.attributes).length>80)throw limit();onOpen(tag,depth);});
 p.on('closetag',tag=>{onClose(tag,depth);depth--;});p.on('text',t=>onText(t,depth));p.on('cdata',()=>{throw invalid();});
 try{p.write(decode(buf,true)).close();}catch(e){throw e instanceof HttpError?e:invalid();}
}
function attr(tag,local,uri=''){
 const matching=Object.values(tag.attributes).filter(a=>a.local===local&&a.uri===uri);
 if(matching.length>1)throw invalid();return matching[0]?.value;
}
function checkContent(buf,entries){
 const seen=new Set(),expected={
  'xl/workbook.xml':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml',
  'xl/sharedStrings.xml':'application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml',
  'xl/styles.xml':'application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml',
  'xl/theme/theme1.xml':'application/vnd.openxmlformats-officedocument.theme+xml',
  'docProps/core.xml':'application/vnd.openxmlformats-package.core-properties+xml',
  'docProps/app.xml':'application/vnd.openxmlformats-officedocument.extended-properties+xml',
  'docProps/custom.xml':'application/vnd.openxmlformats-officedocument.custom-properties+xml'
 };
 const worksheetType='application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml';
 const actualType=n=>sheetName(n)?worksheetType:expected[n];
 const overrides=new Set();
 xml(buf,(tag,depth)=>{
  if(depth===1){if(tag.local!=='Types'||tag.uri!==ct)throw invalid();return;}
  if(depth!==2||tag.uri!==ct||!['Default','Override'].includes(tag.local))throw invalid();
  const type=attr(tag,'ContentType')||'';
  if(tag.local==='Override'){
   const part=attr(tag,'PartName')||'',name=part.slice(1);
   if(!part.startsWith('/')||!knownName(name)||!entries.has(name)||type!==actualType(name)||seen.has(part))throw invalid();
   seen.add(part);overrides.add(name);
  }else{
   const ext=attr(tag,'Extension');
   const allowed={rels:'application/vnd.openxmlformats-package.relationships+xml',xml:'application/xml'};
   if(!Object.hasOwn(allowed,ext)||type!==allowed[ext]||seen.has(ext))throw invalid();seen.add(ext);
  }
 },()=>{});
 for(const n of entries.keys())if(actualType(n)&&!overrides.has(n))throw invalid();
 if(!overrides.has('xl/workbook.xml')||!seen.has('rels'))throw invalid();
}
function relationships(buf,kind){
 const list=new Map(),allowed=kind==='root'?new Set(['officeDocument','metadata/core-properties','extended-properties','custom-properties']):new Set(['worksheet','sharedStrings','styles','theme']);
 xml(buf,(tag,depth)=>{
  if(depth===1){if(tag.local!=='Relationships'||tag.uri!==rel)throw invalid();return;}
  if(depth!==2||tag.local!=='Relationship'||tag.uri!==rel)throw invalid();
  const id=attr(tag,'Id'),type=attr(tag,'Type'),target=attr(tag,'Target'),mode=attr(tag,'TargetMode');
  if(!id||list.has(id)||mode&&mode!=='Internal'||!type||!target||target.includes('%')||target.includes('..')||target.includes('\\')||/[?#:\u0000-\u001f]/.test(target))throw invalid();
  const suffix=type.startsWith(docrel+'/')?type.slice(docrel.length+1):type==='http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties'?'metadata/core-properties':'';
  if(!allowed.has(suffix))throw invalid();
  const actual=target.startsWith('/')?target.slice(1):kind==='root'?target:'xl/'+target;
  if(!knownName(actual))throw invalid();
  list.set(id,{suffix,actual});
 },()=>{});
 return list;
}
function workbook(buf,rels){
 let sheets=[];
 xml(buf,(tag,depth)=>{
  if(depth===1&&!(tag.uri===main&&tag.local==='workbook'))throw invalid();
  if(tag.uri===main&&['definedName','externalReferences','pivotCaches','customWorkbookViews','webPublishing'].includes(tag.local))throw invalid();
  if(tag.uri===main&&tag.local==='sheet'){
   const state=attr(tag,'state'),rid=attr(tag,'id',docrel),entry=rels.get(rid);
   if(depth!==3||state&&state!=='visible'||entry?.suffix!=='worksheet'||!sheetName(entry.actual))throw invalid();
   sheets.push(entry.actual);
  }
 },()=>{});
 if(sheets.length!==1)throw invalid();return sheets[0];
}
function sharedStrings(buf){
 if(!buf)return [];
 const result=[];let inside=false,inText=false,value='';
 xml(buf,(tag,depth)=>{
  if(tag.uri!==main)throw invalid();
  if(depth===1&&tag.local!=='sst')throw invalid();
  if(tag.local==='si'){if(depth!==2||inside)throw invalid();inside=true;value='';}
  else if(tag.local==='t'){if(!inside||inText)throw invalid();inText=true;}
  else if(!['sst','r','rPr','rFont','charset','family','b','i','strike','outline','shadow','condense','extend','color','sz','u','vertAlign','scheme'].includes(tag.local))throw invalid();
 },tag=>{
  if(tag.local==='t')inText=false;
  if(tag.local==='si'){if(value.length>MAX_CELL||result.length>=10000)throw limit();result.push(value);inside=false;}
 },t=>{if(inText){value+=t;if(value.length>MAX_CELL)throw limit();}else if(t.trim())throw invalid();});
 return result;
}
function worksheet(buf,shared){
 const result=[];let lastRow=0,record=null,cell=null,textKind=null,seenSheetData=false,insideSheetData=false;
 const flags=new Set(['worksheet','sheetPr','outlinePr','pageSetUpPr','dimension','sheetViews','sheetView','pane','selection','sheetFormatPr','cols','col','sheetData','row','c','v','is','t','r','rPr','rFont','charset','family','b','i','strike','outline','shadow','condense','extend','color','sz','u','vertAlign','scheme','pageMargins','pageSetup','printOptions','headerFooter','oddHeader','oddFooter','evenHeader','evenFooter','firstHeader','firstFooter','sheetProtection','autoFilter','filterColumn','filters','filter']);
 xml(buf,(tag,depth)=>{
  if(tag.uri!==main||!flags.has(tag.local))throw invalid();
  if(depth===1&&tag.local!=='worksheet')throw invalid();
  if(tag.local==='col'&&['1','true'].includes(attr(tag,'hidden')))throw invalid();
  if(tag.local==='sheetData'){if(depth!==2||seenSheetData)throw invalid();seenSheetData=insideSheetData=true;}
  if(tag.local==='row'){
   const rn=attr(tag,'r');if(!insideSheetData||record||!/^[1-9][0-9]*$/.test(rn||'')||Number(rn)<=lastRow)throw invalid();
   if(!Number.isSafeInteger(Number(rn))||Number(rn)>BATCH_MAX_ROWS+1)throw limit();
   while(result.length<Number(rn)-1)result.push([]);
   lastRow=Number(rn);
   if(attr(tag,'hidden')==='1'||attr(tag,'hidden')==='true')throw invalid();
   record=[];
  }
  if(tag.local==='c'){
   if(!record||cell)throw invalid();
   const match=/^([A-H])([1-9][0-9]*)$/.exec(attr(tag,'r')||''),type=attr(tag,'t')||'n';
   if(!match||Number(match[2])!==lastRow||!['n','s','inlineStr','str'].includes(type))throw invalid();
   const col=match[1].charCodeAt(0)-65;if(col<record.length)throw invalid();
   cell={col,type,v:'',inline:'',valueSeen:false,inlineSeen:false};
  }
  if(tag.local==='v'){if(!cell||cell.valueSeen||cell.type==='inlineStr'||textKind)throw invalid();cell.valueSeen=true;textKind='v';}
  if(tag.local==='is'){if(!cell||cell.type!=='inlineStr'||cell.inlineSeen)throw invalid();cell.inlineSeen=true;}
  if(tag.local==='t'){if(!cell||cell.type!=='inlineStr'||!cell.inlineSeen||textKind)throw invalid();textKind='inline';}
 },tag=>{
  const n=tag.local;
  if(n==='v'||n==='t')textKind=null;
  if(n==='c'){
   let v=cell.type==='inlineStr'?cell.inline:cell.v;
   if(cell.type==='s'){if(!/^(0|[1-9][0-9]*)$/.test(v)||!Number.isSafeInteger(Number(v))||Number(v)>=shared.length)throw invalid();v=shared[Number(v)];}
   if(cell.type==='n'&&v!==''&&!/^[0-9]+$/.test(v))throw invalid();
   while(record.length<cell.col)record.push('');
   record.push(v);cell=null;
  }
  if(n==='row'){result.push(record);record=null;}
  if(n==='sheetData')insideSheetData=false;
 },t=>{if(textKind&&cell){cell[textKind]+=t;if(cell[textKind].length>MAX_CELL)throw limit();}else if(t.trim()&&insideSheetData)throw invalid();});
 if(!seenSheetData)throw invalid();return result;
}
async function xlsxRows(buf){
 const entries=await unzip(buf);
 checkContent(entries.get('[Content_Types].xml'),entries);
 const roots=relationships(entries.get('_rels/.rels'),'root'),rels=relationships(entries.get('xl/_rels/workbook.xml.rels'),'workbook');
 const office=[...roots.values()].filter(x=>x.suffix==='officeDocument');
 if(office.length!==1||office[0].actual!=='xl/workbook.xml')throw invalid();
 for(const {actual} of [...roots.values(),...rels.values()])if(!entries.has(actual))throw invalid();
 const sheet=workbook(entries.get('xl/workbook.xml'),rels);
 if([...entries.keys()].filter(sheetName).length!==1||!entries.has(sheet)||[...rels.values()].filter(x=>x.suffix==='worksheet').length!==1)throw invalid();
 if(entries.has('xl/sharedStrings.xml')!==[...rels.values()].some(x=>x.suffix==='sharedStrings'&&x.actual==='xl/sharedStrings.xml'))throw invalid();
 for(const [name,content] of entries)if(!['[Content_Types].xml','_rels/.rels','xl/_rels/workbook.xml.rels','xl/workbook.xml',sheet,'xl/sharedStrings.xml'].includes(name)){
  // Optional metadata/styles/theme are never interpreted, but still strictly
  // parse every XML package part to reject DTD/invalid expanded content.
  xml(content,()=>{},()=>{});
 }
 return worksheet(entries.get(sheet),sharedStrings(entries.get('xl/sharedStrings.xml')));
}
export async function parseAccountSheet(buf,format,operation){
 const headers=typeof operation==='string'&&Object.hasOwn(ACCOUNT_SHEET_HEADERS,operation)?ACCOUNT_SHEET_HEADERS[operation]:null;if(!headers||!Buffer.isBuffer(buf)||buf.length>BATCH_MAX_FILE)throw invalid();
 const matrix=format==='csv'?csvRows(buf):format==='xlsx'?await xlsxRows(buf):null;
 if(!matrix||matrix.length<2||matrix[0].length!==headers.length||headers.some((h,i)=>matrix[0][i]!==h))throw invalid();
 return matrix.slice(1).map((cells,i)=>{
  if(cells.length>headers.length)throw invalid();
  const data=Object.fromEntries(headers.map((h,j)=>{
   const value=cells[j]??'';
   if(h==='account_expires_at')return [h,value===''?null:value];
   if(h==='user_id'||h==='class_id')return [h,/^[1-9][0-9]*$/.test(value)&&Number.isSafeInteger(Number(value))?Number(value):value];
   return [h,value];
  }));
  return {row:i+2,data};
 });
}
// CSV's leading apostrophe neutralizes common spreadsheet formula triggers,
// including after invisible/whitespace prefixes. OOXML explicitly marks text.
function csvCell(value){
 let s=String(value??'');if(/^[\s\p{Cf}]*[=+\-@\u2212]/u.test(s)||/^[\t\r\n]/.test(s))s="'"+s;
 return '"'+s.replaceAll('"','""')+'"';
}
const escapeXml=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
function safeExportCell(v){const s=String(v??'');if(s.length>MAX_CELL||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff\p{Cs}]/u.test(s))throw new HttpError(409,'存在无法安全导出的字段，请先修正记录','account_export_invalid');return s;}
function zipStore(files){
 const local=[],central=[];let offset=0;
 for(const [n,source] of Object.entries(files)){
  const name=Buffer.from(n),b=Buffer.from(source),crc=crc32(b);
  const l=Buffer.alloc(30);l.writeUInt32LE(0x04034b50);l.writeUInt16LE(20,4);l.writeUInt16LE(0x0800,6);l.writeUInt32LE(crc,14);l.writeUInt32LE(b.length,18);l.writeUInt32LE(b.length,22);l.writeUInt16LE(name.length,26);
  const c=Buffer.alloc(46);c.writeUInt32LE(0x02014b50);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt16LE(0x0800,8);c.writeUInt32LE(crc,16);c.writeUInt32LE(b.length,20);c.writeUInt32LE(b.length,24);c.writeUInt16LE(name.length,28);c.writeUInt32LE(offset,42);
  local.push(l,name,b);central.push(c,name);offset+=l.length+name.length+b.length;
 }
 const centralSize=central.reduce((a,b)=>a+b.length,0),end=Buffer.alloc(22),count=Object.keys(files).length;
 end.writeUInt32LE(0x06054b50);end.writeUInt16LE(count,8);end.writeUInt16LE(count,10);end.writeUInt32LE(centralSize,12);end.writeUInt32LE(offset,16);
 return Buffer.concat([...local,...central,end]);
}
export function writeAccountSheet(format,headers,records=[]){
 const matrix=[headers,...records].map(r=>r.map(safeExportCell));
 if(format==='csv')return Buffer.from('\ufeff'+matrix.map(r=>r.map(csvCell).join(',')).join('\r\n')+'\r\n');
 if(format!=='xlsx')throw invalid();
 const sheet='<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="'+main+'"><sheetData>'+matrix.map((r,i)=>'<row r="'+(i+1)+'">'+r.map((v,j)=>'<c r="'+String.fromCharCode(65+j)+(i+1)+'" t="inlineStr"><is><t xml:space="preserve">'+escapeXml(v)+'</t></is></c>').join('')+'</row>').join('')+'</sheetData></worksheet>';
 return zipStore({
  '[Content_Types].xml':'<?xml version="1.0"?><Types xmlns="'+ct+'"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
  '_rels/.rels':'<?xml version="1.0"?><Relationships xmlns="'+rel+'"><Relationship Id="rId1" Type="'+docrel+'/officeDocument" Target="xl/workbook.xml"/></Relationships>',
  'xl/workbook.xml':'<?xml version="1.0"?><workbook xmlns="'+main+'" xmlns:r="'+docrel+'"><sheets><sheet name="Accounts" sheetId="1" r:id="rId1"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels':'<?xml version="1.0"?><Relationships xmlns="'+rel+'"><Relationship Id="rId1" Type="'+docrel+'/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
  'xl/worksheets/sheet1.xml':sheet
 });
}
