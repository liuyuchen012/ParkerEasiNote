/* ============================================================
   ParkerEasiNote10 · 全局配置
   只改这个文件就能换品牌、换仓库、换官网、换团队名单
   ============================================================ */
window.EN10_CONFIG = {
  name: 'ParkerEasiNote10',
  shortName: 'ParkerEasiNote',
  cnName: '快捷白板',
  version: '10.4.0',
  kernel: '10.4.0',
  build: '2026.12.20',
  slogan: '让板书成为画面里唯一的主角',
  /* 关于页按钮 */
  website: 'https://parkerstudioxkissice.app.workbuddy.host/?sharecode=UZYO5WR4L6',
  github: 'https://github.com/liuyuchen012/ParkerEasiNote',
  /* 启动时静默检查更新的仓库（owner/repo）；查询失败或没有新版本都不会打扰用户 */
  repo: 'liuyuchen012/ParkerEasiNote',
  /* 更新来源：生产 AgoraIn 更新接口优先，GitHub Releases 作为备用；
     GitHub 的 API / raw / Release 页面统一走公开加速地址。 */
  update: {
    server: 'https://agorain.615mc.cn/api/v4/client-update',
    product: 'parker',
    githubProxy: 'https://gh-proxy.com/'
  },
  /* 交流群 */
  qq: '1129349388',

  /* 关于页团队：顺序即展示顺序 */
  team: [
    { name: 'ParkerStudio',          role: 'UP主', avatar: 'assets/avatars/01-parkerstudio.jpg' },
    { name: 'Chevrolet7275',         role: '设计', avatar: 'assets/avatars/02-chevrolet7275.jpg' },
    { name: '苏易云SYYUN_冲1万粉_', role: '策划', avatar: 'assets/avatars/03-suyiyun.jpg' },
    { name: '数不清的宇宙',          role: '研发', avatar: 'assets/avatars/04-yuzhou.jpg' },
    { name: '8班课代表',             role: '研发', avatar: 'assets/avatars/05-class8.jpg' },
    { name: '我是电脑糕手',          role: '研发', avatar: 'assets/avatars/06-gaoshou.jpg' },
    { name: 'PythonWsr',             role: '架构师', avatar: 'assets/avatars/07-pythonwsr.jpg' },
    { name: '波澜polan',             role: '纯血液态玻璃效果开发', avatar: 'assets/avatars/08-polan.jpg' },
    { name: '宸逸leoj',              role: '二创版本开发', avatar: 'assets/avatars/09-leoj.jpg' },
    { name: 'SYSTEM-OS-qi',          role: '友情参与', avatar: 'assets/avatars/10-systemos.jpg' }
  ],

  /* AI 默认接口（可在设置里改） */
  ai: {
    base: 'https://api.deepseek.com',
    model: 'deepseek-chat',
    balancePath: '/user/balance',
    chatPath: '/chat/completions'
  },

  /* AgoraIn 平台接入：生产主站 + 统一登录
     主站 /sso/login 背后就是 auth.615mc.cn 聚合登录服务；平台来源校验只放行主站来源，
     直连 auth.615mc.cn 登录会报「来源校验失败」，所以这里默认填主站路径。 */
  platform: {
    enabled: true,
    base: 'https://agorain.615mc.cn',
    ssoUrl: 'https://agorain.615mc.cn/sso/login?embed=1'
  }
};
