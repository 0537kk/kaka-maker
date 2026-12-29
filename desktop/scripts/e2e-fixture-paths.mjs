// Only call after fixture user has authenticated. Resolve the actual verified account
// directory rather than assuming the old userData/projects or runtime/home layout.
import fs from 'node:fs';
import path from 'node:path';

export async function fixtureAccountPaths(window, fixtureUserData) {
  const workspacePath=(await window.evaluate(()=>window.kaka.app.info())).paths?.projects;
  if(!workspacePath||!path.isAbsolute(workspacePath))throw new Error('已验证账号未返回有效工作区路径');
  const projects=fs.realpathSync(workspacePath);
  const fixtureRoot=fs.realpathSync(fixtureUserData);
  const relative=path.relative(fixtureRoot,projects);
  if(!relative||relative.startsWith('..')||path.isAbsolute(relative))throw new Error('工作区不在本次测试的隔离用户目录内');
  // An old packaged .app with a shared root is not proof that this feature works.
  if(!relative.startsWith('accounts'+path.sep)||path.basename(projects)!=='projects')throw new Error('请重新构建当前账号隔离版本的桌面端，拒绝验收旧共享工作区');
  const account=path.dirname(projects);
  return {account,projects,hermesHome:path.join(account,'hermes-runtime','hermes-home'),trashFiles:path.join(account,'trash','files'),modelPreference:path.join(account,'model-preference.json'),reasoningPreference:path.join(account,'reasoning-preference.json')};
}
