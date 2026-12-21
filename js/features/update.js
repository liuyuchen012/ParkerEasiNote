/* ============================================================
   启动静默检查更新
   优先走 AgoraIn 生产更新接口；同时用公开加速地址查询 GitHub Releases
   作为备用。任何一个源失败都不打扰用户，只有确认有新版本才弹窗。
   ============================================================ */
(function(){
  var checking = false;

  function cmp(a, b){
    var pa = String(a || '').replace(/^v/i, '').split(/[.\-+]/).map(function(x){ return parseInt(x, 10) || 0; });
    var pb = String(b || '').replace(/^v/i, '').split(/[.\-+]/).map(function(x){ return parseInt(x, 10) || 0; });
    var n = Math.max(pa.length, pb.length);
    for(var i = 0; i < n; i++){
      var x = pa[i] || 0, y = pb[i] || 0;
      if(x > y) return 1;
      if(x < y) return -1;
    }
    return 0;
  }

  function requestJSON(url, ms, options){
    var ctrl = new AbortController();
    var to = setTimeout(function(){ ctrl.abort(); }, ms || 8000);
    options = options || {};
    var headers = { 'Accept': 'application/vnd.github+json' };
    if(options.body) headers['Content-Type'] = 'application/json';
    var init = { signal: ctrl.signal, cache: 'no-store', headers: headers };
    if(options.method) init.method = options.method;
    if(options.body) init.body = options.body;
    return fetch(url, init).then(function(res){
      clearTimeout(to);
      if(!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    }).catch(function(e){ clearTimeout(to); throw e; });
  }

  function getJSON(url, ms){ return requestJSON(url, ms); }
  function postJSON(url, body, ms){
    return requestJSON(url, ms, { method: 'POST', body: JSON.stringify(body) });
  }

  function updateConfig(){
    return (window.EN10_CONFIG && window.EN10_CONFIG.update) || {};
  }
  function githubProxy(){
    var c = updateConfig();
    return c.githubProxy || 'https://gh-proxy.com/';
  }
  function accelerate(url){
    if(!url) return '';
    var p = githubProxy();
    if(url.indexOf(p) === 0) return url;
    if(/^https?:\/\/github\.com\//i.test(url)
       || /^https?:\/\/raw\.githubusercontent\.com\//i.test(url)
       || /^https?:\/\/api\.github\.com\//i.test(url)) return p + url;
    return url;
  }
  function detectPlatform(){
    var ua = navigator.userAgent || '';
    if(/Android/i.test(ua)) return 'android';
    if(/iPhone|iPad|iPod/i.test(ua)) return 'ios';
    if(/Macintosh|Mac OS X/i.test(ua)) return 'macos';
    if(/Windows/i.test(ua)) return 'windows';
    return 'web';
  }
  function normalizeRelease(data){
    if(!data) return null;
    var C = window.EN10_CONFIG || {};
    var tag = data.tag_name || data.latest_version || data.version || data.name || '';
    var version = String(tag).replace(/^v/i, '').trim();
    if(!version) return null;
    var assets = [];
    if(data.assets && data.assets.length){
      for(var i = 0; i < data.assets.length; i++){
        var a = data.assets[i] || {};
        var name = a.name || a.Name || '';
        var url = a.browser_download_url || a.downloadUrl || a.DownloadUrl || '';
        if(name) assets.push({ name: name, browser_download_url: accelerate(url), size: a.size || a.Size || 0 });
      }
    }
    var page = data.html_url || data.htmlUrl || data.releases_page || data.release_url || '';
    if(!page) page = 'https://github.com/' + (C.repo || '') + '/releases';
    return {
      tag_name: data.tag_name || ('v' + version),
      version: version,
      body: data.body || data.notes || '',
      published_at: data.published_at || data.date || '',
      html_url: accelerate(page),
      assets: assets
    };
  }
  function queryPlatform(){
    var C = window.EN10_CONFIG || {};
    var cfg = updateConfig();
    var server = cfg.server || (C.platform && C.platform.base ? C.platform.base + '/api/v4/client-update' : '');
    if(!server) return Promise.reject(new Error('未配置更新服务器'));
    return postJSON(server, {
      platform: detectPlatform(),
      currentVersion: C.version || '',
      product: cfg.product || 'parker'
    }, 9000).then(function(data){
      if(!data || data.ok === false) throw new Error((data && data.error) || '平台更新查询失败');
      return normalizeRelease(data);
    });
  }
  function queryGitHub(){
    var C = window.EN10_CONFIG || {};
    if(!C.repo) return Promise.reject(new Error('未配置仓库'));
    return getJSON(accelerate('https://api.github.com/repos/' + C.repo + '/releases/latest'), 8000)
      .then(function(data){ return normalizeRelease(data); });
  }
  function queryRaw(){
    var C = window.EN10_CONFIG || {};
    if(!C.repo) return Promise.reject(new Error('未配置仓库'));
    return getJSON(accelerate('https://raw.githubusercontent.com/' + C.repo + '/main/version.json'), 7000)
      .then(function(data){
        var version = String((data && data.version) || '').replace(/^v/i, '').trim();
        if(!version) return null;
        return normalizeRelease({
          tag_name: 'v' + version,
          body: (data && data.notes) || '',
          published_at: (data && data.date) || '',
          html_url: 'https://github.com/' + C.repo + '/releases'
        });
      });
  }
  function query(){
    var tasks = [
      queryPlatform().catch(function(){ return null; }),
      queryGitHub().catch(function(){ return null; }),
      queryRaw().catch(function(){ return null; })
    ];
    return Promise.all(tasks).then(function(list){
      var best = null;
      for(var i = 0; i < list.length; i++){
        if(list[i] && list[i].version && (!best || cmp(list[i].version, best.version) > 0)) best = list[i];
      }
      if(!best) throw new Error('没有可用的更新源');
      return best;
    });
  }

  function parseNotes(body){
    if(!body) return '';
    var lines = String(body).replace(/\r/g, '').split('\n');
    var html = '', inList = false;
    lines.forEach(function(line){
      var t = line.trim();
      if(!t) return;
      if(/^#{1,4}\s+/.test(t)){
        if(inList){ html += '</ul>'; inList = false; }
        html += '<h4>' + esc(t.replace(/^#{1,4}\s+/, '')) + '</h4>';
      } else if(/^[-*+]\s+/.test(t)){
        if(!inList){ html += '<ul>'; inList = true; }
        html += '<li>' + esc(t.replace(/^[-*+]\s+/, '')) + '</li>';
      } else {
        if(inList){ html += '</ul>'; inList = false; }
        html += '<p style="margin:0 0 6px">' + esc(t) + '</p>';
      }
    });
    if(inList) html += '</ul>';
    return html;
  }
  function esc(s){
    return String(s == null ? '' : s).replace(/[&<>"']/g, function(ch){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]; });
  }

  function show(info){
    var C = window.EN10_CONFIG || {};
    var notes = parseNotes(info.body);
    EN10.openModal({
      title:'',
      cls:'update-modal',
      content:
        '<div class="update-head">' +
          '<img src="assets/img/logo.png" alt="">' +
          '<div><h4>发现新版本 ' + esc(info.version) + '</h4>' +
            '<p>当前 ' + esc(C.version) + ' · 更新于 ' + esc(info.date || '') + '</p></div>' +
          '<span class="ver-badge" style="margin-left:auto"><i class="fas fa-arrow-up"></i>NEW</span>' +
        '</div>' +
        '<div class="update-log">' + (notes || '<p>本次更新包含体验与稳定性改进。</p>') + '</div>',
      actions:[
        { id:'later', label:'稍后', type:'cancel' },
        { id:'go', label:'前往下载', type:'confirm', callback:function(o){
            EN10.closeModal(o);
            var url = info.url || C.github;
            try{ window.open(url, '_blank', 'noopener'); }catch(e){}
        }}
      ]
    });
    if(window.EN10Update) window.EN10Update._last = info;
  }

  function check(opts){
    opts = opts || {};
    var C = window.EN10_CONFIG || {};
    if(checking) return Promise.resolve(false);
    checking = true;
    return query().then(function(data){
      checking = false;
      var latest = data.tag_name || data.version || data.name || '';
      latest = String(latest).replace(/^v/i, '').trim();
      if(!latest) return false;
      if(cmp(latest, C.version) > 0){
        show({
          version: latest,
          body: data.body || data.notes || '',
          date: (data.published_at || data.date || '').slice(0, 10),
          url: data.html_url || C.github
        });
        return true;
      }
      return false;
    }).catch(function(){
      checking = false;
      /* 静默：网络失败、仓库不存在、限流，一律不提示 */
      return false;
    });
  }

  window.EN10Update = {
    checkSilently: function(){
      /* 离线优先：file:// 打开、断网、或 24 小时内查过，都不发请求，
         避免教室断网时控制台满屏红字，也不影响启动速度 */
      try{
        if(location.protocol === 'file:') return;
        if(navigator.onLine === false) return;
        var last = +(localStorage.getItem('easi_update_checked') || 0);
        if(last && Date.now() - last < 86400000) return;
        localStorage.setItem('easi_update_checked', String(Date.now()));
      }catch(e){ return; }
      setTimeout(function(){ check({ silent:true }); }, 1200);
    },
    checkManually: function(){
      return check({ manual:true });
    },
    _last: null,
    compare: cmp
  };
})();
