// New connections use exact, deployment-approved HTTPS origins. Only test fixtures may use loopback.
import {HttpError} from './crud.js';

export const customProvider = id => typeof id === 'string' && /^custom-[a-z0-9][a-z0-9-]{0,31}$/.test(id);
export function approvedConnection(base, provider) {
  const url = new URL(base);
  const hosts = new Set((process.env.KAKA_AI_ALLOWED_HOSTS || 'api.openai.com')
    .split(',').map(s => s.trim().toLowerCase()).filter(Boolean));
  if (provider === 'deepseek') hosts.add('api.deepseek.com');
  if (provider === 'doubao') hosts.add('ark.cn-beijing.volces.com');
  if (process.env.NODE_ENV === 'test' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname)) return base;
  if (url.protocol !== 'https:' || !hosts.has(url.host)) {
    throw new HttpError(400, '请使用部署允许的 HTTPS 主机，其他主机须由部署人员加入 KAKA_AI_ALLOWED_HOSTS', 'unapproved_ai_host');
  }
  return base;
}
