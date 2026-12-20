/* ============================================================
   底栏快捷位
   「更多」里的工具可以挑最多 5 个摆到底栏，形状也在这里面。
   选择结果存在 localStorage，换设备/清缓存才丢。
   ============================================================ */
(function(){
  var LS = 'easinote_slots';
  var MAX = 5;

  function read(){
    try{
      var a = JSON.parse(localStorage.getItem(LS) || '[]');
      if(!Array.isArray(a)) return [];
      return a.filter(function(x){ return typeof x === 'string'; }).slice(0, MAX);
    }catch(e){ return []; }
  }
  function write(a){
    var clean = (a || []).filter(function(x, i){ return typeof x === 'string' && a.indexOf(x) === i; }).slice(0, MAX);
    try{ localStorage.setItem(LS, JSON.stringify(clean)); }catch(e){}
    render();
    return clean;
  }

  function render(){
    var box = document.getElementById('tool-slots');
    if(!box) return;
    var ids = read();
    box.innerHTML = '';
    ids.forEach(function(id){
      var it = window.EN10Tiles && EN10Tiles.find ? EN10Tiles.find(id) : null;
      if(!it) return;
      var b = document.createElement('button');
      b.className = 'tool-btn slot-btn';
      b.title = it.name;
      b.setAttribute('data-slot', id);
      b.innerHTML = '<i>' + (window.enIcon ? enIcon(it.icon, 18) : '') + '</i><span>' + it.name + '</span>';
      b.onclick = function(e){
        e.stopPropagation();
        if(window.EN10Tiles) EN10Tiles.close(true);
        try{ it.run(); }
        catch(err){ console.error(err); EN10.toast('打开失败：' + err.message, 'fa-exclamation-triangle'); }
      };
      box.appendChild(b);
    });
    box.style.display = ids.length ? 'flex' : 'none';
    document.body.classList.toggle('has-slots', ids.length > 0);
    document.dispatchEvent(new CustomEvent('slots-changed'));
  }

  function toggle(id){
    var a = read();
    var i = a.indexOf(id);
    if(i > -1) a.splice(i, 1);
    else{
      if(a.length >= MAX){ EN10.toast('底栏最多放 ' + MAX + ' 个，先取消一个', 'fa-circle-info'); return false; }
      a.push(id);
    }
    write(a);
    return true;
  }

  window.EN10Toolbar = {
    render: render,
    read: read,
    write: write,
    toggle: toggle,
    max: MAX
  };

  /* 脚本在 body 末尾，DOM 已就绪；tiles 还没 build 也能通过 find 拿到定义 */
  if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', render);
  else render();
})();
