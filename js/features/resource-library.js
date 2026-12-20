/* ============================================================
   资源库页面（接入 AgoraIn /api/v4/drive）
   · 左侧文件夹树 + 顶部搜索 + 学科筛选 + 卡片网格
   · 支持导入画布（图片 / PDF / Office 转 PDF）与打开 PPT 播放
   ============================================================ */
(function(){
  'use strict';

  var THUMB_MAX = 2;
  var thumbQueue = [];
  var thumbRunning = 0;
  var thumbObserver = null;
  var state = {
    overlay: null,
    open: false,
    gen: 0,
    items: [],
    folders: [],
    /* 整个会话里见过的文件夹。生产资源库的 folders 接口偶尔返回空，
       这里用 items 里的文件夹项兜底，保证路径区和左侧文件夹树都能更新。 */
    knownFolders: {},
    itemMap: {},
    folderMap: {},
    folderChildren: {},
    folderId: null,
    q: '',
    type: 'all',
    subject: 'all',
    sort: 'updated',
    view: 'grid',
    expanded: {},
    loading: false,
    busy: false,
    reqSeq: 0,
    thumbs: {},
    quota: null,
    unsubscribe: null,
    keyHandler: null
  };

  var TYPE_LABELS = {
    all: '全部',
    courseware: '课件',
    document: '文档',
    image: '图片',
    video: '视频',
    other: '其他'
  };
  var TYPE_ORDER = ['all', 'courseware', 'document', 'image', 'video', 'other'];
  var IMAGE_EXTS = ['png','jpg','jpeg','gif','webp','bmp','svg','avif'];
  var DOC_EXTS = ['pdf','doc','docx','xls','xlsx','txt','md','rtf','odt','ods','odp'];
  var PPT_EXTS = ['ppt','pptx'];
  var OFFICE_CONVERT_EXTS = ['pdf','doc','docx','ppt','pptx','xls','xlsx','rtf','odt','ods','odp'];
  var VIDEO_EXTS = ['mp4','mov','avi','mkv','webm','m4v','flv'];
  var PACKAGE_EXTS = ['pnbx','course','zip'];

  function esc(s){
    return String(s == null ? '' : s).replace(/[&<>"']/g, function(ch){
      return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[ch];
    });
  }
  function $(sel){
    return state.overlay ? state.overlay.querySelector(sel) : null;
  }
  function toast(msg, icon){
    try{
      if(window.EN10 && typeof EN10.toast === 'function') EN10.toast(msg, icon || 'fa-circle-info');
    }catch(e){}
  }
  function copyText(text){
    function fallback(){
      return new Promise(function(resolve, reject){
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        ta.style.top = '0';
        document.body.appendChild(ta);
        try{
          ta.select();
          var ok = document.execCommand('copy');
          document.body.removeChild(ta);
          if(ok) resolve(); else reject(new Error('copy failed'));
        }catch(e){
          try{ document.body.removeChild(ta); }catch(_e){}
          reject(e);
        }
      });
    }
    if(navigator.clipboard && navigator.clipboard.writeText){
      return navigator.clipboard.writeText(text).catch(function(){ return fallback(); });
    }
    return fallback();
  }
  function nowText(){
    var d = new Date();
    function p(n){ return n < 10 ? '0' + n : '' + n; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
      p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function formatSize(n){
    n = Number(n) || 0;
    if(n <= 0) return '';
    if(n < 1024) return n + ' B';
    if(n < 1024 * 1024) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + ' KB';
    if(n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
    return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  }
  function formatDate(v){
    if(!v) return '';
    var d = new Date(v);
    if(isNaN(d.getTime())) return String(v);
    var now = new Date();
    function p(n){ return n < 10 ? '0' + n : '' + n; }
    if(d.toDateString() === now.toDateString()){
      return '今天 ' + p(d.getHours()) + ':' + p(d.getMinutes());
    }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function hasAttr(el, name){ return el && el.hasAttribute && el.hasAttribute(name); }
  function closest(el, sel){
    while(el && el.nodeType === 1){
      if(el.matches ? el.matches(sel) : (el.msMatchesSelector && el.msMatchesSelector(sel))) return el;
      el = el.parentElement;
    }
    return null;
  }

  /* ---------------- 资源分类 ---------------- */
  function isFolder(item){
    return !!(item && (item.isFolder === true || item.isFolder === 1));
  }
  function itemKind(item){
    var k = item && item.kind;
    if(k === 'image' || k === 1) return 'image';
    if(k === 'video' || k === 2) return 'video';
    if(k === 'link' || k === 3) return 'link';
    return 'file';
  }
  function extOf(item){
    var ext = (item && item.ext) || '';
    if(!ext && item && item.name){
      var m = /\.([a-z0-9]+)$/i.exec(item.name);
      ext = m ? m[1] : '';
    }
    return String(ext).replace(/^\./, '').toLowerCase();
  }
  function isImageItem(item){
    return itemKind(item) === 'image' || IMAGE_EXTS.indexOf(extOf(item)) >= 0;
  }
  function isVideoItem(item){
    return itemKind(item) === 'video' || VIDEO_EXTS.indexOf(extOf(item)) >= 0;
  }
  function isLinkItem(item){
    return itemKind(item) === 'link';
  }
  function canImport(item){
    if(isImageItem(item)) return true;
    return OFFICE_CONVERT_EXTS.indexOf(extOf(item)) >= 0;
  }
  function previewKind(item){
    if(isImageItem(item)) return 'image';
    if(OFFICE_CONVERT_EXTS.indexOf(extOf(item)) >= 0) return 'pdf';
    return '';
  }
  function typeOf(item){
    if(isImageItem(item)) return 'image';
    if(isVideoItem(item)) return 'video';
    var ext = extOf(item);
    if(PPT_EXTS.indexOf(ext) >= 0 || PACKAGE_EXTS.indexOf(ext) >= 0) return 'courseware';
    if(DOC_EXTS.indexOf(ext) >= 0) return 'document';
    return 'other';
  }
  function iconInfo(item){
    if(isFolder(item)) return { icon:'fa-folder', label:'文件夹', cls:'folder' };
    var ext = extOf(item);
    if(isImageItem(item)) return { icon:'fa-file-image', label:'图片', cls:'img' };
    if(isVideoItem(item)) return { icon:'fa-file-video', label:'视频', cls:'video' };
    if(isLinkItem(item)) return { icon:'fa-link', label:'链接', cls:'link' };
    if(ext === 'pptx' || ext === 'ppt') return { icon:'fa-file-powerpoint', label:ext.toUpperCase(), cls:'ppt' };
    if(ext === 'pdf') return { icon:'fa-file-pdf', label:'PDF', cls:'pdf' };
    if(ext === 'doc' || ext === 'docx') return { icon:'fa-file-word', label:'WORD', cls:'doc' };
    if(ext === 'xls' || ext === 'xlsx') return { icon:'fa-file-excel', label:'EXCEL', cls:'xls' };
    if(ext === 'txt' || ext === 'md') return { icon:'fa-file-lines', label:'文本', cls:'txt' };
    if(PACKAGE_EXTS.indexOf(ext) >= 0) return { icon:'fa-file-zipper', label:'课件包', cls:'pkg' };
    if(ext) return { icon:'fa-file', label:ext.toUpperCase().slice(0, 5), cls:'file' };
    return { icon:'fa-file', label:'文件', cls:'file' };
  }
  function actionSpec(item){
    var ext = extOf(item);
    var acts = [];
    if(canImport(item)) acts.push({ act:'import', label:'导入画布', icon:'fa-file-import', cls:'primary' });
    if(ext === 'pptx') acts.push({ act:'play', label:'打开播放', icon:'fa-play', cls:'play' });
    if(ext === 'pnbx' || ext === 'course' || ext === 'zip'){
      acts.push({ act:'open', label:'打开课件', icon:'fa-folder-open', cls:'play' });
    }
    if(ext === 'txt' || ext === 'md') acts.push({ act:'open', label:'打开', icon:'fa-eye', cls:'primary' });
    if(isVideoItem(item)) acts.push({ act:'play-video', label:'播放', icon:'fa-play', cls:'play' });
    if(isLinkItem(item)) acts.push({ act:'open-link', label:'打开链接', icon:'fa-arrow-up-right-from-square', cls:'play' });
    if(!isLinkItem(item)) acts.push({ act:'download', label:'下载', icon:'fa-download', cls:'ghost' });
    if(!acts.length) acts.push({ act:'download', label:'下载', icon:'fa-download', cls:'primary' });
    return acts;
  }
  function actionButtonsHtml(item){
    return actionSpec(item).map(function(a){
      return '<button class="rl-act rl-act-' + a.cls + '" data-act="' + a.act + '" title="' + esc(a.label) + '">' +
        '<i class="fas ' + a.icon + '"></i><span>' + esc(a.label) + '</span></button>';
    }).join('');
  }

  /* ---------------- 文件夹路径 ---------------- */
  function buildFolderMaps(){
    state.folderMap = {};
    state.folderChildren = {};
    (state.folders || []).forEach(function(f){
      if(!f || !f.id) return;
      state.folderMap[String(f.id)] = f;
    });
    (state.folders || []).forEach(function(f){
      if(!f || !f.id) return;
      var p = f.parentId ? String(f.parentId) : '';
      (state.folderChildren[p] = state.folderChildren[p] || []).push(f);
    });
    Object.keys(state.folderChildren).forEach(function(k){
      state.folderChildren[k].sort(function(a, b){
        return String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN');
      });
    });
  }
  function folderPath(id){
    var out = [];
    var seen = {};
    while(id){
      if(seen[id]) break;
      var f = state.folderMap[id];
      if(!f) break;
      seen[id] = 1;
      out.unshift(f);
      id = f.parentId ? String(f.parentId) : '';
    }
    return out;
  }
  function expandAncestors(id){
    state.expanded = state.expanded || {};
    folderPath(id).forEach(function(f){
      if(f.parentId) state.expanded[String(f.parentId)] = true;
    });
  }
  function setFolder(id){
    state.folderId = id ? String(id) : null;
    state.q = '';
    state.subject = 'all';
    expandAncestors(state.folderId);
    syncSearchInput();
    // 路径区先立即更新，不等接口返回；数据回来后再整体刷新
    renderBreadcrumb();
    renderSidebar();
    loadData();
  }
  function setRoot(){
    state.folderId = null;
    state.q = '';
    state.subject = 'all';
    syncSearchInput();
    renderBreadcrumb();
    renderSidebar();
    loadData();
  }

  /* ---------------- 数据加载 ---------------- */
  function syncSearchInput(){
    var input = $('#rl-search-input');
    if(input) input.value = state.q || '';
    var clear = $('#rl-search-clear');
    if(clear) clear.classList.toggle('on', !!state.q);
  }
  function loadData(){
    if(!state.open) return;
    var seq = ++state.reqSeq;
    state.loading = true;
    renderGrid();
    var params = state.q ? { q: state.q } : (state.folderId ? { parentId: state.folderId } : {});
    // folders 接口只用于补全侧栏目录树；它失败/返回空时，items 里的文件夹项仍可撑起路径和当前层目录
    var foldersReq = window.EN10Platform.drive.folders().catch(function(){ return []; });
    Promise.all([
      window.EN10Platform.drive.items(params),
      foldersReq
    ]).then(function(res){
      if(seq !== state.reqSeq || !state.open) return;
      state.items = Array.isArray(res[0]) ? res[0] : [];
      var apiFolders = Array.isArray(res[1]) ? res[1] : [];
      apiFolders.forEach(function(f){
        if(f && f.id) state.knownFolders[String(f.id)] = Object.assign({}, state.knownFolders[String(f.id)] || {}, f);
      });
      state.loading = false;
      state.itemMap = {};
      state.items.forEach(function(it){
        if(!it || !it.id) return;
        var id = String(it.id);
        state.itemMap[id] = it;
        if(isFolder(it)){
          var base = state.knownFolders[id] || {};
          state.knownFolders[id] = Object.assign({}, base, {
            id: id,
            name: it.name || base.name || '',
            parentId: it.parentId != null ? it.parentId : (base.parentId != null ? base.parentId : null)
          });
        }
      });
      state.folders = Object.keys(state.knownFolders).map(function(id){ return state.knownFolders[id]; });
      buildFolderMaps();
      if(state.subject !== 'all' && !subjectList().some(function(s){ return s === state.subject; })){
        state.subject = 'all';
      }
      renderAll();
      refreshQuota();
    }).catch(function(err){
      if(seq !== state.reqSeq || !state.open) return;
      state.loading = false;
      if(err && err.status === 401){
        // 令牌过期：重新弹出统一登录，登录成功后留在资源库并自动重试
        window.EN10Platform.login().then(function(){
          if(state.open){ state.reqSeq++; loadData(); }
        }, function(e){
          if(e && e.code !== 'login_cancelled' && state.open) renderError(e);
        });
        return;
      }
      renderError(err);
    });
  }
  function subjectList(){
    var out = [];
    (state.items || []).forEach(function(it){
      if(isFolder(it)) return;
      var s = String(it.subject || '').trim();
      if(s && out.indexOf(s) < 0) out.push(s);
    });
    out.sort(function(a, b){ return a.localeCompare(b, 'zh-CN'); });
    return out;
  }
  function filteredFiles(){
    return (state.items || []).filter(function(it){
      if(isFolder(it)) return false;
      if(state.type !== 'all' && typeOf(it) !== state.type) return false;
      if(state.subject !== 'all' && String(it.subject || '') !== state.subject) return false;
      return true;
    });
  }
  function visibleFolders(){
    if(state.type !== 'all' || state.subject !== 'all') return [];
    return (state.items || []).filter(isFolder);
  }
  function sortFiles(list){
    var s = state.sort;
    list.sort(function(a, b){
      function time(x){ var d = new Date((x && (x.updatedAt || x.createdAt)) || 0).getTime(); return isNaN(d) ? 0 : d; }
      if(s === 'name') return String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN');
      if(s === 'size') return (Number(b.size) || 0) - (Number(a.size) || 0);
      if(s === 'created') return time(b) - time(a);
      return time(b) - time(a);
    });
    return list;
  }

  /* ---------------- 缩略图 ---------------- */
  function imageThumb(blob){
    return new Promise(function(resolve, reject){
      var url = URL.createObjectURL(blob);
      var img = new Image();
      img.onload = function(){
        try{
          var w = img.naturalWidth || img.width || 1;
          var h = img.naturalHeight || img.height || 1;
          var scale = Math.min(1, 480 / w, 300 / h);
          var cv = document.createElement('canvas');
          cv.width = Math.max(1, Math.round(w * scale));
          cv.height = Math.max(1, Math.round(h * scale));
          var c = cv.getContext('2d');
          c.fillStyle = '#ffffff';
          c.fillRect(0, 0, cv.width, cv.height);
          c.drawImage(img, 0, 0, cv.width, cv.height);
          URL.revokeObjectURL(url);
          resolve(cv.toDataURL('image/jpeg', 0.78));
        }catch(e){
          URL.revokeObjectURL(url);
          reject(e);
        }
      };
      img.onerror = function(){
        URL.revokeObjectURL(url);
        reject(new Error('图片预览失败'));
      };
      img.src = url;
    });
  }
  function pdfThumb(blob){
    if(typeof window.pdfjsLib === 'undefined'){
      return Promise.reject(new Error('PDF 预览组件不可用'));
    }
    return blob.arrayBuffer().then(function(buf){
      return window.pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise;
    }).then(function(pdf){
      return pdf.getPage(1).then(function(page){
        var base = page.getViewport({ scale: 1 });
        var scale = Math.min(480 / base.width, 300 / base.height, 2);
        var viewport = page.getViewport({ scale: scale });
        var cv = document.createElement('canvas');
        cv.width = Math.max(1, Math.ceil(viewport.width));
        cv.height = Math.max(1, Math.ceil(viewport.height));
        var ctx = cv.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, cv.width, cv.height);
        return page.render({ canvasContext: ctx, viewport: viewport }).promise.then(function(){
          try{ pdf.destroy(); }catch(e){}
          return cv.toDataURL('image/jpeg', 0.8);
        });
      });
    });
  }
  function loadThumb(item){
    var kind = previewKind(item);
    if(kind === 'image'){
      return window.EN10Platform.files.downloadBlob(item).then(imageThumb);
    }
    if(kind === 'pdf'){
      return window.EN10Platform.files.previewBlob(item).then(pdfThumb);
    }
    return Promise.reject(new Error('没有预览'));
  }
  function queueThumb(item){
    if(!item || !item.id) return;
    var id = String(item.id);
    if(!previewKind(item)) return;
    var cur = state.thumbs[id];
    if(cur && (cur.status === 'ok' || cur.status === 'loading')) return;
    var gen = state.gen;
    state.thumbs[id] = { status: 'loading' };
    thumbQueue.push({ item: item, gen: gen });
    // 以 loading 状态重新绘制一次，让卡片显示转圈
    paintThumb(id);
    pumpThumbQueue();
  }
  function pumpThumbQueue(){
    while(thumbRunning < THUMB_MAX && thumbQueue.length){
      var job = thumbQueue.shift();
      if(!job || job.gen !== state.gen) continue;
      thumbRunning++;
      (function(job){
        loadThumb(job.item).then(function(url){
          if(job.gen !== state.gen) return;
          state.thumbs[String(job.item.id)] = { status: 'ok', url: url };
          paintThumb(String(job.item.id));
        }, function(err){
          if(job.gen !== state.gen) return;
          state.thumbs[String(job.item.id)] = { status: 'err', error: (err && err.message) || '预览失败' };
          paintThumb(String(job.item.id));
        }).then(function(){
          thumbRunning--;
          pumpThumbQueue();
        });
      })(job);
    }
  }
  function paintThumb(id){
    if(!state.overlay) return;
    var rec = state.thumbs[id];
    if(!rec) return;
    var nodes = state.overlay.querySelectorAll('[data-thumb-img]');
    for(var i = 0; i < nodes.length; i++){
      var img = nodes[i];
      if(img.getAttribute('data-thumb-img') !== id) continue;
      var wrap = img.parentNode;
      if(rec.status === 'ok'){
        img.src = rec.url;
        img.classList.add('on');
        if(wrap){
          wrap.classList.remove('rl-need-thumb');
          wrap.removeAttribute('data-need-thumb');
          var ph = wrap.querySelector('.rl-thumb-ph');
          if(ph) ph.style.display = 'none';
          var load = wrap.querySelector('.rl-thumb-load');
          if(load) load.style.display = 'none';
        }
      } else if(rec.status === 'err'){
        if(wrap){
          wrap.classList.remove('rl-need-thumb');
          wrap.removeAttribute('data-need-thumb');
          wrap.classList.add('rl-thumb-failed');
          var load2 = wrap.querySelector('.rl-thumb-load');
          if(load2) load2.style.display = 'none';
        }
      } else if(rec.status === 'loading'){
        if(wrap){
          wrap.classList.add('rl-need-thumb');
          var load3 = wrap.querySelector('.rl-thumb-load');
          if(load3) load3.style.display = '';
        }
      }
    }
  }
  function setupThumbObserver(){
    if(thumbObserver){
      try{ thumbObserver.disconnect(); }catch(e){}
      thumbObserver = null;
    }
    if(!state.overlay) return;
    var nodes = state.overlay.querySelectorAll('[data-need-thumb]');
    if(!nodes.length) return;
    var queue = function(node){
      var id = node.getAttribute('data-need-thumb');
      if(!id) return;
      var item = state.itemMap[id];
      if(item) queueThumb(item);
    };
    if(typeof window.IntersectionObserver === 'undefined'){
      for(var i = 0; i < nodes.length; i++) queue(nodes[i]);
      return;
    }
    var root = $('#rl-content') || null;
    thumbObserver = new IntersectionObserver(function(entries){
      entries.forEach(function(en){
        if(!en.isIntersecting) return;
        var node = en.target;
        try{ thumbObserver.unobserve(node); }catch(e){}
        queue(node);
      });
    }, { root: root, rootMargin: '260px 0px' });
    for(var j = 0; j < nodes.length; j++) thumbObserver.observe(nodes[j]);
  }

  /* ---------------- 渲染 ---------------- */
  function renderHeader(){
    var u = window.EN10Platform.user() || {};
    var nameEl = $('#rl-user-name');
    var avatar = $('#rl-user-avatar');
    var userBtn = $('#rl-user-btn');
    if(nameEl) nameEl.textContent = u.displayName || u.username || 'AgoraIn 账号';
    if(avatar) avatar.textContent = String(u.displayName || u.username || 'A').charAt(0).toUpperCase();
    if(userBtn) userBtn.title = (u.displayName || u.username || '') + (u.loginName ? ' · ' + u.loginName : '');
    var quotaEl = $('#rl-quota-value');
    if(quotaEl){
      if(state.quota && state.quota.balanceYuan != null){
        quotaEl.textContent = '¥ ' + (Number(state.quota.balanceYuan) || 0).toFixed(2);
      } else {
        quotaEl.textContent = '--';
      }
    }
    var pill = $('#rl-ai-pill');
    if(pill) pill.title = '平台 AI 额度（当前区域）';
  }
  function renderTabs(){
    var host = $('#rl-tabs');
    if(!host) return;
    var files = (state.items || []).filter(function(it){
      if(isFolder(it)) return false;
      if(state.subject !== 'all' && String(it.subject || '') !== state.subject) return false;
      return true;
    });
    var counts = { all: 0, courseware: 0, document: 0, image: 0, video: 0, other: 0 };
    files.forEach(function(it){
      counts.all++;
      var t = typeOf(it);
      counts[t] = (counts[t] || 0) + 1;
    });
    host.innerHTML = TYPE_ORDER.map(function(t){
      return '<button class="rl-tab' + (state.type === t ? ' on' : '') + '" data-type="' + t + '">' +
        TYPE_LABELS[t] + '<em>' + (counts[t] || 0) + '</em></button>';
    }).join('');
  }
  function renderSubjects(){
    var host = $('#rl-subjects');
    if(!host) return;
    var subs = subjectList();
    if(!subs.length){ host.innerHTML = ''; return; }
    host.innerHTML = '<span class="rl-filter-label"><i class="fas fa-book-open"></i> 学科</span>' +
      '<button class="rl-chip' + (state.subject === 'all' ? ' on' : '') + '" data-subject="all">全部</button>' +
      subs.map(function(s){
        return '<button class="rl-chip' + (state.subject === s ? ' on' : '') + '" data-subject="' + esc(s) + '">' + esc(s) + '</button>';
      }).join('');
  }
  function renderBreadcrumb(){
    var host = $('#rl-breadcrumb');
    if(!host) return;
    var html = '<button class="rl-crumb" data-crumb-root="1"><i class="fas fa-house"></i>全部文件</button>';
    if(state.q){
      html += '<i class="fas fa-chevron-right rl-crumb-sep"></i>' +
        '<span class="rl-crumb-current"><i class="fas fa-magnifying-glass"></i>搜索：' + esc(state.q) + '</span>';
    } else {
      folderPath(state.folderId).forEach(function(f, i){
        html += '<i class="fas fa-chevron-right rl-crumb-sep"></i>' +
          '<button class="rl-crumb' + (i === folderPath(state.folderId).length - 1 ? ' current' : '') +
          '" data-crumb="' + esc(f.id) + '">' + esc(f.name) + '</button>';
      });
    }
    host.innerHTML = html;
  }
  function renderFolderNode(f, depth, out){
    var id = String(f.id);
    var kids = state.folderChildren[id] || [];
    var open = !!state.expanded[id];
    var active = !state.q && state.folderId === id;
    out.push(
      '<div class="rl-folder-node" style="--d:' + depth + '">' +
        '<button class="rl-folder-toggle' + (kids.length ? '' : ' empty') + '" data-folder-toggle="' + esc(id) + '" title="展开/收起">' +
          '<i class="fas fa-caret-' + (open ? 'down' : 'right') + '"></i></button>' +
        '<button class="rl-folder-link' + (active ? ' on' : '') + '" data-folder="' + esc(id) + '" title="' + esc(f.name) + '">' +
          '<i class="fas fa-folder' + (open ? '-open' : '') + '"></i><span>' + esc(f.name) + '</span></button>' +
      '</div>'
    );
    if(open){
      kids.forEach(function(k){ renderFolderNode(k, depth + 1, out); });
    }
  }
  function renderSidebar(){
    var host = $('#rl-folders');
    if(!host) return;
    var out = [];
    var rootActive = !state.q && !state.folderId;
    out.push(
      '<button class="rl-folder-link rl-folder-all' + (rootActive ? ' on' : '') + '" data-folder="" title="全部文件">' +
        '<i class="fas fa-folder-tree"></i><span>全部文件</span>' +
      '</button>'
    );
    var roots = state.folderChildren[''] || [];
    if(roots.length){
      roots.forEach(function(f){ renderFolderNode(f, 0, out); });
    } else {
      out.push('<div class="rl-side-empty">暂无文件夹</div>');
    }
    host.innerHTML = out.join('');
  }
  function cardHtml(item){
    var id = String(item.id || '');
    var folder = isFolder(item);
    var info = iconInfo(item);
    var name = String(item.name || '未命名');
    if(folder){
      return '<div class="rl-card rl-folder-card" data-id="' + esc(id) + '" tabindex="0" role="button" title="双击或点击打开文件夹">' +
        '<div class="rl-thumb"><div class="rl-thumb-ph rl-ph-folder"><i class="fas fa-folder"></i><span>文件夹</span></div></div>' +
        '<div class="rl-card-body">' +
          '<div class="rl-card-name">' + esc(name) + '</div>' +
          '<div class="rl-card-meta"><span>' + esc(formatDate(item.updatedAt || item.createdAt)) + '</span></div>' +
        '</div>' +
      '</div>';
    }
    var preview = !!previewKind(item);
    var rec = state.thumbs[id];
    var hasThumb = preview && rec && rec.status === 'ok';
    var loading = preview && rec && rec.status === 'loading';
    var need = preview && !hasThumb && !loading;
    var imgHtml = preview
      ? '<img class="rl-thumb-img' + (hasThumb ? ' on' : '') + '" data-thumb-img="' + esc(id) + '"' +
          (hasThumb ? ' src="' + esc(rec.url) + '"' : '') + ' alt="" loading="lazy">'
      : '';
    var phHtml = '<div class="rl-thumb-ph rl-ph-' + info.cls + '"' + (hasThumb ? ' style="display:none"' : '') + '>' +
      '<i class="fas ' + info.icon + '"></i><span>' + esc(info.label) + '</span></div>';
    var loadHtml = preview
      ? '<div class="rl-thumb-load"' + (loading ? '' : ' style="display:none"') + '><i class="fas fa-circle-notch fa-spin"></i></div>'
      : '';
    var meta = [];
    if(item.subject) meta.push('<span class="rl-tag">' + esc(item.subject) + '</span>');
    if(item.size) meta.push('<span>' + esc(formatSize(item.size)) + '</span>');
    meta.push('<span>' + esc(formatDate(item.updatedAt || item.createdAt)) + '</span>');
    return '<div class="rl-card" data-id="' + esc(id) + '" tabindex="0" role="button" title="' + esc(name) + '">' +
      '<div class="rl-thumb' + (need ? ' rl-need-thumb' : '') + '"' + (need ? ' data-need-thumb="' + esc(id) + '"' : '') + '>' +
        imgHtml + phHtml + loadHtml +
        '<span class="rl-badge rl-badge-' + info.cls + '">' + esc(info.label) + '</span>' +
        '<div class="rl-card-actions">' + actionButtonsHtml(item) + '</div>' +
      '</div>' +
      '<div class="rl-card-body">' +
        '<div class="rl-card-name">' + esc(name) + '</div>' +
        '<div class="rl-card-meta">' + meta.join('') + '</div>' +
      '</div>' +
    '</div>';
  }
  function skeletonHtml(){
    var out = '';
    for(var i = 0; i < 8; i++){
      out += '<div class="rl-sk-card"><div class="rl-sk-thumb"></div><div class="rl-sk-line"></div><div class="rl-sk-line short"></div></div>';
    }
    return out;
  }
  function renderGrid(){
    var content = $('#rl-content');
    if(!content) return;
    if(state.loading){
      content.innerHTML = '<div class="rl-grid rl-skeleton">' + skeletonHtml() + '</div>';
      var total = $('#rl-total');
      if(total) total.textContent = '正在读取资源库…';
      return;
    }
    var folders = visibleFolders().slice();
    folders.sort(function(a, b){ return String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN'); });
    var files = sortFiles(filteredFiles());
    var totalCount = folders.length + files.length;
    if(!totalCount){
      var msg = state.q ? '没有找到相关资源' : (state.folderId ? '这个文件夹是空的' : '资源库里还没有文件');
      var hint = state.q ? '换个关键词，或清除搜索查看全部资源' :
        (state.folderId ? '返回上一级文件夹，或在 AgoraIn 主站上传资源' : '在 AgoraIn 主站上传课件、文档或图片后会自动出现在这里');
      content.innerHTML = '<div class="rl-empty"><div class="rl-empty-icon"><i class="fas fa-folder-open"></i></div>' +
        '<b>' + esc(msg) + '</b><span>' + esc(hint) + '</span></div>';
    } else {
      content.innerHTML = folders.concat(files).map(cardHtml).join('');
    }
    content.classList.toggle('list', state.view === 'list');
    var totalEl = $('#rl-total');
    if(totalEl){
      var parts = [];
      if(folders.length) parts.push(folders.length + ' 个文件夹');
      if(files.length) parts.push(files.length + ' 个文件');
      totalEl.textContent = '共 ' + totalCount + ' 项' + (parts.length ? ' · ' + parts.join(' · ') : '');
    }
    var viewBtns = state.overlay ? state.overlay.querySelectorAll('[data-view]') : [];
    for(var i = 0; i < viewBtns.length; i++) viewBtns[i].classList.toggle('on', viewBtns[i].getAttribute('data-view') === state.view);
    setupThumbObserver();
  }
  function renderError(err){
    var content = $('#rl-content');
    if(!content) return;
    var msg = (err && err.message) || '加载资源库失败';
    var hint = '';
    if(err && (err.code === 'platform_region' || /主区域/.test(msg))){
      hint = '请使用区域账号（用户名@区域）登录，例如 teacher@school01；主区域账号仅用于平台管理。';
    } else if(err && err.status === 403){
      hint = '当前账号没有资源库权限，请确认已在平台开启资源管理权限。';
    } else if(err && err.status === 404){
      hint = '平台可能尚未部署最新资源库接口，请确认 AgoraIn 主站已升级到最新版本。';
    } else {
      hint = '请检查网络连接，或稍后点击右上角刷新重试。';
    }
    content.innerHTML = '<div class="rl-empty rl-error"><div class="rl-empty-icon"><i class="fas fa-triangle-exclamation"></i></div>' +
      '<b>' + esc(msg) + '</b><span>' + esc(hint) + '</span>' +
      '<button class="rl-retry" id="rl-retry"><i class="fas fa-rotate"></i> 重新加载</button></div>';
    var totalEl = $('#rl-total');
    if(totalEl) totalEl.textContent = '加载失败';
  }
  function renderAll(){
    renderHeader();
    renderSidebar();
    renderTabs();
    renderSubjects();
    renderBreadcrumb();
    renderGrid();
  }

  /* ---------------- 详情 / 弹窗 ---------------- */
  function closeDetail(){
    var el = $('.rl-detail-overlay');
    if(!el) return;
    try{ if(typeof el._revoke === 'function') el._revoke(); }catch(e){}
    if(el.parentNode) el.parentNode.removeChild(el);
  }
  function detailThumbHtml(item){
    var info = iconInfo(item);
    var id = String(item.id || '');
    var preview = !!previewKind(item);
    var rec = state.thumbs[id];
    var hasThumb = preview && rec && rec.status === 'ok';
    var loading = preview && rec && rec.status === 'loading';
    var need = preview && !hasThumb && !loading;
    return '<div class="rl-detail-preview rl-thumb' + (need ? ' rl-need-thumb' : '') + '"' + (need ? ' data-need-thumb="' + esc(id) + '"' : '') + '>' +
      (preview ? '<img class="rl-detail-img rl-thumb-img' + (hasThumb ? ' on' : '') + '" data-thumb-img="' + esc(id) + '"' +
        (hasThumb ? ' src="' + esc(rec.url) + '"' : '') + ' alt="">' : '') +
      '<div class="rl-thumb-ph rl-ph-' + info.cls + '"' + (hasThumb ? ' style="display:none"' : '') + '>' +
        '<i class="fas ' + info.icon + '"></i><span>' + esc(info.label) + '</span></div>' +
      (preview ? '<div class="rl-thumb-load"' + (loading ? '' : ' style="display:none"') + '><i class="fas fa-circle-notch fa-spin"></i></div>' : '') +
    '</div>';
  }
  function showDetail(item){
    closeDetail();
    var info = iconInfo(item);
    var rows = [];
    if(item.subject) rows.push(['学科', item.subject]);
    if(item.size) rows.push(['大小', formatSize(item.size)]);
    rows.push(['更新时间', formatDate(item.updatedAt || item.createdAt) || '—']);
    if(item.uploadedBy) rows.push(['上传人', item.uploadedBy]);
    if(extOf(item)) rows.push(['格式', extOf(item).toUpperCase()]);
    var metaHtml = rows.map(function(r){
      return '<div class="rl-detail-row"><span>' + esc(r[0]) + '</span><b>' + esc(r[1]) + '</b></div>';
    }).join('');
    var el = document.createElement('div');
    el.className = 'rl-detail-overlay';
    el.setAttribute('data-id', String(item.id));
    el.innerHTML =
      '<div class="rl-detail-card">' +
        '<button class="rl-detail-close" title="关闭"><i class="fas fa-times"></i></button>' +
        '<div class="rl-detail-left">' + detailThumbHtml(item) + '</div>' +
        '<div class="rl-detail-right">' +
          '<div class="rl-detail-top"><span class="rl-badge rl-badge-' + info.cls + '">' + esc(info.label) + '</span></div>' +
          '<h3>' + esc(item.name || '未命名') + '</h3>' +
          '<div class="rl-detail-meta">' + metaHtml + '</div>' +
          '<div class="rl-detail-actions">' + actionButtonsHtml(item) + '</div>' +
        '</div>' +
      '</div>';
    state.overlay.appendChild(el);
    // 详情里的预览也跟着缩略图加载
    var preview = previewKind(item);
    if(preview){
      var rec = state.thumbs[String(item.id)];
      if(rec && rec.status === 'ok') paintThumb(String(item.id));
      else if(rec && rec.status === 'err') paintThumb(String(item.id));
      else queueThumb(item);
    }
  }

  /* ---------------- 动作 ---------------- */
  function showBusy(text){
    state.busy = true;
    var el = $('#rl-busy');
    var t = $('#rl-busy-text');
    if(t) t.textContent = text || '处理中…';
    if(el) el.classList.add('on');
  }
  function hideBusy(){
    state.busy = false;
    var el = $('#rl-busy');
    if(el) el.classList.remove('on');
  }
  function blobToFile(blob, name, type){
    try{
      return new File([blob], name, { type: type || blob.type || 'application/octet-stream' });
    }catch(e){
      // 旧 WebView 没有 File 构造器时退回 Blob + 名称属性
      try{ blob.name = name; }catch(err){}
      return blob;
    }
  }
  function fileFor(item, blob, forceExt){
    var name = window.EN10Platform.files.fileName(item);
    if(forceExt && !new RegExp('\\.' + forceExt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i').test(name)){
      var dot = name.lastIndexOf('.');
      name = (dot > 0 ? name.slice(0, dot) : name) + '.' + forceExt;
    }
    return blobToFile(blob, name);
  }
  function closeForBoard(){
    var gateOpen = false;
    try{ gateOpen = !!(window.EN10Startup && window.EN10Startup.isOpen && window.EN10Startup.isOpen()); }catch(e){}
    closeLibrary();
    if(gateOpen){
      try{ window.EN10Startup.close(); }catch(e){}
    }
  }
  function importToCanvas(item){
    var ext = extOf(item);
    if(isImageItem(item)){
      return window.EN10Platform.files.downloadBlob(item).then(function(blob){
        var file = fileFor(item, blob);
        closeForBoard();
        if(window.EN10 && typeof EN10.insertImageFile === 'function'){
          EN10.insertImageFile(file);
        } else {
          var reader = new FileReader();
          reader.onload = function(ev){
            if(window.EN10 && EN10.insertImage){
              var probe = new Image();
              probe.onload = function(){
                EN10.insertImage(String(ev.target.result || ''), probe.naturalWidth, probe.naturalHeight);
              };
              probe.onerror = function(){ toast('图片预览失败', 'fa-exclamation-triangle'); };
              probe.src = String(ev.target.result || '');
            }
          };
          reader.readAsDataURL(blob);
        }
      });
    }
    if(ext === 'pdf'){
      return window.EN10Platform.files.downloadBlob(item).then(function(blob){
        var file = fileFor(item, blob, 'pdf');
        closeForBoard();
        if(window.EN10 && typeof EN10.importPdf === 'function') EN10.importPdf(file);
        else if(window.EN10 && typeof EN10.openAnyFile === 'function') EN10.openAnyFile(file);
        else toast('当前版本不支持导入 PDF', 'fa-exclamation-triangle');
      });
    }
    // doc/docx/xls/xlsx/ppt/pptx/odt...：由平台服务端转成 PDF 后按页导入画布
    return window.EN10Platform.files.previewBlob(item).then(function(blob){
      var file = fileFor(item, blob, 'pdf');
      closeForBoard();
      if(window.EN10 && typeof EN10.importPdf === 'function') EN10.importPdf(file);
      else if(window.EN10 && typeof EN10.openAnyFile === 'function') EN10.openAnyFile(file);
      else toast('当前版本不支持导入 PDF', 'fa-exclamation-triangle');
    });
  }
  function openPresentation(item){
    return window.EN10Platform.files.downloadBlob(item).then(function(blob){
      var file = fileFor(item, blob);
      closeForBoard();
      if(window.EN10 && typeof EN10.openAnyFile === 'function') EN10.openAnyFile(file);
      else toast('当前版本不支持打开该文件', 'fa-exclamation-triangle');
    });
  }
  function openItem(item){
    if(isLinkItem(item)){
      var token = window.EN10Platform.token();
      var base = window.EN10Platform.config().base;
      var url = base + '/api/v4/drive/items/' + encodeURIComponent(item.id) + '/download?token=' + encodeURIComponent(token);
      window.open(url, '_blank', 'noopener');
      return Promise.resolve();
    }
    return window.EN10Platform.files.downloadBlob(item).then(function(blob){
      var file = fileFor(item, blob);
      closeForBoard();
      if(window.EN10 && typeof EN10.openAnyFile === 'function') EN10.openAnyFile(file);
      else toast('当前版本不支持打开该文件', 'fa-exclamation-triangle');
    });
  }
  function playVideo(item){
    return window.EN10Platform.files.downloadBlob(item).then(function(blob){
      var url = URL.createObjectURL(blob);
      closeDetail();
      var el = document.createElement('div');
      el.className = 'rl-detail-overlay rl-video-overlay';
      el.innerHTML = '<div class="rl-video-card">' +
        '<button class="rl-detail-close" title="关闭"><i class="fas fa-times"></i></button>' +
        '<video controls autoplay playsinline src="' + url + '"></video>' +
        '<div class="rl-video-name">' + esc(item.name || '视频') + '</div>' +
      '</div>';
      state.overlay.appendChild(el);
      var revoke = function(){ try{ URL.revokeObjectURL(url); }catch(e){} };
      el._revoke = revoke;
      el.addEventListener('click', function(e){
        if(e.target === el){ revoke(); el.parentNode && el.parentNode.removeChild(el); }
      });
      var closeBtn = el.querySelector('.rl-detail-close');
      if(closeBtn) closeBtn.onclick = function(){ revoke(); el.parentNode && el.parentNode.removeChild(el); };
    });
  }
  function downloadItem(item){
    var isF = isFolder(item);
    var name = window.EN10Platform.files.fileName(item) || 'download';
    if(isF && !/\.zip$/i.test(name)) name += '.zip';
    return window.EN10Platform.files.downloadBlob(item).then(function(blob){
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(function(){
        try{ a.parentNode && a.parentNode.removeChild(a); }catch(e){}
        try{ URL.revokeObjectURL(url); }catch(e){}
      }, 60000);
      toast('已开始下载：' + name, 'fa-download');
    });
  }
  function runAction(action, item){
    if(!item || state.busy) return;
    var labels = {
      import: '正在准备导入画布…',
      play: '正在下载 PPT…',
      open: '正在打开文件…',
      download: '正在下载…',
      'play-video': '正在加载视频…',
      'open-link': '正在打开链接…'
    };
    // 下载不遮挡资源列表，其余动作显示遮罩
    var blocking = action !== 'download' && action !== 'open-link';
    if(blocking) showBusy(labels[action] || '处理中…');
    var p;
    if(action === 'import') p = importToCanvas(item);
    else if(action === 'play') p = openPresentation(item);
    else if(action === 'open') p = openItem(item);
    else if(action === 'play-video') p = playVideo(item);
    else if(action === 'open-link') p = openItem(item);
    else if(action === 'download') p = downloadItem(item);
    else p = Promise.reject(new Error('未知操作'));
    p.then(function(){
      if(blocking) hideBusy();
    }, function(err){
      if(blocking) hideBusy();
      if(err && err.name === 'AbortError') return;
      var msg = (err && err.message) || '操作失败';
      if(err && err.status === 402) msg = '平台 AI 额度不足，但当前操作不需要 AI；请稍后重试或联系管理员';
      if(err && err.status === 404) msg = '文件不存在或已被从资源库删除';
      if(err && err.code === 'platform_region') msg = '主区域账号不能使用资源库，请改用区域账号登录';
      toast(msg, 'fa-exclamation-triangle');
    });
  }

  /* ---------------- 事件 ---------------- */
  function closeLibrary(){
    if(!state.overlay) return;
    closeDetail();
    state.open = false;
    state.busy = false;
    state.loading = false;
    state.gen++;
    thumbQueue = [];
    if(thumbObserver){ try{ thumbObserver.disconnect(); }catch(e){} thumbObserver = null; }
    if(state.keyHandler){
      try{ document.removeEventListener('keydown', state.keyHandler); }catch(e){}
      state.keyHandler = null;
    }
    if(state.unsubscribe){ try{ state.unsubscribe(); }catch(e){} state.unsubscribe = null; }
    var el = state.overlay;
    state.overlay = null;
    if(el && el.parentNode) el.parentNode.removeChild(el);
    document.documentElement.classList.remove('rl-open');
  }
  function refreshQuota(){
    if(!state.open || !window.EN10Platform) return;
    window.EN10Platform.ai.quota().then(function(q){
      if(!state.open) return;
      state.quota = q || null;
      renderHeader();
    }, function(){
      if(!state.open) return;
      state.quota = null;
      renderHeader();
    });
  }
  /* ---------------- WebDAV 挂载 ---------------- */
  function openDavModal(){
    if(!window.EN10 || typeof EN10.openModal !== 'function'){
      toast('白板弹窗未加载，无法打开 WebDAV 面板', 'fa-exclamation-triangle');
      return;
    }
    if(!window.EN10Platform || !EN10Platform.drive || !EN10Platform.drive.davCredential){
      toast('平台模块未加载或版本过旧，无法使用 WebDAV', 'fa-exclamation-triangle');
      return;
    }
    var base = (EN10Platform.config && EN10Platform.config().base) || 'https://agorain.615mc.cn';
    var davUrl = String(base).replace(/\/+$/, '') + '/api/v4/dav-in/';
    var cred = null;
    var overlay = EN10.openModal({
      title: 'WebDAV 挂载资源库',
      cls: 'rl-dav-modal',
      content: '<div class="rl-dav" id="rl-dav-body">' +
        '<div class="rl-dav-loading"><i class="fas fa-circle-notch fa-spin"></i><span>正在获取 AgoraIn WebDAV 凭据…</span></div>' +
        '</div>',
      actions: [{ id:'close', label:'关闭', type:'cancel' }]
    });
    var body = overlay.querySelector('#rl-dav-body');

    function renderError(err){
      if(!body) return;
      var msg = (err && err.message) || '获取 WebDAV 凭据失败';
      var hint = '请检查网络后重试。';
      if(err && err.code === 'platform_region') hint = '主区域账号不能使用资源库，请改用区域账号登录，例如 teacher@school01。';
      else if(err && err.status === 401) hint = '请先登录 AgoraIn 账号。';
      else if(err && err.status === 403) hint = '当前 AgoraIn 账号没有资源库管理权限，或平台未开启 WebDAV 收件入口。';
      else if(err && err.status === 404) hint = '平台可能尚未部署 WebDAV 凭据接口，请确认 AgoraIn 主站已升级。';
      body.innerHTML =
        '<div class="rl-dav-error">' +
          '<div class="rl-dav-error-icon"><i class="fas fa-triangle-exclamation"></i></div>' +
          '<b>' + esc(msg) + '</b>' +
          '<span>' + esc(hint) + '</span>' +
          '<button type="button" class="rl-dav-retry" data-dav-retry="1"><i class="fas fa-rotate"></i> 重试</button>' +
        '</div>';
    }

    function renderCred(){
      if(!body) return;
      var username = String((cred && cred.username) || '');
      var password = String((cred && cred.password) || '');
      if(!username || !password){
        renderError(new Error('平台未返回 WebDAV 凭据'));
        return;
      }
      body.innerHTML =
        '<div class="rl-dav-lead">' +
          '<div class="rl-dav-lead-icon"><i class="fas fa-hard-drive"></i></div>' +
          '<div><b>把 AgoraIn 资源库挂载为本地磁盘</b>' +
            '<span>用支持 WebDAV 的文件管理器或客户端连接后，可直接浏览、上传、重命名、移动资源库文件；上传完成后会自动进入资源库。</span></div>' +
        '</div>' +
        '<div class="rl-dav-rows">' +
          '<div class="rl-dav-row">' +
            '<span class="rl-dav-k">服务器地址</span>' +
            '<code id="rl-dav-url">' + esc(davUrl) + '</code>' +
            '<button type="button" class="rl-dav-copy" data-dav-copy="url"><i class="fas fa-copy"></i>复制</button>' +
          '</div>' +
          '<div class="rl-dav-row">' +
            '<span class="rl-dav-k">用户名</span>' +
            '<code id="rl-dav-user">' + esc(username) + '</code>' +
            '<button type="button" class="rl-dav-copy" data-dav-copy="user"><i class="fas fa-copy"></i>复制</button>' +
          '</div>' +
          '<div class="rl-dav-row">' +
            '<span class="rl-dav-k">密码</span>' +
            '<code id="rl-dav-pass">' + esc(password) + '</code>' +
            '<button type="button" class="rl-dav-copy" data-dav-copy="pass"><i class="fas fa-copy"></i>复制</button>' +
          '</div>' +
        '</div>' +
        '<div class="rl-dav-toolbar">' +
          '<button type="button" class="rl-dav-copyall" data-dav-copy="all"><i class="fas fa-clipboard"></i>复制全部连接信息</button>' +
          '<span class="rl-dav-auth">认证方式：Basic</span>' +
        '</div>' +
        '<div class="rl-dav-notes">' +
          '<b>使用说明</b>' +
          '<ul>' +
            '<li>Windows 推荐 RaiDrive 或 rclone mount；系统自带 WebDAV 单文件约 50MB 限制，大文件容易失败。</li>' +
            '<li>macOS 访达：菜单栏「前往 → 连接服务器」，输入上面的服务器地址、用户名和密码。</li>' +
            '<li>密码是 AgoraIn 资源库的 WebDAV 挂载专用密码，不是 AgoraIn 登录密码；请勿分享。</li>' +
            '<li>也可用「用户名@区域 + AgoraIn 登录密码」连接；挂载盘里的上传 / 移动 / 删除会直接作用到资源库，请谨慎操作。</li>' +
          '</ul>' +
        '</div>';
    }

    function loadCred(){
      if(!body) return;
      body.innerHTML = '<div class="rl-dav-loading"><i class="fas fa-circle-notch fa-spin"></i><span>正在获取 AgoraIn WebDAV 凭据…</span></div>';
      EN10Platform.drive.davCredential().then(function(res){
        if(!document.body.contains(overlay)) return;
        cred = res || null;
        renderCred();
      }, function(err){
        if(!document.body.contains(overlay)) return;
        renderError(err);
      });
    }

    overlay.addEventListener('click', function(e){
      var t = e.target;
      if(!t || !t.closest) return;
      if(t.closest('[data-dav-retry]')){ loadCred(); return; }
      var btn = t.closest('[data-dav-copy]');
      if(!btn) return;
      var kind = btn.getAttribute('data-dav-copy');
      var text = '';
      var label = 'WebDAV 连接信息';
      if(kind === 'url'){ text = davUrl; label = '服务器地址'; }
      else if(kind === 'user'){ text = String((cred && cred.username) || ''); label = '用户名'; }
      else if(kind === 'pass'){ text = String((cred && cred.password) || ''); label = '密码'; }
      else if(kind === 'all'){
        text = 'WebDAV 服务器：' + davUrl + '\n用户名：' + String((cred && cred.username) || '') +
          '\n密码：' + String((cred && cred.password) || '') + '\n认证方式：Basic';
        label = '全部连接信息';
      }
      if(!text) return;
      copyText(text).then(function(){
        toast('已复制' + label, 'fa-copy');
      }, function(){
        toast('复制失败，请手动选择文本复制', 'fa-exclamation-triangle');
      });
    });

    loadCred();
  }

  function onShellClick(e){
    var t = e.target;
    if(!t || !state.overlay) return;

    if(closest(t, '.rl-detail-overlay') && t.classList && t.classList.contains('rl-detail-overlay')){
      closeDetail();
      return;
    }
    if(closest(t, '.rl-detail-close')){
      closeDetail();
      return;
    }
    if(closest(t, '.rl-busy')){
      return;
    }
    var act = closest(t, '[data-act]');
    if(act){
      var holder = closest(act, '[data-id]');
      var id = holder ? holder.getAttribute('data-id') : '';
      var item = id && state.itemMap[id];
      if(item) runAction(act.getAttribute('data-act'), item);
      return;
    }
    if(closest(t, '#rl-retry')){ loadData(); return; }
    if(closest(t, '#rl-close')){ closeLibrary(); return; }
    if(closest(t, '#rl-refresh')){
      var btn = closest(t, '#rl-refresh');
      if(btn) btn.classList.add('spinning');
      loadData();
      setTimeout(function(){ if(btn) btn.classList.remove('spinning'); }, 900);
      refreshQuota();
      return;
    }
    if(closest(t, '#rl-user-btn')){
      if(window.EN10Platform && EN10Platform.openAccount) EN10Platform.openAccount().catch(function(){});
      return;
    }
    if(closest(t, '#rl-ai-pill')){
      refreshQuota();
      toast('已刷新 AI 额度', 'fa-coins');
      return;
    }
    if(closest(t, '#rl-webdav-btn')){
      openDavModal();
      return;
    }
    if(closest(t, '#rl-search-btn')){
      var input = $('#rl-search-input');
      state.q = input ? String(input.value || '').trim() : '';
      state.subject = 'all';
      renderBreadcrumb();
      renderSidebar();
      loadData();
      return;
    }
    if(closest(t, '#rl-search-clear')){
      state.q = '';
      syncSearchInput();
      renderBreadcrumb();
      renderSidebar();
      loadData();
      return;
    }
    if(closest(t, '#rl-brand')){
      setRoot();
      return;
    }
    var typeBtn = closest(t, '[data-type]');
    if(typeBtn){
      state.type = typeBtn.getAttribute('data-type') || 'all';
      renderTabs();
      renderGrid();
      return;
    }
    var subjBtn = closest(t, '[data-subject]');
    if(subjBtn){
      state.subject = subjBtn.getAttribute('data-subject') || 'all';
      renderTabs();
      renderSubjects();
      renderGrid();
      return;
    }
    var viewBtn = closest(t, '[data-view]');
    if(viewBtn){
      state.view = viewBtn.getAttribute('data-view') === 'list' ? 'list' : 'grid';
      renderGrid();
      return;
    }
    var crumbRoot = closest(t, '[data-crumb-root]');
    if(crumbRoot){ setRoot(); return; }
    var crumb = closest(t, '[data-crumb]');
    if(crumb){ setFolder(crumb.getAttribute('data-crumb') || null); return; }
    var folderToggle = closest(t, '[data-folder-toggle]');
    if(folderToggle){
      var fid = folderToggle.getAttribute('data-folder-toggle');
      state.expanded[fid] = !state.expanded[fid];
      renderSidebar();
      return;
    }
    var folderLink = closest(t, '[data-folder]');
    if(folderLink){
      var raw = folderLink.getAttribute('data-folder');
      if(raw){ setFolder(raw); } else { setRoot(); }
      return;
    }
    var card = closest(t, '.rl-card');
    if(card){
      var cid = card.getAttribute('data-id');
      var citem = cid && state.itemMap[cid];
      if(!citem) return;
      if(isFolder(citem)){
        setFolder(citem.id);
      } else {
        showDetail(citem);
      }
      return;
    }
  }
  function onKeydown(e){
    // 搜索框回车
    if(e.key === 'Enter' && e.target && e.target.id === 'rl-search-input'){
      e.preventDefault();
      state.q = String(e.target.value || '').trim();
      state.subject = 'all';
      renderBreadcrumb();
      renderSidebar();
      loadData();
    }
  }
  function onDocKeydown(e){
    if(e.key !== 'Escape' || !state.open) return;
    if(document.querySelector('.pf-sso-overlay')) return;
    var detail = $('.rl-detail-overlay');
    if(detail){
      closeDetail();
      e.stopPropagation();
      return;
    }
    closeLibrary();
  }
  function onSortChange(e){
    if(e.target && e.target.id === 'rl-sort'){
      state.sort = e.target.value || 'updated';
      renderGrid();
    }
  }
  function onSearchInput(e){
    if(e.target && e.target.id === 'rl-search-input'){
      var clear = $('#rl-search-clear');
      if(clear) clear.classList.toggle('on', !!String(e.target.value || '').length);
    }
  }

  function buildOverlay(){
    var el = document.createElement('div');
    el.id = 'rl-overlay';
    el.className = 'rl-overlay';
    el.innerHTML =
      '<div class="rl-shell">' +
        '<header class="rl-header">' +
          '<button class="rl-brand" id="rl-brand" title="回到全部文件">' +
            '<img src="assets/img/favicon.svg" alt="">' +
            '<div class="rl-brand-text"><b>ParkerEasiNote</b><span>资源库</span></div>' +
          '</button>' +
          '<div class="rl-search">' +
            '<i class="fas fa-magnifying-glass"></i>' +
            '<input id="rl-search-input" type="search" placeholder="搜索资源名称、学科或上传人" autocomplete="off">' +
            '<button class="rl-search-clear" id="rl-search-clear" title="清除搜索"><i class="fas fa-circle-xmark"></i></button>' +
            '<button class="rl-search-btn" id="rl-search-btn">搜索</button>' +
          '</div>' +
          '<div class="rl-head-right">' +
            '<button class="rl-webdav-pill" id="rl-webdav-btn" title="WebDAV 挂载资源库">' +
              '<i class="fas fa-hard-drive"></i><span>WebDAV</span>' +
            '</button>' +
            '<button class="rl-ai-pill" id="rl-ai-pill" title="平台 AI 额度（当前区域）">' +
              '<i class="fas fa-coins"></i><span>AI 额度</span><b id="rl-quota-value">--</b>' +
            '</button>' +
            '<button class="rl-user" id="rl-user-btn" title="AgoraIn 账号">' +
              '<span class="rl-avatar" id="rl-user-avatar">A</span>' +
              '<span class="rl-user-name" id="rl-user-name">AgoraIn 账号</span>' +
            '</button>' +
            '<button class="rl-icon-btn" id="rl-refresh" title="刷新"><i class="fas fa-rotate"></i></button>' +
            '<button class="rl-icon-btn" id="rl-close" title="关闭资源库"><i class="fas fa-xmark"></i></button>' +
          '</div>' +
        '</header>' +
        '<div class="rl-body">' +
          '<aside class="rl-side">' +
            '<div class="rl-side-head"><span>文件夹</span></div>' +
            '<div class="rl-folders" id="rl-folders"></div>' +
            '<div class="rl-side-foot"><i class="fas fa-cloud"></i><span>AgoraIn 教学资源库</span></div>' +
          '</aside>' +
          '<main class="rl-main">' +
            '<div class="rl-main-head">' +
              '<div class="rl-tabs" id="rl-tabs"></div>' +
              '<div class="rl-subjects" id="rl-subjects"></div>' +
            '</div>' +
            '<div class="rl-crumb-row">' +
              '<div class="rl-breadcrumb" id="rl-breadcrumb"></div>' +
              '<div class="rl-toolbar">' +
                '<span class="rl-total" id="rl-total">正在读取资源库…</span>' +
                '<select class="rl-sort" id="rl-sort" title="排序">' +
                  '<option value="updated">最近更新</option>' +
                  '<option value="created">最近上传</option>' +
                  '<option value="name">名称 A-Z</option>' +
                  '<option value="size">文件从大到小</option>' +
                '</select>' +
                '<div class="rl-view-switch">' +
                  '<button data-view="grid" class="on" title="卡片视图"><i class="fas fa-table-cells-large"></i></button>' +
                  '<button data-view="list" title="列表视图"><i class="fas fa-list"></i></button>' +
                '</div>' +
              '</div>' +
            '</div>' +
            '<div class="rl-content" id="rl-content"></div>' +
          '</main>' +
        '</div>' +
        '<div class="rl-busy" id="rl-busy"><div class="rl-busy-card"><i class="fas fa-circle-notch fa-spin"></i><span id="rl-busy-text">处理中…</span></div></div>' +
      '</div>';
    return el;
  }

  function doOpen(){
    if(state.open && state.overlay) return;
    state.gen++;
    state.busy = false;
    state.loading = false;
    state.items = [];
    state.folders = [];
    state.knownFolders = {};
    state.itemMap = {};
    state.folderMap = {};
    state.folderChildren = {};
    state.folderId = null;
    state.q = '';
    state.type = 'all';
    state.subject = 'all';
    state.sort = 'updated';
    state.view = 'grid';
    state.expanded = {};
    state.thumbs = {};
    state.quota = null;
    state.reqSeq = 0;
    state.overlay = buildOverlay();
    document.body.appendChild(state.overlay);
    document.documentElement.classList.add('rl-open');
    state.open = true;

    state.overlay.addEventListener('click', onShellClick);
    state.overlay.addEventListener('keydown', onKeydown);
    state.overlay.addEventListener('change', onSortChange);
    state.overlay.addEventListener('input', onSearchInput);
    state.keyHandler = onDocKeydown;
    document.addEventListener('keydown', onDocKeydown);

    if(window.EN10Platform && EN10Platform.onStateChange){
      state.unsubscribe = EN10Platform.onStateChange(function(s){
        if(!state.open) return;
        if(!s.loggedIn){
          closeLibrary();
          toast('AgoraIn 账号已退出，资源库已关闭', 'fa-right-from-bracket');
        } else {
          renderHeader();
        }
      });
    }
    renderAll();
    loadData();
  }

  function open(opts){
    opts = opts || {};
    if(state.open){ loadData(); return; }
    if(!window.EN10Platform){
      toast('平台模块未加载，无法打开资源库', 'fa-exclamation-triangle');
      return;
    }
    if(!window.EN10Platform.isLoggedIn()){
      window.EN10Platform.ensureAuth().then(function(){
        doOpen();
      }, function(err){
        if(err && err.code === 'login_cancelled') return;
        toast((err && err.message) || '登录平台失败', 'fa-exclamation-triangle');
      });
      return;
    }
    // 本地有令牌时也校验一次，过期会静默清掉并拉起登录
    window.EN10Platform.refreshMe().then(function(){
      doOpen();
    }, function(err){
      if(err && err.status === 401){
        window.EN10Platform.ensureAuth().then(function(){ doOpen(); }, function(e){
          if(e && e.code === 'login_cancelled') return;
          toast((e && e.message) || '登录平台失败', 'fa-exclamation-triangle');
        });
      } else {
        // 网络抖动时不挡着资源库：先打开，接口层会给出可重试的错误页
        doOpen();
      }
    });
  }

  window.EN10ResourceLibrary = {
    open: open,
    close: closeLibrary,
    isOpen: function(){ return state.open; }
  };
})();
