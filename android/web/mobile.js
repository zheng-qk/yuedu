/* Runs before the desktop UI module. All API requests stay inside this app. */
(() => {
  if (!globalThis.structuredClone) globalThis.structuredClone = value => JSON.parse(JSON.stringify(value));
  if (!Object.hasOwn) Object.hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
  if (!Array.prototype.at) Object.defineProperty(Array.prototype, 'at', {value(index) {index = Math.trunc(index) || 0; return this[index < 0 ? this.length + index : index];}});
  if (!AbortSignal.timeout) AbortSignal.timeout = ms => {const controller = new AbortController(); setTimeout(() => controller.abort(), ms); return controller.signal;};
  if (localStorage.getItem('page') === 'art') localStorage.setItem('page', 'library');
  document.addEventListener('click', event => {
    const image = event.target.closest?.('img');
    if (!image || image.closest('label')?.querySelector('input[type=checkbox]')) return;
    const url = new URL(image.currentSrc || image.src, location.href);
    if (url.origin !== location.origin || !/^\/(assets\/[A-Za-z0-9._-]+|references\/\d+)$/.test(url.pathname)) return;
    event.preventDefault();event.stopImmediatePropagation();NativeStudio.previewImage(url.pathname);
  }, true);
  const pending = new Map(), original = globalThis.fetch.bind(globalThis); let serial = 0;
  window.__nativeResult = (id, status, body) => {const request = pending.get(id); if (!request) return; pending.delete(id); clearTimeout(request.timer); request.resolve(new Response(body, {status, headers: {'Content-Type':'application/json'}}));};
  globalThis.fetch = (url, options = {}) => {
    const target = new URL(typeof url === 'string' ? url : url.url, location.href);
    if (target.origin !== location.origin || !target.pathname.startsWith('/api/')) return original(url, options);
    return new Promise((resolve, reject) => {
      const id = 'r-' + (++serial), timer = setTimeout(() => {pending.delete(id); reject(Error('本机操作超时，请查看任务状态后重试'));}, target.pathname.includes('/sync/') || target.pathname === '/api/jobs' ? 900000 : 180000);
      pending.set(id, {resolve, reject, timer});
      try {NativeStudio.request(id, options.method || 'GET', target.pathname, options.body || '');} catch (error) {clearTimeout(timer); pending.delete(id); reject(error);}
    });
  };
  const call = async (url, data) => {const response = await fetch(url, data === undefined ? {} : {method:'POST', body:JSON.stringify(data)}); const body = await response.json(); if (!response.ok) throw Error(body.error || '操作失败'); return body;};
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
  let busy = false, stamp = '', mounted = null;
  function notice(message) {const toast = document.getElementById('toast'); if (toast) {toast.textContent = message; toast.classList.add('visible'); setTimeout(() => toast.classList.remove('visible'), 7000);}}
  async function paint() {
    const mount = document.getElementById('mobile-panel'); if (!mount || busy || document.hidden) return;
    busy = true;
    try {
      const state = await call('/api/mobile/status'), a = state.mobile.auth, u = state.mobile.update, s = state.mobile.sync;
      const b=state.mobile.background||{};
      const key = JSON.stringify([a, u, s, b, state.mobile.localGoogle]);
      if (mount === mounted && key === stamp) return; mounted = mount; stamp = key;
      mount.innerHTML = `<div class="row space-between"><h3>连接与更新</h3><span class="tag">${escape(state.mobile.version)}</span></div><hr class="divider">
        <div class="row space-between"><strong>${s.executor === 'computer' ? '电脑优先' : '本机执行'}</strong><span class="tag">${s.online ? '电脑已连接' : '电脑未连接'}</span></div>
        ${s.running ? '<p class="operation-status">'+escape(s.message)+'</p>' : ''}${s.error ? '<p class="mobile-error" role="alert">'+escape(s.error)+'</p>' : ''}
        <div class="mobile-actions"><button data-mobile="sync-start" ${s.running ? 'disabled' : ''}>${s.running ? '正在合并…' : '立即同步'}</button><button data-mobile="mode-toggle" data-mode="${s.mode === 'auto' ? 'phone' : 'auto'}">${s.mode === 'auto' ? '改为本机执行' : '改为电脑优先'}</button><button data-mobile="sync-toggle" aria-pressed="${s.autoSync}" data-enabled="${!s.autoSync}">自动同步：${s.autoSync ? '开' : '关'}</button></div>
        <p class="latest-sync">最新同步：${s.lastSync ? escape(new Date(s.lastSync).toLocaleString('zh-CN')) : '尚未同步'}</p>
        ${s.conflicts.length ? `<p>有 ${s.conflicts.length} 处旧冲突，合并时采用手机当前内容。</p>` : ''}
        <hr class="divider"><div class="row space-between"><strong>本机 Google Gemini</strong><span class="tag">${state.mobile.localGoogle ? '已配置' : '未配置'}</span></div>
        <details id="google-settings"><summary>更换配置</summary><form id="mobile-google-form"><label>项目 ID<input name="project" required autocomplete="off"></label><label>API Key<input name="key" required type="password" autocomplete="off"></label><button class="small">保存</button></form></details>
        <hr class="divider"><div class="row space-between"><strong>本机 GPT 订阅</strong><span class="tag">${a.signedIn ? '已授权' : '待授权'}</span></div>
        ${a.status==='error' || /网络|暂时不可用/.test(a.message||'') ? '<p class="mobile-error" role="alert">'+escape(a.message)+'</p>' : ''}
        ${a.status === 'waiting' || a.status === 'exchanging' ? `<p class="operation-status">${a.status==='waiting'?'等待网页确认':'正在保存授权…'}</p><div class="mobile-auth-code">${escape(a.code)}</div><div class="row"><button data-mobile="auth-open">复制验证码并打开登录页 ↗</button><button data-mobile="auth-check">确认授权结果</button></div>` : a.status === 'starting' ? '<p class="operation-status">正在获取验证码…</p>' : `<button class="account-action" data-mobile="auth-start">${a.signedIn ? '重新授权' : '开始 GPT 授权'}</button>`}
        <hr class="divider"><div class="row space-between"><strong>安装包更新</strong>${u.source?'<span class="tag">'+escape(u.source)+'</span>':''}</div>
        ${u.status!=='idle'?'<p class="operation-status">'+escape(u.message)+'</p>':''}
        <div class="mobile-actions"><button data-mobile="update-check" ${u.status === 'checking' || u.status === 'downloading' ? 'disabled' : ''}>检查更新</button>${u.status === 'available' || u.status === 'ready' ? '<button class="primary" data-mobile="update-install">下载安装更新</button>' : ''}</div>
        <hr class="divider"><div class="row space-between"><strong>后台任务</strong><span class="tag">${b.batteryExempt&&!b.restricted?'电池限制已解除':'需要设置'}</span></div><button class="account-action" data-mobile="background-settings">允许后台完成任务</button>
        <hr class="divider"><strong>书架与声音</strong><div class="mobile-actions"><button data-mobile="backup-export">导出备份</button><button data-mobile="backup-import">导入备份</button><button data-mobile="tts-settings">语音设置</button><button data-mobile="session-reset">新建助手会话</button></div>`;

    } catch (error) {notice(error.message);} finally {busy = false;}
  }
  document.addEventListener('click', async event => {
    const button = event.target.closest('[data-mobile]'); if (!button) return; event.preventDefault(); button.disabled = true;
    const routes = {'vpn-settings':'network/settings', 'background-settings':'background/settings', 'auth-start':'auth/start', 'auth-open':'auth/open', 'auth-check':'auth/check', 'update-check':'update/check', 'update-install':'update/install', 'backup-export':'backup/export', 'backup-import':'backup/import', 'tts-settings':'tts/settings', 'session-reset':'session/reset', 'sync-start':'sync/start','mode-toggle':'sync/options','sync-toggle':'sync/options','sync-resolve':'sync/resolve'};
    const data = button.dataset.mobile === 'mode-toggle' ? {mode:button.dataset.mode} : button.dataset.mobile === 'sync-toggle' ? {autoSync:button.dataset.enabled === 'true'} : button.dataset.mobile === 'sync-resolve' ? {id:button.dataset.id,choice:button.dataset.choice} : {};
    try {await call('/api/mobile/' + routes[button.dataset.mobile], data); stamp = ''; await paint(); if (button.dataset.mobile === 'session-reset') notice('新助手会话已建立，书籍和聊天记录保留。');} catch (error) {notice(error.message);} finally {button.disabled = false;}
  });
  document.addEventListener('submit', async event => {
    if (event.target.id !== 'mobile-google-form') return; event.preventDefault(); event.stopImmediatePropagation();
    try {await call('/api/mobile/google', Object.fromEntries(new FormData(event.target))); notice('Google 配置已保存'); stamp = ''; await paint();} catch (error) {notice(error.message);}
  }, true);
  // Don't repaint credential inputs while the user edits them.
  setInterval(() => {if (!document.activeElement?.closest('#google-settings')) void paint();}, 2000);
  new MutationObserver(() => {if (document.getElementById('mobile-panel') !== mounted) void paint();}).observe(document.documentElement, {childList:true, subtree:true});
  window.addEventListener('error', event => {if (!document.getElementById('app')?.textContent.trim()) notice('界面加载失败：' + event.message);});
})();
