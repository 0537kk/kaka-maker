#!/usr/bin/env node
import {createBackup,verifyBackup,restoreBackup,BackupError} from '../src/backup.js';
function parse(argv){
 const [command,...tokens]=argv;
 const contract={
  create:{required:['--data-dir','--out','--confirm-service-stopped'],value:['--data-dir','--out','--db'],flag:['--confirm-service-stopped','--include-local-key']},
  verify:{required:['--backup'],value:['--backup'],flag:[]},
  restore:{required:['--backup','--out'],value:['--backup','--out'],flag:[]},
 }[command];
 if(!contract)throw new BackupError('invalid_usage','使用 create --data-dir <绝对路径> --out <新绝对目录> --confirm-service-stopped [--db <绝对路径>] [--include-local-key]，或 verify --backup <绝对目录>，或 restore --backup <绝对目录> --out <新绝对目录>。');
 const args=Object.create(null);
 for(let i=0;i<tokens.length;i++){
  const k=tokens[i];
  if(Object.hasOwn(args,k))throw new BackupError('invalid_usage','不允许重复选项。');
  if(contract.flag.includes(k))args[k]=true;
  else if(contract.value.includes(k)&&i+1<tokens.length&&!tokens[i+1].startsWith('--'))args[k]=tokens[++i];
  else throw new BackupError('invalid_usage','不支持的选项或缺少绝对路径。');
 }
 if(contract.required.some(k=>!Object.hasOwn(args,k)))throw new BackupError('invalid_usage','缺少必要的绝对路径或明确停服确认。');
 return {command,args};
}
try{
 const {command,args}=parse(process.argv.slice(2));
 const manifest=command==='create'?createBackup({dataDir:args['--data-dir'],dbPath:args['--db'],out:args['--out'],confirmServiceStopped:args['--confirm-service-stopped'],includeLocalKey:!!args['--include-local-key']}):
  command==='verify'?verifyBackup({backup:args['--backup']}):restoreBackup({backup:args['--backup'],out:args['--out']});
 // No original paths, filenames, payload bytes or secret values are printed.
 const warnings=['环境变量、外置密钥文件及其他部署配置不在备份中，请单独安全保存。'];
 if(manifest.local_key.present&&!manifest.local_key.included)warnings.push('默认本地 .ai-secret.key 已排除；恢复原加密 AI 凭据前须另行安全保存并提供正确密钥。');
 if(manifest.local_key.included)warnings.push('备份包含敏感本地加密密钥，请保持私有并离线安全保存。');
 process.stdout.write(JSON.stringify({ok:true,command,schema_version:manifest.schema_version,created_at:manifest.created_at,db_user_version:manifest.db_user_version,
  file_count:manifest.files.length,directory_count:manifest.directories.length,local_key:manifest.local_key,warnings})+'\n');
}catch(e){
 const error=e instanceof BackupError?{code:e.code,message:e.message}:{code:'backup_failed',message:'备份或恢复未完成；请检查配置、权限及停机状态。'};
 process.stderr.write(JSON.stringify({ok:false,error})+'\n');process.exitCode=1;
}
