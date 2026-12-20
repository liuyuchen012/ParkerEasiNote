/* ============================================================
   板书存档 + 启动页（强制模态框）
   · IndexedDB 存板书（最多 100 条），localStorage 兜底
   · 每 2 秒空闲自动存一次；pagehide 再 flush 一次
   · 启动页 = 白板主页：新建 / 打开课件 / 打开文档 / 视频展台 + 最近板书网格
   ============================================================ */
(function(){
  var DB_NAME = 'easinote10', STORE = 'boards', VERSION = 1;
  var dbp = null, memFallback = null;
  var sessionId = 'a_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
  var saveTimer = 0, dirty = false, lastSerialized = '';

  function nowStr(){
    var d = new Date();
    function p(n){ return n < 10 ? '0' + n : '' + n; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
      p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function fmtSize(n){
    n = n || 0;
    if(n < 1024) return n + ' B';
    if(n < 1024 * 1024) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + ' KB';
    return (n / 1024 / 1024).toFixed(1) + ' MB';
  }

  /* ---------------- IndexedDB ---------------- */
  function openDb(){
    if(dbp) return dbp;
    dbp = new Promise(function(resolve){
      if(!window.indexedDB) return resolve(null);
      var req;
      try{ req = indexedDB.open(DB_NAME, VERSION); }catch(e){ return resolve(null); }
      req.onupgradeneeded = function(){
        var d = req.result;
        if(!d.objectStoreNames.contains(STORE)){
          var os = d.createObjectStore(STORE, { keyPath:'id' });
          os.createIndex('time', 'time', { unique:false });
        }
      };
      req.onsuccess = function(){ resolve(req.result); };
      req.onerror = function(){ resolve(null); };
      /* 某些隐私模式会一直不回调，2 秒后直接退回内存 */
      setTimeout(function(){ resolve(req.result || null); }, 2000);
    });
    return dbp;
  }
  /* 单次请求的 Promise 包装：比监听整个事务更直接，也不会因为 oncomplete 时机错过结果 */
  function reqPromise(makeReq){
    return openDb().then(function(d){
      if(!d) return null;
      return new Promise(function(resolve){
        var rq;
        try{ rq = makeReq(d); }catch(e){ return resolve(null); }
        if(!rq) return resolve(null);
        rq.onsuccess = function(){ resolve(rq.result === undefined ? null : rq.result); };
        rq.onerror = function(){ resolve(null); };
      });
    });
  }
  function stripRec(r){
    return { id:r.id, name:r.name, time:r.time, timeText:r.timeText, pageCount:r.pageCount, size:r.size, thumb:r.thumb };
  }
  /* 内存兜底（无 IDB 时至少当前会话可用） */
  function memList(){
    if(memFallback) return memFallback;
    try{ memFallback = JSON.parse(localStorage.getItem('easinote_mem_boards') || '[]'); }catch(e){ memFallback = []; }
    return memFallback;
  }
  function memSave(rec){
    var list = memList().filter(function(x){ return x.id !== rec.id; });
    list.unshift(rec);
    memFallback = list.slice(0, 12);
    try{ localStorage.setItem('easinote_mem_boards', JSON.stringify(memFallback)); }catch(e){}
  }

  /* ---------------- 序列化 ---------------- */
  function serializePages(pages){
    var out = [];
    for(var i = 0; i < (pages || []).length; i++){
      var p = pages[i] || {};
      var els = [];
      (p.elements || []).forEach(function(e){
        if(!e) return;
        if(e.type === 'image'){
          els.push({ type:'image', src:e.src || (e.img ? e.img.src : ''), x:e.x, y:e.y, w:e.w, h:e.h });
        } else if(e.type === 'pen' || e.type === 'eraser' || e.type === 'shape' || e.type === 'mask'){
          els.push({
            type:e.type, color:e.color, thickness:e.thickness, points:e.points,
            shapeType:e.shapeType, startX:e.startX, startY:e.startY, endX:e.endX, endY:e.endY,
            erase:e.erase
          });
        }
      });
      out.push({ bg: p.bg || '#0F261E', elements: els });
    }
    return out;
  }
  function deserializePages(raw){
    return (raw || []).map(function(p){
      return {
        bg: p.bg || '#0F261E',
        elements: (p.elements || []).map(function(e){
          if(e.type === 'image' && e.src){
            var img = new Image();
            img.src = e.src;
            return { type:'image', src:e.src, img:img, x:e.x, y:e.y, w:e.w, h:e.h };
          }
          return e;
        })
      };
    });
  }

  function makeThumb(){
    try{
      var cv = EN10 && EN10.D && EN10.D.canvas;
      if(!cv || !cv.width) return '';
      var w = 320, h = Math.round(w * cv.height / cv.width);
      var t = document.createElement('canvas');
      t.width = w; t.height = h;
      var c = t.getContext('2d');
      c.fillStyle = (EN10.S && EN10.S.mode === 'whiteboard' && EN10.S.pages[EN10.S.pageIdx]) ?
        EN10.S.pages[EN10.S.pageIdx].bg : '#0F261E';
      c.fillRect(0, 0, w, h);
      c.drawImage(cv, 0, 0, w, h);
      return t.toDataURL('image/jpeg', 0.72);
    }catch(e){ return ''; }
  }

  /* ---------------- 对外：保存 / 列表 / 读取 / 删除 ---------------- */
  function save(pages, opts){
    opts = opts || {};
    var S = EN10 && EN10.S;
    if(!pages && S) pages = S.pages;
    if(!pages || !pages.length) return Promise.resolve(null);
    var serial = JSON.stringify(pages);
    var pageCount = pages.length;
    /* 空白板书（只有一页且没有元素）不存，避免历史列表里全是空文件 */
    var hasContent = pages.some(function(p){ return p && p.elements && p.elements.length; });
    if(!hasContent && !opts.force) return Promise.resolve(null);
    var rec = {
      id: opts.id || sessionId,
      name: opts.name || (EN10 && EN10.S && EN10.S.docName) || ('板书 ' + nowStr()),
      time: Date.now(),
      timeText: nowStr(),
      pageCount: pageCount,
      size: serial.length,
      thumb: opts.thumb !== undefined ? opts.thumb : makeThumb(),
      pages: serializePages(pages)
    };
    lastSerialized = serial;
    if(memFallback){ memSave(rec); }
    return reqPromise(function(d){
      return d.transaction(STORE, 'readwrite').objectStore(STORE).put(rec);
    }).then(function(){
      if(!memFallback) memSave(rec);   /* 同时留一份轻量索引给极端情况 */
      return prune().then(function(){ return rec; });
    }).catch(function(){ memSave(rec); return rec; });
  }

  function list(){
    return reqPromise(function(d){
      return d.transaction(STORE, 'readonly').objectStore(STORE).getAll();
    }).then(function(rows){
      if(!rows || !rows.length) return memList().slice().sort(function(a, b){ return b.time - a.time; });
      return rows.map(stripRec).sort(function(a, b){ return b.time - a.time; });
    }).catch(function(){
      return memList().slice().sort(function(a, b){ return b.time - a.time; });
    });
  }

  function load(id){
    return reqPromise(function(d){
      return d.transaction(STORE, 'readonly').objectStore(STORE).get(id);
    }).then(function(rec){
      if(rec) return rec;
      var m = memList().filter(function(x){ return x.id === id; })[0];
      return m || null;
    }).catch(function(){
      return memList().filter(function(x){ return x.id === id; })[0] || null;
    });
  }

  function remove(id){
    return reqPromise(function(d){
      return d.transaction(STORE, 'readwrite').objectStore(STORE).delete(id);
    }).then(function(){
      memFallback = memList().filter(function(x){ return x.id !== id; });
      try{ localStorage.setItem('easinote_mem_boards', JSON.stringify(memFallback)); }catch(e){}
    });
  }

  function prune(){
    return list().then(function(all){
      if(all.length <= 100) return;
      var extra = all.slice(100);
      return Promise.all(extra.map(function(r){ return remove(r.id); }));
    });
  }

  function count(){
    return list().then(function(l){ return l.length; });
  }

  /* ---------------- 自动保存 ---------------- */
  function snapshotName(){
    var S = EN10.S;
    if(S.docName) return S.docName;
    if(S.mode === 'ppt' || S.mode === 'doc') return '板书 ' + nowStr();
    return '板书 ' + nowStr();
  }
  function autoSave(){
    var S = EN10 && EN10.S;
    if(!S || S.mode !== 'whiteboard') return;
    if(!S.pages || !S.pages.length) return;
    var serial = JSON.stringify(S.pages);
    if(serial === lastSerialized) return;
    save(S.pages, { id: sessionId, name: snapshotName() }).then(function(){
      dirty = false;
      if(window.EN10Startup && EN10Startup.isOpen()) EN10Startup.refresh();
    });
  }
  function touch(){
    dirty = true;
    if(saveTimer) return;
    saveTimer = setTimeout(function(){ saveTimer = 0; autoSave(); }, 1600);
  }
  function flush(){
    if(saveTimer){ clearTimeout(saveTimer); saveTimer = 0; }
    if(dirty){ autoSave(); dirty = false; }
  }

  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', function(){
    if(document.visibilityState === 'hidden') flush();
  });

  /* ---------------- 启动页 ---------------- */
  var gate = null, gateOpen = false, pickOnly = false;

  function esc(s){
    return String(s == null ? '' : s).replace(/[&<>"']/g, function(ch){
      return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch];
    });
  }

  function cardHtml(r){
    var thumb = r.thumb
      ? '<img src="' + r.thumb + '" alt="">'
      : '<div class="sp-ph"><i class="fas fa-file-signature"></i></div>';
    return '<button class="sp-card" data-id="' + esc(r.id) + '">' +
        '<div class="sp-thumb">' + thumb + '</div>' +
        '<div class="sp-shade">' +
          '<div class="sp-line"><i class="fas fa-file-signature"></i>' +
            '<span class="sp-name">' + esc(r.name || '未命名板书') + '</span></div>' +
          '<span class="sp-meta">' + esc(r.timeText || '') + ' · ' + fmtSize(r.size) + '</span>' +
        '</div>' +
      '</button>';
  }

  function syncGateAuth(){
    if(!gate) return;
    var btn = gate.querySelector('.sp-login');
    if(!btn) return;
    var p = window.EN10Platform;
    var u = p && p.isLoggedIn() ? p.user() : null;
    if(u){
      btn.innerHTML = '<i class="fas fa-user-circle"></i><span>' + esc(u.displayName || u.username || '已登录') + '</span>';
      btn.title = 'AgoraIn 账号：' + (u.loginName || u.username || '');
      btn.classList.add('on');
    } else {
      btn.innerHTML = '<i class="far fa-user-circle"></i><span>登录</span>';
      btn.title = '登录 AgoraIn 平台';
      btn.classList.remove('on');
    }
  }

  function render(records){
    var grid = gate.querySelector('#sp-grid');
    if(!grid) return;
    if(!records.length){
      grid.innerHTML = '<div class="sp-empty"><i class="fas fa-box-open"></i><span>无最近板书文件</span>' +
        '<em>新建板书后会自动保存到这里</em></div>';
      return;
    }
    grid.innerHTML = records.slice(0, 60).map(cardHtml).join('');
    grid.querySelectorAll('.sp-card').forEach(function(btn){
      btn.onclick = function(){
        var id = btn.getAttribute('data-id');
        load(id).then(function(rec){
          if(!rec){ EN10.toast('这块板书找不到了', 'fa-exclamation-triangle'); return; }
          if(!rec.pages || !rec.pages.length){ EN10.toast('存档是空的', 'fa-info-circle'); return; }
          EN10.loadBoard(deserializePages(rec.pages), rec.name);
          sessionId = id;
          lastSerialized = JSON.stringify(EN10.S.pages);
          close();
          EN10.toast('已加载「' + (rec.name || '板书') + '」', 'fa-check');
        });
      };
    });
  }

  function refresh(){ list().then(render); }

  /* 启动页按设计尺寸定宽定高，再整体等比缩放。
     不做响应式重排——窄屏上把四列压成一列会让“新建/打开”全挤在一起。 */
  function fitGate(){
    if(!gate) return;
    var modal = gate.querySelector('.sp-modal');
    if(!modal) return;
    /* 关键：gate 是 position:fixed inset:0，clientWidth/clientHeight 已经是“布局像素”。
       界面缩放是把 html 整体 scale(z)、html 宽高设成 100/z %，所以这里的 100% 早就是
       视口 ÷ z 的结果。以前又除了一次 z —— zoom=150% 时可用高度被低估成 2/3，
       modal 反而被放大到 1.5 倍顶出屏幕；zoom=80% 时又算得过大。这里直接用。 */
    var vw = gate.clientWidth || window.innerWidth;
    var vh = gate.clientHeight || window.innerHeight;
    /* 竖着拿：940×636 的横版稿等比缩到 390 宽只有 0.38，字 6px 根本看不清。
       改成竖版：卡片 2×2、最近板书 2 列，字号保持原设计尺寸。
       高度必须在布局像素里算（100vh 在缩放后仍是视口高度，不能直接当布局高度用）。 */
    var portrait = vh > vw * 1.05;
    gate.classList.toggle('sp-portrait', portrait);
    gate.classList.remove('sp-tiny');
    modal.style.setProperty('--sp-fit', '1');
    modal.style.height = 'auto';
    modal.style.maxHeight = '';
    if(portrait){
      modal.style.maxHeight = Math.max(120, Math.round(vh - 24)) + 'px';
      return;
    }
    var availW = vw - 32;
    var availH = vh - 32;
    var s = Math.min(1, availW / 940, availH / 636);
    /* 只选存档时四张大卡是隐藏的：再撑 636 高就是底部一大片空白。
       改成高度跟内容走，最高不超过可用区，最近板书网格自己滚。 */
    if(pickOnly && availH >= 180){
      modal.style.height = 'auto';
      modal.style.maxHeight = Math.round(availH) + 'px';
      var sw = Math.min(1, availW / 940);
      modal.style.setProperty('--sp-fit', String(Math.round(sw * 1000) / 1000));
      return;
    }
    /* 以前这里有个 0.3 的下限：屏幕再矮也按 0.3 画，636×0.3=191 常高过可用区，
       于是整块顶出屏幕（用户截图里上下都被切）。现在不再硬撑：
       缩到 0.32 以下就换成“不缩放、宽度撑满”的紧凑版，高度由这里按布局像素锁死。 */
    if(s >= 0.32){
      modal.style.height = '636px';
      modal.style.setProperty('--sp-fit', String(Math.round(s * 1000) / 1000));
      return;
    }
    gate.classList.add('sp-tiny');
    /* 高度严格贴住可用区（vh 已是布局像素），不再给 150 的下限——
       400×180 + 150% 缩放的可用高度只有 120，硬撑 150 就又顶出去了 */
    modal.style.height = Math.max(90, Math.round(vh - 20)) + 'px';
  }

  /* 转屏 / 窗口改变 / 界面缩放都要重新适配：
     以前只在 open() 里算一次，加载存档时转个屏或调过缩放，整块就顶出去了。 */
  function refit(){ if(gate) fitGate(); }
  window.addEventListener('resize', refit);
  window.addEventListener('orientationchange', function(){ setTimeout(refit, 120); });
  window.addEventListener('easinote-zoom', refit);

  function open(opts){
    opts = opts || {};
    pickOnly = !!opts.pickOnly;
    if(gateOpen){ refresh(); return gate; }
    gateOpen = true;
    gate = document.createElement('div');
    gate.id = 'startup-gate';
    gate.className = 'startup-gate' + (pickOnly ? ' pick-only' : '');
    gate.innerHTML =
      '<div class="sp-modal">' +
        '<div class="sp-top">' +
          '<div class="sp-brand">' +
            '<img class="sp-logo" src="assets/img/favicon.svg" alt="ParkerEasiNote">' +
            '<span class="sp-title">ParkerEasiNote</span>' +
          '</div>' +
          '<button class="sp-login" title="登录 AgoraIn 平台"><i class="far fa-user-circle"></i><span>登录</span></button>' +
        '</div>' +
        '<div class="sp-actions">' +
          '<button class="sp-big primary" data-a="new"><i class="fas fa-folder-plus"></i><span>新建板书</span></button>' +
          '<button class="sp-big" data-a="ppt"><i class="fas fa-file-powerpoint"></i><span>打开课件</span></button>' +
          '<button class="sp-big" data-a="doc"><i class="fas fa-file-invoice"></i><span>打开文档</span></button>' +
          '<button class="sp-big" data-a="cam"><i class="fas fa-camera"></i><span>视频展台</span></button>' +
          '<button class="sp-big sp-lib" data-a="library" title="打开 AgoraIn 平台资源库"><i class="fas fa-cloud"></i><span>资源库</span></button>' +
        '</div>' +
        '<div class="sp-sec"><span>最近板书</span></div>' +
        '<div class="sp-grid" id="sp-grid"></div>' +
        '<button class="sp-close" id="sp-close" title="关闭"><i class="fas fa-times"></i></button>' +
      '</div>';
    document.body.appendChild(gate);
    gate.classList.add('on');

    syncGateAuth();
    gate.querySelector('.sp-login').onclick = function(e){
      e.stopPropagation();
      if(!window.EN10Platform){ EN10.toast('平台模块未加载', 'fa-exclamation-triangle'); return; }
      if(window.EN10Platform.isLoggedIn()){
        window.EN10Platform.openAccount().catch(function(err){
          if(err && err.code !== 'login_cancelled') EN10.toast((err && err.message) || '账号操作失败', 'fa-exclamation-triangle');
        });
      } else {
        window.EN10Platform.login().catch(function(err){
          if(err && err.code !== 'login_cancelled') EN10.toast((err && err.message) || '登录失败', 'fa-exclamation-triangle');
        });
      }
    };
    var closeBtn = gate.querySelector('#sp-close');
    if(closeBtn) closeBtn.onclick = function(e){ e.stopPropagation(); close(); };
    fitGate();
    gate.querySelectorAll('.sp-big').forEach(function(btn){
      btn.onclick = function(){
        var a = btn.getAttribute('data-a');
        if(a === 'new'){
          close();
          EN10.newBoard();
          return;
        }
        if(a === 'cam'){
          close();
          setTimeout(function(){ var b = document.getElementById('btn-camera'); if(b) b.click(); }, 120);
          return;
        }
        if(a === 'library'){
          if(window.EN10ResourceLibrary) window.EN10ResourceLibrary.open();
          else EN10.toast('资源库模块未加载', 'fa-exclamation-triangle');
          return;
        }
        /* 课件 / 文档：关掉启动页再弹文件选择 */
        EN10.openFileDialog(a === 'ppt' ? 'ppt' : 'doc');
      };
    });

    refresh();
    return gate;
  }

  function close(){
    if(!gate) return;
    gate.classList.remove('on');
    var g = gate;
    gate = null;
    gateOpen = false;
    setTimeout(function(){ if(g && g.parentNode) g.parentNode.removeChild(g); }, 200);
  }

  window.EN10Archive = {
    save: save,
    list: list,
    load: load,
    remove: remove,
    count: count,
    touch: touch,
    flush: flush,
    fmtSize: fmtSize,
    deserializePages: deserializePages
  };
  window.EN10Startup = {
    open: open,
    close: close,
    refresh: refresh,
    isOpen: function(){ return gateOpen; },
    pickOnly: function(){ return pickOnly; }
  };
  if(window.EN10Platform){
    window.EN10Platform.onStateChange(syncGateAuth);
  }

  /* 启动：等 EN10 就绪；开了「默认新建」就直接进白板，不再弹强制模态框 */
  function boot(){
    if(!window.EN10 || !window.EN10.S){ setTimeout(boot, 60); return; }
    if(localStorage.getItem('easinote_autonew') === '1') return;
    open();
  }
  setTimeout(boot, 260);
})();
