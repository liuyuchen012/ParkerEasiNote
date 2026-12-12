/* ============================================================
   气泡小键盘
   · 数学：数字 / 运算符 / 函数 / 括号 / 次方 / 分数
   · 化学：元素（按周期表排）/ 符号 / 数字（含上下标）
   · 不唤起系统键盘：输入框统一 inputmode=none，需要时点“系统键盘”
   ============================================================ */
(function(){
  var box = null, cur = null, mode = 'math', chemTab = 'el', supMode = 'sub';

  var ELEMENTS = ('H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn ' +
    'Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu ' +
    'Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr ' +
    'Rf Db Sg Bh Hs Mt Ds Rg Cn Nh Fl Mc Lv Ts Og').split(' ');

  function elPos(z){
    if(z <= 2) return [1, z === 1 ? 1 : 18];
    if(z <= 10) return [2, z <= 4 ? z - 2 : z + 8];
    if(z <= 18) return [3, z <= 12 ? z - 10 : z];
    if(z <= 36) return [4, z - 18];
    if(z <= 54) return [5, z - 36];
    if(z <= 56) return [6, z - 54];
    if(z <= 71) return [8, z - 54];
    if(z <= 86) return [6, z - 68];
    if(z <= 88) return [7, z - 86];
    if(z <= 103) return [9, z - 86];
    return [7, z - 100];
  }

  function esc(s){
    return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){
      return { '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c];
    });
  }

  /* ---------------- 插入 ---------------- */
  function insert(txt){
    if(!cur) return;
    var s = cur.selectionStart, e = cur.selectionEnd, v = cur.value || '';
    if(s == null){ s = e = v.length; }
    cur.value = v.slice(0, s) + txt + v.slice(e);
    var p = s + txt.length;
    try{ cur.selectionStart = cur.selectionEnd = p; }catch(err){}
    cur.dispatchEvent(new Event('input', { bubbles:true }));
  }
  function backspace(){
    if(!cur) return;
    var s = cur.selectionStart, e = cur.selectionEnd, v = cur.value || '';
    if(s !== e){
      cur.value = v.slice(0, s) + v.slice(e);
      try{ cur.selectionStart = cur.selectionEnd = s; }catch(err){}
    } else if(s > 0){
      cur.value = v.slice(0, s - 1) + v.slice(s);
      try{ cur.selectionStart = cur.selectionEnd = s - 1; }catch(err){}
    }
    cur.dispatchEvent(new Event('input', { bubbles:true }));
  }

  /* ---------------- 键盘内容 ---------------- */
  var SUP = { '0':'⁰','1':'¹','2':'²','3':'³','4':'⁴','5':'⁵','6':'⁶','7':'⁷','8':'⁸','9':'⁹','+':'⁺','-':'⁻' };
  var SUB = { '0':'₀','1':'₁','2':'₂','3':'₃','4':'₄','5':'₅','6':'₆','7':'₇','8':'₈','9':'₉','+':'₊','-':'₋' };

  function mathPad(){
    var rows = [
      ['7','8','9','÷','(',')'],
      ['4','5','6','×','^','√'],
      ['1','2','3','-','log','ln'],
      ['0','.','x','+','lg','π'],
      ['=','<','>','≤','≥','→'],
      ['frac','abs','sin','cos','tan','e']
    ];
    return rows.map(function(row){
      return '<div class="kpd-row">' + row.map(function(k){
        var label = k, val = k, cls = '';
        if(k === '÷'){ val = '/'; }
        else if(k === '×'){ val = '*'; }
        else if(k === 'frac'){ label = 'a⁄b'; val = '/'; cls = 'kpd-fn'; }
        else if(k === 'abs'){ label = '|x|'; val = 'abs('; cls = 'kpd-fn'; }
        else if(k === 'sin' || k === 'cos' || k === 'tan'){ val = k + '('; cls = 'kpd-fn'; }
        else if(k === 'log' || k === 'ln' || k === 'lg'){ val = k + '('; cls = 'kpd-fn'; }
        else if(k === 'π'){ val = 'pi'; }
        else if(k === '√'){ val = 'sqrt('; }
        return '<button class="kpd-key ' + cls + '" data-k="' + esc(val) + '">' + esc(label) + '</button>';
      }).join('') + '</div>';
    }).join('');
  }

  function chemPad(){
    var tabs = '<div class="kpd-tabs">' +
      '<button data-tab="el" class="' + (chemTab === 'el' ? 'on' : '') + '">元素</button>' +
      '<button data-tab="sym" class="' + (chemTab === 'sym' ? 'on' : '') + '">符号</button>' +
      '<button data-tab="num" class="' + (chemTab === 'num' ? 'on' : '') + '">数字</button>' +
      '</div>';

    var body = '';
    if(chemTab === 'el'){
      var cells = [];
      ELEMENTS.forEach(function(sym, i){
        var p = elPos(i + 1);
        var lan = (i + 1 >= 57 && i + 1 <= 71) || (i + 1 >= 89 && i + 1 <= 103);
        cells.push('<button class="kpd-el' + (lan ? ' kpd-lan' : '') + '" data-k="' + sym +
          '" style="grid-row:' + p[0] + ';grid-column:' + p[1] + '">' + sym + '</button>');
      });
      body = '<div class="kpd-table">' + cells.join('') + '</div>';
    } else if(chemTab === 'sym'){
      var syms = ['+','→','⇌','↑','↓','(',')','=','·','%','Δ','⟶'];
      body = '<div class="kpd-grid">' + syms.map(function(s){
        return '<button class="kpd-key" data-k="' + esc(s) + '">' + esc(s) + '</button>';
      }).join('') + '</div>';
    } else {
      var digits = ['0','1','2','3','4','5','6','7','8','9'];
      body = '<div class="kpd-suprow">' +
        '<button class="kpd-tag ' + (supMode === 'sub' ? 'on' : '') + '" data-sup="sub">下标</button>' +
        '<button class="kpd-tag ' + (supMode === 'sup' ? 'on' : '') + '" data-sup="sup">上标</button>' +
        '<span class="kpd-sup-tip">点击数字按当前状态插入</span></div>' +
        '<div class="kpd-grid">' + digits.map(function(d){
          return '<button class="kpd-key" data-d="' + d + '">' +
            (supMode === 'sup' ? SUP[d] : SUB[d]) + '</button>';
        }).join('') + '</div>';
    }
    return tabs + '<div class="kpd-body">' + body + '</div>';
  }

  function render(){
    if(!box) return;
    box.innerHTML =
      '<div class="kpd-head"><span>' + (mode === 'chem' ? '化学小键盘' : '数学小键盘') + '</span>' +
        '<button class="kpd-x" title="收起"><i class="fas fa-times"></i></button></div>' +
      '<div class="kpd-main">' + (mode === 'chem' ? chemPad() : mathPad()) + '</div>' +
      '<div class="kpd-foot">' +
        '<button class="kpd-act" data-a="bs"><i class="fas fa-delete-left"></i>退格</button>' +
        '<button class="kpd-act" data-a="clear"><i class="fas fa-eraser"></i>清空</button>' +
        '<button class="kpd-act sys" data-a="sys"><i class="fas fa-keyboard"></i>系统键盘</button>' +
      '</div>';

    box.querySelector('.kpd-x').onclick = close;

    box.querySelectorAll('[data-k]').forEach(function(b){
      b.onclick = function(e){ e.preventDefault(); insert(b.getAttribute('data-k')); };
    });
    box.querySelectorAll('[data-d]').forEach(function(b){
      b.onclick = function(e){
        e.preventDefault();
        var d = b.getAttribute('data-d');
        insert(supMode === 'sup' ? SUP[d] : SUB[d]);
      };
    });
    box.querySelectorAll('[data-tab]').forEach(function(b){
      b.onclick = function(e){
        e.preventDefault();
        chemTab = b.getAttribute('data-tab');
        render();
        place();
      };
    });
    box.querySelectorAll('[data-sup]').forEach(function(b){
      b.onclick = function(e){
        e.preventDefault();
        supMode = b.getAttribute('data-sup');
        render();
        place();
      };
    });
    box.querySelectorAll('[data-a]').forEach(function(b){
      b.onclick = function(e){
        e.preventDefault();
        var a = b.getAttribute('data-a');
        if(a === 'bs') backspace();
        else if(a === 'clear'){ if(cur){ cur.value = ''; cur.dispatchEvent(new Event('input', { bubbles:true })); } }
        else if(a === 'sys'){
          /* 交给系统键盘：临时允许输入，聚焦一次 */
          if(!cur) return;
          cur.removeAttribute('inputmode');
          cur.blur();
          setTimeout(function(){ cur.focus(); }, 30);
          close();
        }
      };
    });
  }

  /* ---------------- 定位 ---------------- */
  function place(){
    if(!box || !cur) return;
    var r = cur.getBoundingClientRect();
    var bw = box.offsetWidth || 360, bh = box.offsetHeight || 300;
    var vw = window.innerWidth, vh = window.innerHeight;
    var left = Math.max(8, Math.min(vw - bw - 8, r.left));
    var top = r.bottom + 8;
    if(top + bh > vh - 8) top = Math.max(8, r.top - bh - 8);
    box.style.left = Math.round(left) + 'px';
    box.style.top = Math.round(top) + 'px';
  }

  function openFor(el){
    if(!el) return;
    cur = el;
    mode = el.getAttribute('data-kp') || (el.id === 'ch-input' ? 'chem' : 'math');
    chemTab = 'el';
    supMode = 'sub';
    try{ el.setAttribute('inputmode', 'none'); }catch(e){}

    if(!box){
      box = document.createElement('div');
      box.id = 'kpd';
      box.className = 'kpd';
      document.body.appendChild(box);
      /* 点键盘不能让输入框失焦：失焦会丢光标位置，也会在移动端弹出系统键盘 */
      box.addEventListener('pointerdown', function(e){ e.preventDefault(); });
    }
    render();
    box.classList.add('on');
    place();
  }

  function close(){
    if(!box) return;
    box.classList.remove('on');
    cur = null;
  }

  /* ---------------- 挂载 ---------------- */
  function want(el){
    if(!el || !el.tagName) return false;
    var tag = el.tagName.toLowerCase();
    if(tag !== 'input' && tag !== 'textarea') return false;
    if(el.type === 'checkbox' || el.type === 'range' || el.type === 'file') return false;
    if(el.getAttribute('data-kp')) return true;
    if(el.id === 'ch-input') return true;
    if(el.id === 'fx-tex') return true;
    /* 只认显式标记：语文/英语/听写这些文科输入框一律走系统键盘。
       以前这里放行了所有 .field.sm，结果诗词搜索也弹数学键盘。 */
    return false;
  }

  document.addEventListener('focusin', function(e){
    var el = e.target;
    if(!want(el)){ if(box && box.classList.contains('on')) close(); return; }
    openFor(el);
  }, true);

  document.addEventListener('pointerdown', function(e){
    if(!box || !box.classList.contains('on')) return;
    if(box.contains(e.target)) return;
    if(cur && cur.contains(e.target)) return;
    close();
  }, true);

  window.addEventListener('resize', function(){ if(box && box.classList.contains('on')) place(); });
  window.addEventListener('scroll', function(){ if(box && box.classList.contains('on')) place(); }, true);

  window.EN10Keypad = {
    open: openFor,
    close: close,
    isOpen: function(){ return !!(box && box.classList.contains('on')); }
  };
})();
