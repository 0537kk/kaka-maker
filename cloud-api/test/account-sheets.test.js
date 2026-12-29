import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import yauzl from 'yauzl';
import {ACCOUNT_SHEET_HEADERS,parseAccountSheet,writeAccountSheet,decodeAccountSheetBase64} from '../src/account-sheet.js';

const header=ACCOUNT_SHEET_HEADERS.create;
const values=['13912345678','Synthetic "Name", 中文','student','2099-01-01T00:00:00.000Z'];
function extract(buffer){
 return new Promise((resolve,reject)=>yauzl.fromBuffer(buffer,{lazyEntries:true},(e,zip)=>{
  if(e)return reject(e);const out=new Map();
  zip.on('error',reject);zip.on('end',()=>resolve(out));
  zip.on('entry',entry=>zip.openReadStream(entry,(err,stream)=>{
   if(err)return reject(err);const chunks=[];stream.on('error',reject);stream.on('data',p=>chunks.push(p));stream.on('end',()=>{out.set(entry.fileName,Buffer.concat(chunks));zip.readEntry();});
  }));zip.readEntry();
 }));
}
// Independent synthetic ZIP construction supports ordinary DEFLATE and bad
// archives with duplicate entries, altered CRCs, traversal and huge expansion.
function compressedZip(entries,{corruptCrc=false}={}){
 let offset=0;const parts=[],directory=[];
 for(const [name,b] of entries){
  const n=Buffer.from(name),raw=Buffer.from(b),payload=zlib.deflateRawSync(raw),crc=zlib.crc32(raw)>>>0;
  const h=Buffer.alloc(30),d=Buffer.alloc(46);
  h.writeUInt32LE(0x04034b50);h.writeUInt16LE(20,4);h.writeUInt16LE(8,8);h.writeUInt32LE(corruptCrc?(crc^1)>>>0:crc,14);h.writeUInt32LE(payload.length,18);h.writeUInt32LE(raw.length,22);h.writeUInt16LE(n.length,26);
  d.writeUInt32LE(0x02014b50);d.writeUInt16LE(20,4);d.writeUInt16LE(20,6);d.writeUInt16LE(8,10);d.writeUInt32LE(corruptCrc?(crc^1)>>>0:crc,16);d.writeUInt32LE(payload.length,20);d.writeUInt32LE(raw.length,24);d.writeUInt16LE(n.length,28);d.writeUInt32LE(offset,42);
  parts.push(h,n,payload);directory.push(d,n);offset+=h.length+n.length+payload.length;
 }
 const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(directory.reduce((n,b)=>n+b.length,0),12);end.writeUInt32LE(offset,16);
 return Buffer.concat([...parts,...directory,end]);
}
const normal=()=>writeAccountSheet('xlsx',header,[values]);
const reason=e=>['invalid_account_sheet','account_sheet_limit'].includes(e.code);
const read=b=>parseAccountSheet(b,'xlsx','create');
test('actual CSV and OOXML text sheet roundtrip, DEFLATE plus sharedStrings ordinary workbook support',async()=>{
 for(const fmt of ['csv','xlsx']){
  const file=writeAccountSheet(fmt,header,[values]),result=await parseAccountSheet(file,fmt,'create');
  assert.deepEqual(result,[{row:2,data:Object.fromEntries(header.map((h,i)=>[h,values[i]]))}]);
 }
 const entries=await extract(normal()),sheet=entries.get('xl/worksheets/sheet1.xml').toString();
 const all=[...header,...values],strings='<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'+all.map(s=>'<si><t>'+s.replaceAll('&','&amp;').replaceAll('<','&lt;')+'</t></si>').join('')+'</sst>';
 let idx=0;entries.set('xl/worksheets/sheet1.xml',Buffer.from(sheet.replace(/ t="inlineStr"><is><t xml:space="preserve">.*?<\/t><\/is>/g,()=>` t="s"><v>${idx++}</v>`)));
 entries.set('xl/sharedStrings.xml',Buffer.from(strings));
 entries.set('[Content_Types].xml',Buffer.from(entries.get('[Content_Types].xml').toString().replace('</Types>','<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>')));
 entries.set('xl/_rels/workbook.xml.rels',Buffer.from(entries.get('xl/_rels/workbook.xml.rels').toString().replace('</Relationships>','<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>')));
 const file=compressedZip([...entries]);
 assert.deepEqual((await read(file))[0].data,Object.fromEntries(header.map((h,i)=>[h,values[i]])));
});
test('XLSX formula/cache, external links, DTD, hidden sheet/row and duplicate archive path are rejected',async()=>{
 const cases=[
  ['xl/worksheets/sheet1.xml',s=>s.replace(/<c r="B2".*?<\/c>/,'<c r="B2" t="str"><f>1+1</f><v>2</v></c>')],
  ['xl/_rels/workbook.xml.rels',s=>s.replace('Target="worksheets/sheet1.xml"','TargetMode="External" Target="https://example.invalid/sheet.xml"')],
  ['xl/workbook.xml',s=>s.replace('<workbook','<!DOCTYPE workbook [<!ENTITY xxe SYSTEM "file:///private/nonexistent">]><workbook')],
  ['xl/workbook.xml',s=>s.replace('name="Accounts"','name="Accounts" state="hidden"')],
  ['xl/worksheets/sheet1.xml',s=>s.replace('<row r="2">','<row r="2" hidden="1">')],
 ];
 for(const [name,change] of cases){const entries=await extract(normal());entries.set(name,Buffer.from(change(entries.get(name).toString())));await assert.rejects(read(compressedZip([...entries])),reason);}
 const entries=[...await extract(normal())];
 await assert.rejects(read(compressedZip([...entries,entries[0]])),reason);
 await assert.rejects(read(compressedZip([...entries,['../escape.xml','<x/>']])),reason);
 await assert.rejects(read(compressedZip([...entries,['xl/vbaProject.bin','malicious fixture']])),reason);
 await assert.rejects(read(compressedZip(entries,{corruptCrc:true})),reason);
});
test('bounded expansion, row and field count; no malformed CSV or base64 silently coerced',async()=>{
 const entries=await extract(normal());entries.set('xl/styles.xml',Buffer.alloc(9*1024*1024,65));
 await assert.rejects(read(compressedZip([...entries])),reason);
 const giant=writeAccountSheet('csv',header,Array.from({length:101},()=>values));
 await assert.rejects(parseAccountSheet(giant,'csv','create'),reason);
 await assert.rejects(parseAccountSheet(Buffer.from('phone,name,role,account_expires_at\r\n13912345678,"unclosed,student,'),'csv','create'),reason);
 await assert.rejects(parseAccountSheet(Buffer.from([0xff,0x00]),'csv','create'),reason);
 assert.throws(()=>decodeAccountSheetBase64('eA'),reason);
 assert.throws(()=>decodeAccountSheetBase64('eB=='),reason);
});
test('CSV escapes dangerous spreadsheet formulas and XLSX writes literal inline strings, never formulas',async()=>{
 const dangerous=['=1+2',' +SUM(1,2)','-8','@bad','\t=bad','\u200b=bad'];
 const csv=writeAccountSheet('csv',['name'],dangerous.map(x=>[x])).toString('utf8');
 assert.ok(dangerous.every(x=>csv.includes('"\''+x.replaceAll('"','""')+'"')));
 const xml=(await extract(writeAccountSheet('xlsx',['name'],dangerous.map(x=>[x])))).get('xl/worksheets/sheet1.xml').toString();
 assert.equal((xml.match(/t="inlineStr"/g)||[]).length,7);
 assert.doesNotMatch(xml,/<f[\s>]/);assert.match(xml,/>=1\+2<\/t>/);
});
