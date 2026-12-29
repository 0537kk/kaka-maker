#!/usr/bin/env node
// Public installation metadata only; never reads credentials or sends a request.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url), root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const {validateProfile}=require('../desktop/electron/server-profile.cjs');
try{
 const args=process.argv.slice(2), map={};
 for(let i=0;i<args.length;i+=2){if(!['--label','--origin','--output'].includes(args[i])||!args[i+1]||map[args[i]]!==undefined)throw Error('用法：--label 机构名称 --origin https://服务域名 --output 新建目录');map[args[i]]=args[i+1];}
 if(Object.keys(map).length!==3)throw Error('必须同时明确提供 --label、--origin、--output。');
 const brand=JSON.parse(fs.readFileSync(path.join(root,'desktop/brand.json'),'utf8'));
 const profile=validateProfile({schema:1,product_id:brand.product_id,label:map['--label'],origin:map['--origin']},brand);
 if(!profile.origin.startsWith('https://'))throw Error('机构分发配置必须使用 HTTPS；本机开发回环地址不生成机构分发包。');
 const dest=path.resolve(map['--output']),parent=path.dirname(dest),st=fs.lstatSync(parent);
 if(!st.isDirectory()||st.isSymbolicLink()||fs.realpathSync(parent)!==parent)throw Error('请选择真实已存在的父目录，不接受符号链接。');
 const readme='机构连接配置（不含密码、Token 或证书）\n\n仅通过机构可信渠道分发。应用登录页 → 机构服务设置 → 导入 institution-connection.json → 先匿名检查、核对真实域名及版本 → 明确确认并重启后登录。此检查只验证 HTTPS 及服务响应，不证明机构身份或正式部署验收。请勿关闭系统证书校验。\n';
 const files=[['institution-connection.json',JSON.stringify(profile,null,2)+'\n'],['使用说明.txt',readme]];
 fs.mkdirSync(dest,{mode:0o700});try{for(const [name,content] of files)fs.writeFileSync(path.join(dest,name),content,{flag:'wx',mode:0o600});}catch(err){for(const [name] of files)try{fs.unlinkSync(path.join(dest,name));}catch{};try{fs.rmdirSync(dest);}catch{};throw err;}
 console.log('已生成仅含公开连接地址的机构安装配置。没有发送网络请求，也没有部署服务。');
}catch(e){console.error(e.message||'无法生成连接配置。');process.exitCode=1;}
