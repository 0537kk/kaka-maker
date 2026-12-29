#!/usr/bin/env node
import {maintenanceTick,backupCycle,MaintenanceError} from '../src/maintenance.js';
import {BackupError} from '../src/backup.js';
const invalid=()=>{throw new MaintenanceError('invalid_usage','使用 tick --db <绝对现有数据库> --confirm-maintenance，或 backup-cycle --data-dir <绝对数据目录> --backup-root <独立私有目录> --confirm-service-stopped [--db <绝对数据库>] [--retain 2..100] [--confirm-prune] [--include-local-key]。');};
function parse([command,...tokens]){
 const c=command==='tick'?{required:['--db','--confirm-maintenance'],values:['--db'],flags:['--confirm-maintenance']}:
 command==='backup-cycle'?{required:['--data-dir','--backup-root','--confirm-service-stopped'],values:['--data-dir','--backup-root','--db','--retain'],flags:['--confirm-service-stopped','--confirm-prune','--include-local-key']}:null;
 if(!c)invalid();const a=Object.create(null);
 for(let i=0;i<tokens.length;i++){const k=tokens[i];if(Object.hasOwn(a,k))invalid();if(c.flags.includes(k))a[k]=true;else if(c.values.includes(k)&&i+1<tokens.length&&!tokens[i+1].startsWith('--'))a[k]=tokens[++i];else invalid();}
 if(c.required.some(k=>!Object.hasOwn(a,k))||a['--retain']!==undefined&&!/^\d{1,3}$/.test(a['--retain']))invalid();
 return {command,a};
}
try{
 const {command,a}=parse(process.argv.slice(2));
 if(process.env.KAKA_MAINTENANCE_ENABLED!=='true')throw new MaintenanceError('maintenance_disabled','维护默认停用，须显式启用。');
 const result=command==='tick'?maintenanceTick({dbPath:a['--db'],confirmMaintenance:a['--confirm-maintenance']}):backupCycle({dataDir:a['--data-dir'],dbPath:a['--db'],backupRoot:a['--backup-root'],confirmServiceStopped:a['--confirm-service-stopped'],includeLocalKey:!!a['--include-local-key'],retain:a['--retain']===undefined?7:Number(a['--retain']),confirmPrune:!!a['--confirm-prune']});
 // Fixed metadata only. No paths, data, keys or exception details.
 process.stdout.write(JSON.stringify({ok:result.result!=='failed',command,...result})+'\n');if(result.result==='failed')process.exitCode=1;
}catch(e){process.stderr.write(JSON.stringify({ok:false,error:e instanceof MaintenanceError||e instanceof BackupError?{code:e.code,message:e.message}:{code:'maintenance_failed',message:'维护未完成，请检查权限、数据库及留存状态；不会自动重试外部订单。'}})+'\n');process.exitCode=1;}
