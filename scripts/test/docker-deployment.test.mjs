import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const scratch=t=>{const p=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'kaka-docker-test-')));t.after(()=>fs.rmSync(p,{recursive:true,force:true}));return p};
const envOnly=()=>Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('KAKA_')&&!k.startsWith('COMPOSE_')));
const token=()=>crypto.randomBytes(40).toString('hex');
test('Compose templates isolate the internal API, proxy trust, secret files and persistent storage',t=>{
 const dir=scratch(t),server=path.join(dir,'server.env'),boot=path.join(dir,'bootstrap.env'),mirror=path.join(dir,'mirror'),tls=path.join(dir,'tls'),keys=path.join(dir,'keys');
 fs.mkdirSync(mirror);fs.mkdirSync(tls);fs.mkdirSync(keys);fs.writeFileSync(server,'KAKA_JWT_SECRET='+token()+'\n');fs.writeFileSync(boot,'KAKA_BOOTSTRAP_ADMIN_PHONE=13888889990\n');
 const available=spawnSync('docker',['compose','version'],{encoding:'utf8'});
 if(available.error||available.status!==0){assert.ok(fs.existsSync(path.join(root,'docker-compose.yml')));t.skip('Compose CLI not installed; static file existence checked');return}
 const result=spawnSync('docker',['compose','--project-directory',root,'-f',path.join(root,'docker-compose.yml'),'--profile','init','--profile','ops','config','--format','json'],{cwd:root,env:{...envOnly(),KAKA_DOCKER_SERVER_ENV_FILE:server,KAKA_DOCKER_BOOTSTRAP_ENV_FILE:boot,KAKA_DOCKER_RUNTIME_DIR:mirror,KAKA_DOCKER_TLS_DIR:tls},encoding:'utf8',timeout:15000});
 assert.equal(result.status,0,result.stderr);
 const cfg=JSON.parse(result.stdout),api=cfg.services.api,proxy=cfg.services.proxy,bootstrap=cfg.services.bootstrap,ops=cfg.services.ops;
 assert.ok(api&&proxy&&bootstrap&&ops);assert.equal(api.environment.NODE_ENV,'production');
 assert.equal(api.environment.KAKA_TRUSTED_PROXY_CIDRS,proxy.networks.kaka.ipv4_address+'/32');
 assert.equal(api.environment.HOST,api.networks.kaka.ipv4_address);
 assert.ok(!api.ports?.length);assert.equal(proxy.ports.length,1);assert.equal(proxy.ports[0].host_ip,'127.0.0.1');assert.equal(proxy.ports[0].target,8443);
 assert.ok(api.healthcheck&&api.read_only);assert.equal(bootstrap.network_mode,'none');assert.ok(!bootstrap.ports?.length);
 assert.equal(ops.network_mode,'none');assert.equal(ops.environment.KAKA_JWT_SECRET,undefined);assert.equal(ops.environment.KAKA_MAINTENANCE_ENABLED,'true');assert.equal(ops.volumes.length,2);assert.ok(!ops.ports?.length);
 assert.equal(api.environment.KAKA_BOOTSTRAP_ADMIN_PHONE,undefined);
 assert.equal(bootstrap.environment.KAKA_BOOTSTRAP_ADMIN_PHONE,'13888889990');
 assert.equal(api.environment.KAKA_DATA_DIR,'/var/lib/kaka-cloud');
 assert.ok(api.volumes.some(v=>v.type==='volume'&&v.target==='/var/lib/kaka-cloud'));
 assert.ok(api.volumes.some(v=>v.type==='volume'&&v.target==='/var/lib/kaka-backups'));
 assert.ok(api.volumes.some(v=>v.type==='bind'&&v.target==='/srv/kaka-runtime'&&v.read_only));
 assert.ok(proxy.volumes.some(v=>v.target==='/etc/nginx/tls'&&v.read_only));
 const override=spawnSync('docker',['compose','--project-directory',root,'-f',path.join(root,'docker-compose.yml'),'-f',path.join(root,'deploy/docker/compose.keys.example.yml'),'--profile','init','--profile','ops','config','--format','json'],{cwd:root,env:{...envOnly(),KAKA_DOCKER_SERVER_ENV_FILE:server,KAKA_DOCKER_BOOTSTRAP_ENV_FILE:boot,KAKA_DOCKER_RUNTIME_DIR:mirror,KAKA_DOCKER_TLS_DIR:tls,KAKA_DOCKER_KEYS_DIR:keys},encoding:'utf8',timeout:15000});
 assert.equal(override.status,0,override.stderr);const merged=JSON.parse(override.stdout).services;
 for(const service of ['api','bootstrap'])assert.ok(merged[service].volumes.some(v=>v.target==='/run/kaka-keys'&&v.read_only));
 assert.ok(!merged.ops.volumes.some(v=>v.target==='/run/kaka-keys'));
 assert.ok(merged.api.volumes.some(v=>v.target==='/var/lib/kaka-cloud'));

});
test('production bootstrap explicitly confirms a fresh private volume; existing data never reinitializes',t=>{
 const dir=scratch(t),data=path.join(dir,'data');fs.mkdirSync(data,{mode:0o700});
 const db=path.join(data,'kaka.sqlite'),script=path.join(root,'deploy/docker/bootstrap.mjs');
 const env={...envOnly(),NODE_ENV:'production',HOST:'172.30.235.10',PORT:'8787',KAKA_DATA_DIR:data,KAKA_DB:db,KAKA_TRUSTED_PROXY_CIDRS:'172.30.235.20/32',KAKA_JWT_SECRET:token(),KAKA_BOOTSTRAP_ADMIN_PHONE:'13888889990',KAKA_BOOTSTRAP_ADMIN_PASSWORD:'SyntheticOnly!'+token(),KAKA_BOOTSTRAP_ADMIN_NAME:'Synthetic Admin',KAKA_SMS_MODE:'disabled',KAKA_PAYMENT_MODE:'disabled'};
 const run=(extra={})=>spawnSync(process.execPath,[script],{env:{...env,...extra},cwd:root,encoding:'utf8',timeout:20000});
 assert.notEqual(run().status,0);assert.ok(!fs.existsSync(db));
 const cloud=path.join(data,'cloud');fs.mkdirSync(cloud);fs.writeFileSync(path.join(cloud,'private-fixture'),'do not destroy');
 assert.notEqual(run({KAKA_DOCKER_BOOTSTRAP_CONFIRM:'I_CONFIRM_NEW_EMPTY_DATABASE'}).status,0);assert.ok(!fs.existsSync(db));
 fs.unlinkSync(path.join(cloud,'private-fixture'));
 const first=run({KAKA_DOCKER_BOOTSTRAP_CONFIRM:'I_CONFIRM_NEW_EMPTY_DATABASE'});assert.equal(first.status,0,first.stderr);
 const database=new DatabaseSync(db,{readOnly:true});try{
 const row=database.prepare("SELECT role,org_id,account_expires_at,must_change_password FROM users").all();
 assert.equal(row.length,1);assert.equal(row[0].role,'platform_admin');assert.equal(row[0].org_id,null);assert.equal(row[0].account_expires_at,null);assert.equal(row[0].must_change_password,1);
 assert.equal(database.prepare('PRAGMA user_version').get().user_version,33);
 }finally{database.close()}
 const before=crypto.createHash('sha256').update(fs.readFileSync(db)).digest('hex');
 assert.notEqual(run({KAKA_DOCKER_BOOTSTRAP_CONFIRM:'I_CONFIRM_NEW_EMPTY_DATABASE'}).status,0);
 assert.equal(crypto.createHash('sha256').update(fs.readFileSync(db)).digest('hex'),before);
});
test('Docker build context and nginx template exclude runtime secrets and spoofed proxy headers',()=>{
 const ignore=fs.readFileSync(path.join(root,'.dockerignore'),'utf8'),dockerfile=fs.readFileSync(path.join(root,'Dockerfile'),'utf8'),nginx=fs.readFileSync(path.join(root,'deploy/docker/nginx.conf'),'utf8');
 assert.match(ignore,/^\*\*/m);assert.match(ignore,/\*\*\/\.env\*/);assert.match(ignore,/\*\*\/\*\.sqlite/);
 assert.match(dockerfile,/npm ci --omit=dev/);assert.match(dockerfile,/USER node/);assert.match(dockerfile,/chmod -R a=rX \/opt\/kaka/);assert.doesNotMatch(dockerfile,/COPY (?:\.|engine\/)/);
 assert.match(nginx,/proxy_set_header X-Forwarded-For \$remote_addr;/);assert.match(nginx,/proxy_set_header X-Forwarded-Proto https;/);assert.match(nginx,/proxy_set_header Forwarded "";/);assert.match(nginx,/proxy_buffering off;/);
 assert.doesNotMatch(nginx,/\$request_uri|\$http_authorization|\$http_cookie|\$proxy_add_x_forwarded_for/);
});
