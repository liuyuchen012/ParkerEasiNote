/* ============================================================
   AgoraIn 平台接入
   · 统一登录：默认走主站 /sso/login（后端即 auth.615mc.cn 聚合登录服务）
     用 iframe + postMessage 取回平台 JWT；平台来源校验只放行主站来源
   · agorain.615mc.cn 资源库（/api/v4/drive）与平台 AI 额度
   · 令牌只保存在本机浏览器；不内嵌任何服务端
   ============================================================ */
(function(){
  'use strict';

  var CFG = (window.EN10_CONFIG && window.EN10_CONFIG.platform) || {};
  var DEFAULT_BASE = String(CFG.base || 'https://agorain.615mc.cn').replace(/\/+$/, '');
  var DEFAULT_SSO = String(CFG.ssoUrl || 'https://agorain.615mc.cn/sso/login?embed=1');
  var KEYS = {
    token: 'easi_platform_token',
    user: 'easi_platform_user',
    base: 'easi_platform_base',
    sso: 'easi_platform_sso',
    dsh: 'easi_platform_dsh',
    mode: 'easi_ai_mode'
  };

  var listeners = [];
  var loginPromise = null;
  var mePromise = null;
  var dshPromise = null;

  function esc(s){
    return String(s == null ? '' : s).replace(/[&<>"']/g, function(ch){
      return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[ch];
    });
  }
  function read(key){
    try{ return localStorage.getItem(key) || ''; }catch(e){ return ''; }
  }
  function write(key, value){
    try{ localStorage.setItem(key, value); }catch(e){}
  }
  function drop(key){
    try{ localStorage.removeItem(key); }catch(e){}
  }
  function parse(raw){
    if(!raw) return null;
    try{ return JSON.parse(raw); }catch(e){ return null; }
  }
  function clone(o){
    try{ return JSON.parse(JSON.stringify(o)); }catch(e){ return o; }
  }
  function makeError(message, code, status){
    var e = new Error(message || '请求失败');
    e.code = code || '';
    e.status = status || 0;
    return e;
  }
  function errorFromResponse(res, text){
    var data = parse(text);
    var msg = '';
    var code = '';
    if(data){
      if(typeof data.error === 'string') msg = data.error;
      else if(data.error && (data.error.message || data.error.type)){
        msg = data.error.message || data.error.type;
        code = data.error.code || data.error.type || '';
      }
      else if(data.message) msg = data.message;
      if(!code && data.code) code = data.code;
    }
    if(!msg) msg = '请求失败（HTTP ' + res.status + '）';
    var err = makeError(msg, code, res.status);
    err.data = data;
    return err;
  }

  /* ---------------- 配置 ---------------- */
  function config(){
    var base = read(KEYS.base) || DEFAULT_BASE;
    var sso = read(KEYS.sso) || DEFAULT_SSO;
    return {
      enabled: CFG.enabled !== false,
      base: String(base).replace(/\/+$/, ''),
      ssoUrl: sso
    };
  }
  function setConfig(base, ssoUrl){
    if(base != null){
      var b = String(base).trim().replace(/\/+$/, '');
      if(b) write(KEYS.base, b); else drop(KEYS.base);
    }
    if(ssoUrl != null){
      var s = String(ssoUrl).trim();
      if(s) write(KEYS.sso, s); else drop(KEYS.sso);
    }
    emit();
  }
  function absoluteUrl(path){
    if(/^https?:\/\//i.test(path)) return path;
    var base = config().base;
    return base + (String(path).charAt(0) === '/' ? path : '/' + path);
  }

  /* ---------------- 登录态 ---------------- */
  function authToken(){
    return read(KEYS.token);
  }
  function currentUser(){
    return parse(read(KEYS.user));
  }
  function setUser(user){
    if(user) write(KEYS.user, JSON.stringify(user));
    else drop(KEYS.user);
  }
  function clearDsh(){
    drop(KEYS.dsh);
    dshPromise = null;
  }
  function clearAuth(){
    drop(KEYS.token);
    setUser(null);
    clearDsh();
    emit();
  }
  function isLoggedIn(){
    return !!authToken();
  }
  function authState(){
    return { loggedIn: !!authToken(), user: currentUser(), config: config() };
  }
  function emit(){
    var s = authState();
    listeners.slice().forEach(function(fn){
      try{ fn(s); }catch(e){}
    });
  }
  function onStateChange(fn){
    if(typeof fn !== 'function') return function(){};
    listeners.push(fn);
    return function(){
      listeners = listeners.filter(function(x){ return x !== fn; });
    };
  }

  /* ---------------- HTTP ---------------- */
  function api(path, opts){
    opts = opts || {};
    var headers = {};
    if(opts.headers) Object.keys(opts.headers).forEach(function(k){ headers[k] = opts.headers[k]; });
    if(opts.auth !== false && authToken()) headers.Authorization = 'Bearer ' + authToken();
    var body = opts.body;
    if(opts.json !== undefined){
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.json);
    }
    return fetch(absoluteUrl(path), {
      method: opts.method || 'GET',
      headers: headers,
      body: body,
      signal: opts.signal,
      cache: opts.cache || 'no-store'
    }).then(function(res){
      return res.text().then(function(text){
        if(!res.ok) throw errorFromResponse(res, text);
        if(!text) return null;
        var data = parse(text);
        return data == null ? text : data;
      });
    });
  }

  function fetchBlob(path, opts){
    opts = opts || {};
    var headers = {};
    if(authToken()) headers.Authorization = 'Bearer ' + authToken();
    return fetch(absoluteUrl(path), { headers: headers, signal: opts.signal }).then(function(res){
      if(!res.ok){
        return res.text().then(function(text){ throw errorFromResponse(res, text); });
      }
      return res.blob();
    });
  }

  /* ---------------- 当前用户 ---------------- */
  function refreshMe(){
    if(!authToken()) return Promise.reject(makeError('请先登录 AgoraIn 账号', 'login_required'));
    if(mePromise) return mePromise;
    mePromise = api('/api/v4/auth/me', { cache: 'no-store' }).then(function(me){
      setUser(me);
      emit();
      return me;
    }, function(err){
      if(err && err.status === 401) clearAuth();
      throw err;
    });
    mePromise = mePromise.then(function(r){
      mePromise = null;
      return r;
    }, function(e){
      mePromise = null;
      throw e;
    });
    return mePromise;
  }

  /* ---------------- 聚合登录（主站 /sso/login iframe，后端 auth.615mc.cn） ---------------- */
  function allowedMessageOrigins(){
    var out = [];
    function add(u){
      try{
        var o = new URL(u, location.href).origin;
        if(o && out.indexOf(o) < 0) out.push(o);
      }catch(e){}
    }
    add(config().ssoUrl);
    add('https://auth.615mc.cn');
    add('https://agorain.615mc.cn');
    return out;
  }

  function login(){
    if(config().enabled === false){
      return Promise.reject(makeError('平台接入已关闭', 'platform_disabled'));
    }
    if(loginPromise) return loginPromise;

    loginPromise = new Promise(function(resolve, reject){
      var done = false;
      var allowed = allowedMessageOrigins();
      var overlay = document.createElement('div');
      overlay.className = 'pf-sso-overlay';
      overlay.innerHTML =
        '<div class="pf-sso-card">' +
          '<div class="pf-sso-head">' +
            '<div class="pf-sso-brand">' +
              '<img class="pf-sso-logo" src="assets/img/favicon.svg" alt="AgoraIn">' +
              '<div><b>登录 AgoraIn</b><span>统一账号 · 资源库 / AI 额度</span></div>' +
            '</div>' +
            '<button class="pf-sso-close" id="pf-sso-close" title="关闭"><i class="fas fa-times"></i></button>' +
          '</div>' +
          '<div class="pf-sso-frame-wrap">' +
            '<iframe class="pf-sso-frame" id="pf-sso-frame" src="' + esc(config().ssoUrl) + '"' +
              ' title="AgoraIn 统一登录" allow="camera; microphone; clipboard-read; clipboard-write"></iframe>' +
            '<div class="pf-sso-loading" id="pf-sso-loading"><i class="fas fa-circle-notch fa-spin"></i><span>正在加载统一登录…</span></div>' +
          '</div>' +
          '<div class="pf-sso-foot">' +
            '<span><i class="fas fa-shield-halved"></i> 登录后会回到白板，不跳转页面</span>' +
            '<button class="pf-sso-link" id="pf-sso-manual-toggle">已有登录令牌？</button>' +
          '</div>' +
          '<div class="pf-sso-manual" id="pf-sso-manual" hidden>' +
            '<input class="pf-sso-input" id="pf-sso-manual-input" placeholder="粘贴平台登录令牌（JWT）" autocomplete="off">' +
            '<button class="pf-sso-btn" id="pf-sso-manual-ok">使用令牌</button>' +
          '</div>' +
          '<div class="pf-sso-error" id="pf-sso-error"></div>' +
        '</div>';
      document.body.appendChild(overlay);

      var frame = overlay.querySelector('#pf-sso-frame');
      var loading = overlay.querySelector('#pf-sso-loading');
      var errorBox = overlay.querySelector('#pf-sso-error');
      var timer = 0;

      function showError(msg){
        if(errorBox) errorBox.textContent = msg || '';
      }
      function finish(ok, value){
        if(done) return;
        done = true;
        try{ window.removeEventListener('message', onMessage); }catch(e){}
        if(timer) clearTimeout(timer);
        if(overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
        loginPromise = null;
        if(ok) resolve(value); else reject(value);
      }
      function cancel(){
        finish(false, makeError('已取消登录', 'login_cancelled'));
      }
      function acceptToken(token){
        token = String(token || '').trim();
        if(token.length < 20){ showError('登录令牌格式不正确'); return; }
        showError('');
        write(KEYS.token, token);
        setUser(null);
        clearDsh();
        refreshMe().then(function(me){
          emit();
          if(window.EN10 && EN10.toast){
            try{ EN10.toast('已登录：' + (me.displayName || me.username || ''), 'fa-circle-check'); }catch(e){}
          }
          finish(true, me);
        }, function(err){
          drop(KEYS.token);
          setUser(null);
          showError((err && err.message) || '令牌无效或已过期，请重新登录');
        });
      }
      function onMessage(e){
        if(allowed.indexOf(e.origin) < 0) return;
        var d = e.data;
        if(!d || typeof d !== 'object') return;
        if(d.type === 'agorain-sso-token' && d.token) acceptToken(d.token);
      }

      window.addEventListener('message', onMessage);
      if(frame){
        frame.addEventListener('load', function(){
          if(loading) loading.style.display = 'none';
          var hint = overlay.querySelector('.pf-sso-loading');
          if(hint) hint.style.display = 'none';
        });
        // 有些浏览器会屏蔽 iframe 加载事件，给个兜底
        setTimeout(function(){
          if(!done && loading) loading.style.display = 'none';
        }, 8000);
      }
      var closeBtn = overlay.querySelector('#pf-sso-close');
      if(closeBtn) closeBtn.onclick = cancel;
      overlay.addEventListener('click', function(e){ if(e.target === overlay) cancel(); });

      var manualToggle = overlay.querySelector('#pf-sso-manual-toggle');
      var manualBox = overlay.querySelector('#pf-sso-manual');
      if(manualToggle && manualBox){
        manualToggle.onclick = function(){
          manualBox.hidden = !manualBox.hidden;
          if(!manualBox.hidden){
            var input = overlay.querySelector('#pf-sso-manual-input');
            if(input) input.focus();
          }
        };
      }
      var manualOk = overlay.querySelector('#pf-sso-manual-ok');
      if(manualOk){
        manualOk.onclick = function(){
          var input = overlay.querySelector('#pf-sso-manual-input');
          acceptToken(input ? input.value : '');
        };
      }
      var manualInput = overlay.querySelector('#pf-sso-manual-input');
      if(manualInput){
        manualInput.addEventListener('keydown', function(e){
          if(e.key === 'Enter'){
            var input = overlay.querySelector('#pf-sso-manual-input');
            acceptToken(input ? input.value : '');
          }
        });
      }

      timer = setTimeout(function(){
        if(!done) finish(false, makeError('登录超时，请重试', 'login_timeout'));
      }, 10 * 60 * 1000);
    });
    return loginPromise;
  }

  function ensureAuth(){
    if(!authToken()) return login();
    return refreshMe().catch(function(err){
      if(err && err.status === 401) return login();
      throw err;
    });
  }

  function logout(){
    var token = authToken();
    if(token){
      // 平台注销只清理服务端 Cookie；JWT 本身无状态，失败也不影响本地清理
      api('/api/v4/auth/logout', { method: 'POST', auth: true }).catch(function(){});
    }
    clearAuth();
    if(window.EN10 && EN10.toast){
      try{ EN10.toast('已退出 AgoraIn 账号', 'fa-right-from-bracket'); }catch(e){}
    }
  }

  /* ---------------- 资源库 API ---------------- */
  function driveItems(params){
    params = params || {};
    var qs = [];
    if(params.parentId) qs.push('parentId=' + encodeURIComponent(params.parentId));
    if(params.q) qs.push('q=' + encodeURIComponent(params.q));
    return api('/api/v4/drive/items' + (qs.length ? '?' + qs.join('&') : ''));
  }
  function driveFolders(){
    return api('/api/v4/drive/folders');
  }
  function driveDavCredential(){
    // 返回 { username: "用户名@区域", password: "WebDAV 挂载专用短密码" }
    return api('/api/v4/drive/dav-credential', { method: 'POST', auth: true });
  }
  function driveUploadFile(file, parentId){
    // 流式 PUT，避免 multipart 把大文件整段读进内存；fileName 决定资源标题和扩展名
    var qs = 'fileName=' + encodeURIComponent((file && file.name) || 'file');
    if(parentId) qs += '&parentId=' + encodeURIComponent(parentId);
    var headers = { 'Content-Type': (file && file.type) || 'application/octet-stream' };
    if(authToken()) headers.Authorization = 'Bearer ' + authToken();
    return fetch(absoluteUrl('/api/v4/resources/content?' + qs), {
      method: 'PUT',
      headers: headers,
      body: file,
      cache: 'no-store'
    }).then(function(res){
      return res.text().then(function(text){
        if(!res.ok) throw errorFromResponse(res, text);
        if(!text) return null;
        var data = parse(text);
        return data == null ? text : data;
      });
    });
  }
  function driveDeleteItem(id){
    return api('/api/v4/drive/items/' + encodeURIComponent(id), { method: 'DELETE', auth: true });
  }
  function fileName(item){
    var name = String((item && item.name) || '未命名文件').trim() || '未命名文件';
    var ext = String((item && item.ext) || '').toLowerCase();
    if(ext && !new RegExp('\\.' + ext.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i').test(name)){
      name += '.' + ext;
    }
    return name;
  }
  function itemDownloadPath(item){
    return '/api/v4/drive/items/' + encodeURIComponent(item.id) + '/download';
  }
  function itemPreviewPath(item){
    return '/api/v4/resources/' + encodeURIComponent(item.id) + '/preview.pdf';
  }
  function itemFileBlob(item){
    return fetchBlob(itemDownloadPath(item));
  }
  function itemPreviewBlob(item){
    return fetchBlob(itemPreviewPath(item));
  }

  /* ---------------- 平台 AI 额度 ---------------- */
  function rolesOf(user){
    if(!user) return [];
    var roles = [];
    if(Array.isArray(user.roles)) roles = user.roles.slice();
    if(!roles.length && user.role) roles = [user.role];
    return roles.map(function(r){ return String(r || '').toLowerCase(); });
  }
  function roleAllowed(){
    var roles = rolesOf(currentUser());
    for(var i = 0; i < roles.length; i++){
      if(roles[i] === 'admin' || roles[i] === 'owner') return true;
    }
    return false;
  }
  function aiMode(){
    var saved = read(KEYS.mode);
    if(saved === 'platform' || saved === 'custom') return saved;
    // 默认：登录了且有平台 AI 角色的账号优先用平台额度
    return (authToken() && roleAllowed()) ? 'platform' : 'custom';
  }
  function setAiMode(mode){
    if(mode !== 'platform' && mode !== 'custom') return;
    write(KEYS.mode, mode);
    emit();
  }
  function dshRead(){
    return parse(read(KEYS.dsh));
  }
  function ensureDsh(force){
    if(!authToken()) return Promise.reject(makeError('请先登录 AgoraIn 账号', 'login_required'));
    if(dshPromise && !force) return dshPromise;
    var cached = dshRead();
    if(!force && cached && cached.token && cached.expiresAt &&
       new Date(cached.expiresAt).getTime() > Date.now() + 30 * 1000){
      return Promise.resolve(cached);
    }
    dshPromise = api('/api/v4/dsh/session', { method: 'POST', json: {} }).then(function(data){
      var rec = {
        token: data && data.token,
        expiresAt: data && data.expiresAt,
        modelBaseUrl: (data && data.modelBaseUrl) || '/api/v4/dsh/model/v1',
        models: (data && data.models) || []
      };
      if(!rec.token) throw makeError('平台未返回 AI 令牌', 'platform_ai_no_token');
      write(KEYS.dsh, JSON.stringify(rec));
      dshPromise = null;
      return rec;
    }, function(err){
      dshPromise = null;
      throw err;
    });
    return dshPromise;
  }
  function messagesHaveImage(messages){
    if(!Array.isArray(messages)) return false;
    for(var i = 0; i < messages.length; i++){
      var m = messages[i] || {};
      if(Array.isArray(m.content)){
        for(var j = 0; j < m.content.length; j++){
          var part = m.content[j] || {};
          if(part.type === 'image_url') return true;
        }
      }
    }
    return false;
  }
  function modelFor(messages, requested){
    if(requested) return requested;
    // 平台模型代理只有 deepseek-chat / deepseek-vision 两个入口；
    // 带图片时必须显式请求 vision，否则平台会走纯文本模型。
    return messagesHaveImage(messages) ? 'deepseek-vision' : 'deepseek-chat';
  }
  function aiChat(messages, opts){
    opts = opts || {};
    if(!authToken()) return Promise.reject(makeError('请先登录 AgoraIn 账号', 'login_required'));
    // 平台 AI 的角色限制由平台服务端（/api/v4/dsh/session）裁决；
    // 这里不再写死 admin/owner，方便平台后续把 AI 助手开放给更多角色。
    function send(dsh, retried){
      var body = opts.rawBody && typeof opts.rawBody === 'object' ? clone(opts.rawBody) : {};
      if(!body.messages) body.messages = messages;
      if(!body.model) body.model = modelFor(body.messages, opts.model);
      if(body.temperature == null && opts.temperature != null) body.temperature = opts.temperature;
      // 当前页面按非流式 JSON 解析，避免把 SSE 文本当 JSON
      delete body.stream;
      delete body.stream_options;

      var base = String(dsh.modelBaseUrl || '/api/v4/dsh/model/v1').replace(/\/+$/, '');
      var url = /^https?:\/\//i.test(base) ? base + '/chat/completions' : absoluteUrl(base + '/chat/completions');
      return fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + dsh.token },
        body: JSON.stringify(body),
        signal: opts.signal
      }).then(function(res){
        return res.text().then(function(text){
          if(!res.ok) throw errorFromResponse(res, text);
          var data = parse(text) || {};
          var content = '';
          try{
            var msg = data.choices[0].message;
            content = msg.content || msg.reasoning_content || '';
          }catch(e){}
          return { text: content, raw: data, model: body.model };
        });
      }).catch(function(err){
        if(err && err.status === 401 && !retried){
          clearDsh();
          return ensureDsh(true).then(function(next){ return send(next, true); });
        }
        throw err;
      });
    }
    return ensureDsh().then(function(dsh){ return send(dsh, false); });
  }
  function aiQuota(){
    return api('/api/v4/regions/ai-quota', { cache: 'no-store' });
  }

  /* ---------------- 账号弹窗 ---------------- */
  function openAccount(){
    if(!authToken()){
      return login().then(function(){ return openAccount(); });
    }
    return refreshMe().then(function(me){
      var u = me || currentUser() || {};
      var roles = rolesOf(u).join(' / ') || u.role || '';
      var content =
        '<div class="pf-account">' +
          '<div class="pf-account-head">' +
            '<div class="pf-account-avatar">' + esc(String(u.displayName || u.username || 'A').charAt(0).toUpperCase()) + '</div>' +
            '<div class="pf-account-id"><b>' + esc(u.displayName || u.username || 'AgoraIn 账号') + '</b>' +
              '<span>' + esc(u.loginName || u.username || '') + (u.region ? ' · 区域 ' + esc(u.region) : '') + '</span></div>' +
            '<span class="pf-account-role">' + esc(u.roleName || roles) + '</span>' +
          '</div>' +
          '<div class="pf-account-grid">' +
            '<div><span>平台</span><b>' + esc((config().base || '').replace(/^https?:\/\//, '')) + '</b></div>' +
            '<div><span>账号</span><b>' + esc(u.username || '') + '</b></div>' +
            '<div><span>区域</span><b>' + esc(u.region || '') + (u.isManager ? '（主区域）' : '') + '</b></div>' +
            '<div><span>平台 AI</span><b class="' + (roleAllowed() ? 'pf-ok' : 'pf-warn') + '">' +
              (roleAllowed() ? '默认角色可使用' : '由 AgoraIn 账号权限校验') + '</b></div>' +
          '</div>' +
          '<div class="pf-account-quota" id="pf-account-quota"><i class="fas fa-coins"></i> AI 额度 <b>查询中…</b></div>' +
          '<div class="pf-account-hint">登录令牌保存在本机浏览器；退出登录不会影响平台主站。</div>' +
        '</div>';
      var ov = null;
      if(window.EN10 && typeof EN10.openModal === 'function'){
        ov = EN10.openModal({
          title: 'AgoraIn 账号',
          cls: 'pf-account-modal',
          content: content,
          actions: [
            { id: 'logout', label: '退出登录', type: 'cancel', callback: function(o){
                try{ EN10.closeModal(o); }catch(e){}
                logout();
            }},
            { id: 'close', label: '关闭', type: 'confirm' }
          ]
        });
      } else {
        alert((u.displayName || u.username || 'AgoraIn 账号') + '\n' + (u.loginName || ''));
        return u;
      }
      if(ov){
        aiQuota().then(function(q){
          var b = ov.querySelector('#pf-account-quota b');
          if(b) b.textContent = '¥ ' + (Number(q && q.balanceYuan) || 0).toFixed(2);
        }, function(err){
          var b = ov.querySelector('#pf-account-quota b');
          if(b) b.textContent = (err && err.message) || '查询失败';
        });
      }
      return u;
    }, function(err){
      if(err && err.status === 401){
        return login().then(function(){ return openAccount(); });
      }
      if(window.EN10 && EN10.toast) EN10.toast((err && err.message) || '登录状态校验失败', 'fa-exclamation-triangle');
      throw err;
    });
  }

  /* ---------------- 初始化 ---------------- */
  function init(){
    if(authToken()){
      // 静默校验一次：过期就清掉，不弹窗打扰
      refreshMe().catch(function(){});
    }
  }

  window.EN10Platform = {
    config: config,
    setConfig: setConfig,
    state: authState,
    token: authToken,
    user: currentUser,
    isLoggedIn: isLoggedIn,
    onStateChange: onStateChange,
    login: login,
    ensureAuth: ensureAuth,
    refreshMe: refreshMe,
    logout: logout,
    openAccount: openAccount,
    api: api,
    fetchBlob: fetchBlob,
    drive: {
      items: driveItems,
      folders: driveFolders,
      davCredential: driveDavCredential,
      upload: driveUploadFile,
      deleteItem: driveDeleteItem
    },
    files: {
      fileName: fileName,
      downloadBlob: itemFileBlob,
      previewBlob: itemPreviewBlob,
      downloadPath: itemDownloadPath,
      previewPath: itemPreviewPath
    },
    ai: {
      mode: aiMode,
      setMode: setAiMode,
      roleAllowed: roleAllowed,
      // 这里只判断“已登录”；真正能否使用平台 AI 由平台服务端鉴权
      isAvailable: function(){ return !!authToken(); },
      chat: aiChat,
      quota: aiQuota,
      ensureDsh: ensureDsh,
      resetDsh: clearDsh
    }
  };

  setTimeout(init, 60);
})();
