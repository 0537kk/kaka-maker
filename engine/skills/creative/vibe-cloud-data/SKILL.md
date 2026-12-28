---
name: vibe-cloud-data
description: Persist each visitor's data on a published webpage.
version: 1.3.0
author: 阿飞
license: MIT
platforms: [linux, macos, windows]
metadata:
  hermes:
    tags: [vibe, cloud-data, html]
    related_skills: [p5js]
---

# 作品云数据

网页发布后，把数据记在魔法学院。口头一律叫 **云数据**。不要 Firebase、不要自己建库。

这是按 **作品 + 访问者钥匙** 存的薄存储：同一把 `vk` 在同一个 `key` 下只有一条，再写会覆盖自己那条。`GET` 返回该 key 下所有人的 `items`。数据结构、要不要列表展示，都按用户这句话里的需求来，不要预设玩法。

## 何时用

由用户需求判断。发布之后，如果页面还需要把数据记下来、换设备或别人打开同一作品时还用得上，再用云数据。

## 何时不用

- 只在这台电脑玩玩、刷新还在：用 `localStorage`
- 本机预览还没有作品 ID：先 `localStorage`，发布后再走云数据
- 用户没要求持久化或跨次打开仍可见：不要接云数据

## 怎么存

- 读：`GET {apiBase}/api/public/works/{workId}/cloud/{key}`
- 写：`POST {apiBase}/api/public/works/{workId}/cloud/{key}`
- `key`：字母开头的短英文名，按这份数据的含义自己起
- `set`：写入 JSON `value`（覆盖自己那条）
- `bump`：把自己那条里的数字 +1（或 +`n`）

```json
{ "op": "set", "value": {}, "vk": "设备钥匙", "name": "" }
```

```json
{ "op": "bump", "n": 1, "vk": "设备钥匙", "name": "" }
```

返回 `{ key, items: [{ actorId, actorLabel, value, number, updatedAt }] }`。

只处理自己的数据时，用 `actorId === 'v' + afeiCloud.vk()` 取出那一条。需要列出所有人时再遍历 `items`。展示任何别人写的字段都用 `textContent`。

每人每条大约最多 4KB；每个 key 最多约 500 条。改列表类数据时读出自己的 value，改完再整份 `set`。

## 页面里怎么接上

不要给不需要云数据的页面加这段。需要时才复制下面整段（含 `onReady`）。

```html
<script>
(function () {
  function vk() {
    var k = 'afei_cloud_vk'
    var v = ''
    try { v = localStorage.getItem(k) || '' } catch (e) {}
    if (!v) {
      v = 'v' + Math.random().toString(36).slice(2) + Date.now().toString(36)
      try { localStorage.setItem(k, v) } catch (e) {}
    }
    return v
  }
  function fromPath() {
    var m = String(location.pathname || '').match(/\/api\/public\/works\/(\d+)/)
    return m ? m[1] : ''
  }
  function fromQuery() {
    var q = location.search || ''
    var m = q.match(/[?&]workId=(\d+)/)
    return m ? m[1] : ''
  }
  window.AFEI_CLOUD = window.AFEI_CLOUD || {}
  var readyFns = []
  var readyFired = false
  function fireReady() {
    if (readyFired || !workId()) return
    readyFired = true
    for (var i = 0; i < readyFns.length; i++) {
      try { readyFns[i]() } catch (e) {}
    }
  }
  window.addEventListener('message', function (ev) {
    var d = ev && ev.data
    if (!d || d.type !== 'afei-cloud') return
    window.AFEI_CLOUD.workId = d.workId
    window.AFEI_CLOUD.apiBase = d.apiBase
    fireReady()
  })
  function apiBase() {
    if (fromPath()) return location.origin
    if (window.AFEI_CLOUD && window.AFEI_CLOUD.apiBase) return window.AFEI_CLOUD.apiBase
    return 'https://api.aimagc.cn'
  }
  function workId() {
    return fromPath() || fromQuery() || (window.AFEI_CLOUD && window.AFEI_CLOUD.workId) || ''
  }
  window.afeiCloud = {
    vk: vk,
    ready: function () { return !!workId() },
    onReady: function (fn) {
      if (typeof fn !== 'function') return
      if (workId()) {
        try { fn() } catch (e) {}
        return
      }
      readyFns.push(fn)
    },
    get: function (key) {
      var id = workId()
      if (!id) return Promise.resolve({ key: key, items: [] })
      return fetch(apiBase() + '/api/public/works/' + id + '/cloud/' + encodeURIComponent(key), {
        cache: 'no-store'
      }).then(function (r) { return r.json() })
    },
    set: function (key, value, name) {
      var id = workId()
      if (!id) return Promise.resolve({ key: key, items: [] })
      return fetch(apiBase() + '/api/public/works/' + id + '/cloud/' + encodeURIComponent(key), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ op: 'set', value: value, vk: vk(), name: name || '' })
      }).then(function (r) { return r.json() })
    },
    bump: function (key, name) {
      var id = workId()
      if (!id) return Promise.resolve({ key: key, items: [] })
      return fetch(apiBase() + '/api/public/works/' + id + '/cloud/' + encodeURIComponent(key), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ op: 'bump', n: 1, vk: vk(), name: name || '' })
      }).then(function (r) { return r.json() })
    }
  }
  if (workId()) fireReady()
})()
</script>
```

业务代码必须这样接（缺一行就会踩坑）：

```javascript
function refresh() {
  // 内部按 afeiCloud.ready() 分流：未就绪 → localStorage；就绪 → afeiCloud.get(...)
}

refresh() // 本机预览立刻可读本地
afeiCloud.onReady(function () {
  // 分享页晚一点才注入 workId，这里再拉一次云端，才能看到别人已经写好的数据
  refresh()
})
```

## 必踩坑（魔法留言板 2026-08）

分享页宿主是在 iframe **加载完成之后**才 `postMessage({ type: 'afei-cloud', workId, apiBase })`。
页面脚本第一次跑时 `afeiCloud.ready()` 几乎一定是 false。

如果只在启动时 `refresh()` 一次、收到消息后不重拉：

- 首屏走了 `localStorage` 空列表
- 云端其实已有留言/分数，用户「重新进入页面却看不到大家的数据」

正确做法：复制上面带 `onReady` 的模板，并在业务里 `afeiCloud.onReady(refresh)`。
不要自己再写一套残缺的 `message` 监听却忘了重拉。

本机预览没有作品 ID 时继续用 `localStorage`。浏览器直接打开 OSS 裸链接收不到 `afei-cloud`，也会一直本地兜底——全班共享请从 App 分享页打开。

玩家身份由服务端识别，不要用页面里的 `name` 冒充：桌面端登录后记学员名，分享页和外链一律记为「访客」。`vk` 只用来区分同一台未登录设备。

## 注意

- 只实现用户要的那类数据，不要额外发明共享玩法
- 不要把密码、token 写入云数据；写入的内容打开作品的人可以看见
