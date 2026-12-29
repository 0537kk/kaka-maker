// 桌面运行时思考配置单测：不启动进程，只验证生成到 Hermes 网关的安全配置。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { HermesRuntime } = require('../electron/hermes-runtime.cjs');
const TOKEN = 'session-token-for-unit-test-only-0123456789';

function runtime(modelConfig) {
  const rt = new HermesRuntime({ userData: '/tmp/kaka-reasoning-unit-unused', modelConfig });
  rt.modelPort = 19999;
  return rt;
}
function flashConfig(overrides = {}) {
  return {
    mode: 'deepseek', provider: 'deepseek', id: 'kaka-chat', label: 'DeepSeek · deepseek-flash',
    upstreamModel: 'deepseek-flash', supportsReasoning: true, reasoning: { thinking: true, effort: 'medium' },
    gatewayBaseUrl: 'http://127.0.0.1:8787/api/org/ai/hermes/v1', token: TOKEN,
    ...overrides,
  };
}

test('不支持思考的模型不写 agent 段，也不会把请求误标成思考模式', () => {
  const rt = runtime(flashConfig({ upstreamModel: 'deepseek-chat', supportsReasoning: false, reasoning: null }));
  const model = rt._modelProfile();
  assert.equal(model.upstreamModel, 'deepseek-chat');
  assert.equal(model.supportsReasoning, false);
  assert.equal(model.reasoning, null);
  const yaml = rt._renderConfig(model);
  assert.match(yaml, /default: "deepseek-chat"/);
  assert.equal(yaml.includes('agent:'), false);
  assert.deepEqual(rt.status().reasoning, null);
});

test('DeepSeek Flash 按实际模型标识启动，思考与强度写入 Hermes 配置，令牌仅引用变量', () => {
  for (const [effort, expected] of [['minimal', 'minimal'], ['low', 'low'], ['medium', 'medium'], ['high', 'high'], ['xhigh', 'xhigh']]) {
    const rt = runtime(flashConfig({ reasoning: { thinking: true, effort } }));
    const model = rt._modelProfile();
    assert.equal(model.model, 'kaka-chat');
    assert.equal(model.upstreamModel, 'deepseek-flash');
    assert.equal(model.supportsReasoning, true);
    assert.deepEqual(model.reasoning, { thinking: true, effort });
    const yaml = rt._renderConfig(model);
    assert.match(yaml, /default: "deepseek-flash"/);
    assert.match(yaml, /api_key: "\$\{KAKA_GATEWAY_TOKEN\}"/);
    assert.match(yaml, new RegExp(`agent:\\n  reasoning_effort: "${expected}"`));
    assert.equal(yaml.includes(TOKEN), false);
    const status = rt.status();
    assert.equal(JSON.stringify(status).includes(TOKEN), false);
    assert.deepEqual(status.reasoning, { thinking: true, effort });
  }
});

test('关闭思考发送 none，让 Hermes 明确下发 disabled；无效或缺失强度回退 low', () => {
  const off = runtime(flashConfig({ reasoning: { thinking: false, effort: 'xhigh' } }));
  assert.deepEqual(off._modelMeta().reasoning, { thinking: false, effort: 'xhigh' });
  assert.match(off._renderConfig(off._modelProfile()), /agent:\n  reasoning_effort: "none"/);
  for (const reasoning of [undefined, null, {}, { thinking: true, effort: 'ultra' }, { thinking: true, effort: 42 }]) {
    const rt = runtime(flashConfig({ reasoning }));
    assert.deepEqual(rt._modelMeta().reasoning, { thinking: true, effort: 'low' });
  }
});

test('豆包真实模型走云端代理，但绝不继承 DeepSeek 的思考参数或 8192 预算', () => {
  const rt = runtime(flashConfig({
    mode: 'doubao', provider: 'doubao', label: '豆包 · doubao-seed-1-6-250615', upstreamModel: 'doubao-seed-1-6-250615',
    // 即使配置被误标为支持思考，运行时也只允许 DeepSeek 下发思考设置。
    supportsReasoning: true, reasoning: { thinking: true, effort: 'high' },
  }));
  const model = rt._modelProfile();
  assert.equal(model.demo, false);
  assert.equal(model.mode, 'doubao');
  assert.equal(model.provider, 'doubao');
  assert.equal(model.modelLabel, '豆包 · doubao-seed-1-6-250615');
  assert.equal(model.upstreamModel, 'doubao-seed-1-6-250615');
  assert.equal(model.supportsReasoning, false);
  assert.equal(model.reasoning, null);
  const yaml = rt._renderConfig(model);
  assert.match(yaml, /default: "doubao-seed-1-6-250615"/);
  assert.match(yaml, /max_tokens: 2048/);
  assert.match(yaml, /api_key: "\$\{KAKA_GATEWAY_TOKEN\}"/);
  assert.equal(yaml.includes('agent:'), false);
  assert.equal(yaml.includes('reasoning_effort'), false);
  assert.equal(yaml.includes(TOKEN), false);
  const meta = rt.status();
  assert.equal(meta.provider, 'doubao');
  assert.equal(meta.supportsReasoning, false);
  assert.equal(meta.reasoning, null);
  assert.equal(JSON.stringify(meta).includes(TOKEN), false);
});

test('本地演示与凭据不完整的配置总是回退 kaka-local，不透传真实供应商配置', () => {
  for (const cfg of [
    null,
    { mode: 'hermes-local-demo', provider: 'local', id: 'kaka-local' },
    flashConfig({ gatewayBaseUrl: 'not-a-url' }),
    flashConfig({ token: 'short' }),
    flashConfig({ provider: 'other' }),
    flashConfig({ mode: 'doubao' }),
    flashConfig({ upstreamModel: null, mode: 'doubao', provider: 'doubao' }),
  ]) {
    const rt = runtime(cfg);
    const profile = rt._modelProfile();
    assert.equal(profile.demo, true);
    assert.equal(profile.model, 'kaka-local');
    assert.equal(profile.supportsReasoning, false);
    assert.equal(profile.reasoning, null);
    assert.equal(profile.token, null);
    const yaml = rt._renderConfig(profile);
    assert.match(yaml, /default: "kaka-local"/);
    assert.equal(yaml.includes('agent:'), false);
    assert.equal(yaml.includes(TOKEN), false);
  }
});
