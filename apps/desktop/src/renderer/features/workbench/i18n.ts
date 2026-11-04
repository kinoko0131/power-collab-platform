/**
 * 中文文案表：视图不内联可读文案，便于统一措辞与后续抽取。
 * 键缺失时回退到键名，方便测试直接断言。
 * 作者：Sam（@sam）
 */
const MESSAGES = {
  'app.name': '电力协作平台',
  'app.tagline': '本地 Agent 工作台',
  'login.logoAlt': '电力协作平台标记',

  /* 登录流程：文案按主进程状态与错误码给出，界面不做「是否需要重扫」判断 */
  'auth.restoring.title': '正在恢复登录状态',
  // L-05：状态标题已表达含义，正文留空，由视图隐藏空段落
  'auth.restoring.body': '',
  'auth.unauth.title': '登录电力协作平台',
  // L-02：删掉取数方式的解释，只留身份归属（登录方式由按钮自身说明）
  'auth.unauth.body': '身份由企业统一管理。',
  'auth.login': '钉钉扫码登录',
  // L-03：提示不再占正文行，改为主按钮 tooltip
  'auth.login.hint': '点击后将在系统浏览器中打开钉钉授权页。',
  'auth.authorizing.title': '请在浏览器完成钉钉授权',
  'auth.authorizing.body': '授权完成后会自动返回本窗口，无需关闭页面。',
  'auth.authorizing.hint': '若浏览器未自动打开，请检查系统默认浏览器设置。',
  'auth.cancel': '取消',
  'auth.cancel.unavailable': '宿主尚未提供取消通道',
  'auth.offline.title': '当前离线',
  // L-04：标题已说明离线，正文只补出口
  'auth.offline.body': '稍后重试，无需重新扫码。',
  'auth.retry': '重试',
  'auth.relogin': '重新登录',
  'auth.degraded.hint': '登录服务尚未接通；当前仅展示界面，不会伪造登录状态。',
  'auth.error.AUTH-2003.title': '未登录',
  'auth.error.AUTH-2003.body': '当前尚未登录，请使用钉钉扫码登录。',
  'auth.error.AUTH-2004.title': '会话已过期',
  'auth.error.AUTH-2004.body': '登录状态已过期，请重新登录。',
  'auth.error.AUTH-2008.title': '凭证已被安全策略撤销',
  // L-07：原因并入标题，「如非本人操作请联系管理员」必须保留
  'auth.error.AUTH-2008.body': '如非本人操作，请联系管理员。',
  'auth.error.AUTH-2002.title': '无法连接身份服务',
  'auth.error.AUTH-2002.body': '网关暂不可达，请稍后重试；无需重新扫码。',
  'auth.error.AUTH-2005.title': '授权被拒绝',
  'auth.error.AUTH-2005.body': '本次钉钉授权未完成，可重试或重新登录。',
  'auth.error.AUTH-2013.title': '登录暂不可用',
  'auth.error.AUTH-2013.body': '登录回调配置暂不可用，请稍后重试或联系管理员。',
  'auth.error.generic.title': '登录失败',
  'auth.error.generic.body': '登录未能完成，请稍后重试。',
  'auth.preview.note': '视觉预览 · 固定夹具',

  'sidebar.brand.badge': '本地版',
  'skip.link': '跳到主内容',
  'common.loading': '正在加载',
  'common.retry': '重试',
  'common.close': '关闭',
  'common.cancel': '取消',
  'common.confirm': '确定',
  'common.more': '更多',
  'common.off': '关闭',
  'common.on': '开启',

  'status.connection.ok': '已连接',
  'status.connection.offline': '未连接',
  'status.demo': '预览数据',
  'status.demo.note': '当前为预览场景，数据来自本地演示适配器',

  'nav.aria': '主导航',
  'nav.workbench': '工作台',
  'nav.plugins': '插件市场',
  'nav.automations': '自动化',
  'nav.templates': '模板库',
  'nav.settings': '设置',
  'nav.account': '账户',
  'nav.chat': '对话',

  'sidebar.newTask': '新建任务',
  // 用户态：一个按钮收起账户、设置与命令面板，避免四行分散
  'sidebar.user.menu': '账户与设置',
  'sidebar.palette': '命令面板',
  'sidebar.projects': '项目',
  'sidebar.projects.filter': '筛选项目',
  'sidebar.projects.new': '新建项目（选择目录）',
  'sidebar.projects.refresh': '刷新项目',
  'sidebar.projects.collapse': '收起项目区',
  'sidebar.projects.expand': '展开项目区',
  'sidebar.projects.empty': '还没有项目',
  'sidebar.projects.emptyAction': '添加本地目录',
  'sidebar.projects.noMatch': '没有匹配的项目',
  'sidebar.sessions': '会话',
  'sidebar.sessions.empty': '这个项目还没有会话',
  'sidebar.filter.placeholder': '按名称筛选',

  'empty.title': '今天想推进什么？',
  'empty.quick': '快捷开始',

  'quick.structure': '梳理项目结构',
  'quick.test': '运行测试',
  'quick.patch': '生成变更补丁',
  'quick.fix': '排查构建失败',
  'quick.structure.prompt': '梳理这个项目的目录结构与关键入口，列出最值得先读的 5 个文件。',
  'quick.test.prompt': '运行现有测试并总结失败项，给出最小修复建议。',
  'quick.patch.prompt': '根据当前改动生成可审阅的补丁，并说明每个文件的变更理由。',
  'quick.fix.prompt': '排查最近的构建失败，定位根因并给出最小修复方案。',

  'composer.aria': '任务输入',
  // W-02：占位符只留任务，快捷键改由 tooltip 说明
  'composer.placeholder': '描述任务',
  'composer.placeholder.title': 'Enter 发送，Shift+Enter 换行',
  'composer.placeholder.gated': '先处理上方审批，再继续输入',
  'composer.send': '发送',
  'composer.send.blocked': '先输入任务描述才可发送',
  'composer.stop': '停止',
  'composer.mic': '语音输入（未启用）',
  'composer.mic.notice': '语音输入尚未启用，本轮请使用键盘输入。',
  'composer.model': '模型',
  'composer.model.empty': '模型列表未连接',

  'workbench.title': '工作台',
  'workbench.subtitle': '一句话描述任务，Agent 给出计划并逐步执行',
  'chat.title': '对话',
  'chat.subtitle': '计划、审批与变更加载在同一条时间线上',
  'chat.empty.title': '还没有进行中的任务',
  'chat.empty.body': '回到工作台输入一句话即可开始。',
  'chat.hint': 'Enter 发送 · Shift+Enter 换行 · ⌘K 命令面板',
  'chat.placeholder': '描述要完成的任务',
  'chat.send': '发送',
  'chat.skeleton': '正在生成计划',
  'chat.you': '你',
  'chat.assistant': 'Agent',
  'chat.streaming': '正在输入',
  // 重试期间只显示这一行，不叠加原因说明
  'chat.retrying': '正在重试（第 {attempt} 次）',
  // 半截消息只给一行事实提示，不再加二级说明
  'chat.truncated': '回复已中断',
  'chat.cancelled': '已取消',
  // 变更 / 终端不再独立成页，只在对话流里以卡片出现并可跳右侧面板
  'chat.diff.card': '已生成变更',
  'chat.diff.expand': '查看差异',
  'chat.diff.collapse': '收起差异',
  'chat.terminal.card': '命令输出',
  'chat.terminal.open': '打开终端',

  'state.W-DRAFT': '草稿',
  'state.W-PLAN': '待批准',
  'state.W-RUN': '执行中',
  'state.W-GATE': '待决策',
  'state.W-HOLD': '已暂停',
  'state.W-SETTLED': '已结束',

  'risk.R0': 'R0 · 只读',
  'risk.R1': 'R1 · 可回退写入',
  'risk.R2': 'R2 · 外部命令',
  'risk.R3': 'R3 · 不可逆',

  'session.title': '会话',
  'session.new': '新建会话',
  'session.empty': '暂无会话',
  'session.pending': '待决策',
  'session.no.project': '未归属项目',

  'task.title': '任务面板',
  'task.no.task': '还没有进行中的任务',
  'task.steps': '步骤',
  'task.timeline': '工具调用时间线',
  'task.acceptance': '验收',
  // C-03：未生成计划时只留一行等待提示
  'task.no.plan': '等待计划',
  // 对话伴随面板：任务摘要 / 待办 / 文件与视图切换
  'panel.summary': '任务摘要',
  'panel.todos': '待办',
  'panel.todos.empty': '暂无待办',
  'panel.todos.hint': '复杂任务的进展会显示在这里。',
  'panel.files': '文件',
  'panel.open': '任务面板',
  'panel.close': '关闭任务面板',
  'panel.tab.summary': '摘要',
  'panel.tab.diff': '变更',
  'panel.tab.terminal': '终端',
  'task.preauth': '本任务授权',
  'task.preauth.revoke': '撤销授权',
  'task.preauth.remaining': '剩余 {time}',
  'task.preauth.note': '30 分钟内同参数调用不再询问；跨任务不继承。',

  'plan.title': '执行计划',
  // C-04：只保留一句执行边界说明
  'plan.note': '批准后自动执行到下一处需决策的位置。',
  'plan.approve': '批准并执行',
  'plan.reject': '取消计划',
  'plan.approved': '计划已批准',
  'plan.waiting': '等待批准',

  'approval.title': '需要你的确认',
  'approval.waiting': '等待审批 · 超时按拒绝处理',
  'approval.risk': '风险等级',
  'approval.tool': '工具',
  'approval.command': '命令',
  'approval.paths': '涉及路径',
  'approval.policy': '策略来源',
  'approval.deny': '拒绝',
  'approval.once': '允许一次',
  'approval.task': '本任务允许',
  'approval.task.note': '仅 R1 应用与白名单 R2 可见；30 分钟内可随时撤销，不跨任务继承。',
  'approval.expired': '审批窗口已结束',
  'approval.soft': '剩余不足 {n} 秒，超时将按拒绝处理',
  'approval.remaining': '剩余 {time}',
  'approval.gated.input': '处理审批前不能继续输入',

  // 变更/终端只在对话伴随视图里出现，仅保留实际用到的动作文案
  'diff.apply': '应用变更',
  'diff.revert': '回退到回退点',
  'diff.applied': '已应用',
  'diff.reverted': '已回退',

  // T-03：取消语义移入按钮 tooltip
  'terminal.cancelled': '已取消',
  'terminal.cancel': '取消命令',
  'terminal.cancel.hint': '取消会请求运行时终止进程。',

  'settings.title': '设置',
  // S-01：页头不再重复分区说明；密钥存储事实移到 API Key 字段提示
  'settings.model': '模型接入',
  'settings.provider': '服务商',
  'settings.endpoint': '端点 ID',
  'settings.modelname': '模型名',
  'settings.apikey': 'API Key',
  // 受保护语义：占位符必须说清"留空则不修改"
  'settings.apikey.placeholder': '粘贴新密钥（留空则不修改）',
  'settings.apikey.hint': '仅开发构建可填写；密钥写入本机密钥存储，不回显。',
  'settings.ctx': '上下文窗口上限',
  'settings.ctx.unknown': '未探测',
  'settings.enabled': '启用该模型',
  'settings.save': '保存模型设置',
  // 地址的唯一事实：由部署下发的已授权端点决定，桌面端只读
  'settings.baseurlLocked': '地址由已授权端点下发，桌面端只读。',
  'settings.endpoints': '已授权端点',
  'settings.endpoints.empty': '当前没有已授权的模型端点，请向管理员申请接入。',
  'settings.probe': '检测连通',
  'settings.probe.idle': '连通状态：未检测',
  'settings.probe.running': '连通状态：检测中…',
  'settings.probe.ok': '连通状态：已连通',
  'settings.probe.fail': '连通状态：失败（{message}）',
  'settings.probe.noEndpoint': '没有可检测的端点',
  'settings.probe.unavailable': '宿主未提供模型通道',
  'settings.requestAccess': '申请接入',
  'settings.requestAccess.detail':
    '请联系组织管理员，在后台「许可与接入」中为当前账户授权模型端点。',
  'settings.goMarket': '去市场',
  'settings.plugins.status': '插件：已安装 {count} 个',
  'settings.skills.status': 'Skills：已安装 {count} 个',
  'settings.capabilities.unavailable': '市场通道不可用，无法确认安装状态',
  'settings.saving': '正在保存…',
  'settings.saved': '已保存',
  // 密钥引用是内部存储标识，用户面只表达是否已配置
  'settings.keyref': '密钥已配置',
  'settings.capabilities': '插件与 Skills',
  'account.title': '账户',
  'account.titleField': '职务',
  'account.org': '组织',
  'account.dept': '部门',
  'account.roles': '角色',
  'account.licenses': '许可状态',
  'account.allowed': '已授权',
  'account.denied': '被拒',
  'account.reason': '原因',
  'account.noLicenses': '当前账户没有许可记录',
  'account.emptyValue': '未提供',
  'account.loading': '正在读取账户…',
  'account.loadFailed': '账户读取失败：{message}',
  'account.logout': '退出登录',
  'account.logoutFailed': '退出失败：{message}',
  'settings.appearance': '外观与动效',
  'settings.theme': '主题',
  'settings.theme.light': '浅色',
  'settings.theme.dark': '深色',
  'settings.motion': '动效',
  'settings.motion.full': '完整',
  'settings.motion.reduced': '降级',
  'settings.pref.toast': '外观偏好已更新',

  'palette.title': '命令面板',
  'palette.placeholder': '输入以筛选动作',
  'palette.empty': '没有匹配的动作',
  'palette.newTask': '新建任务',
  'palette.settings': '打开设置',
  'palette.cancel': '中止当前回合',
  'palette.refresh': '刷新项目列表',
  'palette.hint': '↑↓ 选择 · Enter 执行 · Esc 关闭',

  'panel.plugins.title': '插件市场',
  'panel.automations.title': '自动化',
  'panel.templates.title': '模板库',
  // 受保护语义：点击只填入输入器，不直接发送
  'panel.templates.body': '选择一个模板会把提示词填入输入器，不会直接发送。',
  // P-01 / P-02：通道未接通时只留一行事实
  'panel.plugins.unavailable': '插件市场尚未接入',
  'panel.automations.unavailable': '自动化尚未接入',

  /* 插件市场：只保留字段标签与动作，说明进 title / aria-description */
  'market.title': '插件市场',
  'market.empty': '当前组织还没有可用的插件。',
  'market.loading': '正在加载插件',
  'market.refresh': '刷新插件列表',
  'market.install': '安装',
  'market.installing': '安装中…',
  'market.installed': '已安装',
  'market.version': '版本',
  'market.installedVersion': '已安装版本',
  'market.license': '许可',
  'market.command': '命令',
  'market.file': '文件',
  'market.filePlaceholder': '插件可读绝对路径',
  'market.invoke': '调用',
  'market.invoking': '调用中…',
  'market.result': '返回',
  'market.invokeId': 'invokeId',
  'market.duration': '耗时',
  'market.retry': '重试',
  'market.unavailable': '宿主未提供插件市场通道。',

  'error.title': '没有完成操作',
  'error.code': '错误码 {code}',
  'error.recover': '再试一次',
  'error.offline.title': '该功能尚未接通',
  'error.offline.body': '未连接',

  'unavailable.channel': '通道 {channel} 尚未装配',
  'unavailable.retry': '重新尝试',

  'toast.copied': '已复制',
  'toast.preview': '预览模式：数据来自本地演示适配器',

  /* 更新就绪浮层：文案只表达宿主给出的状态，不在界面内判定版本 */
  'update.region': '软件更新',
  'update.close': '关闭更新提示',
  'update.checking.title': '正在检查更新',
  'update.downloading.title': '正在下载更新',
  'update.downloading.body': '正在下载更新包',
  'update.downloading.body.progress': '{percent}% · {received} / {total}',
  'update.ready.title': '更新就绪',
  // U-01：仅保留动作语义；就绪态与发现新版本统一用「立即更新」
  'update.action.now': '立即更新',
  'update.installing.title': '正在安装更新',
  // U-03：只保留一条操作约束
  'update.installing.body': '请勿退出。',
  'update.failed.title': '更新失败',
  // U-05：强制态标题带目标版本，正文不写解释
  'update.forced.title': '需要升级才能继续',
  'update.forced.title.version': '需要升级到 {version} 才能继续',
  'update.action.upgrade': '升级',
  'update.action.retry': '重试',
  'update.action.cancel': '取消',
  'update.action.installing': '安装中',
  'update.cancel.unavailable': '宿主未提供取消通道',
  'update.marker': '有更新待处理',
  'update.brand.fallback': '电力协作平台',
  'update.settings.title': '软件更新',
  'update.settings.check': '检查更新',
  'update.settings.checking': '正在检查更新…',
  // 检查结果只映射宿主的真实状态，失败时带上宿主给出的原因
  'update.settings.up-to-date': '无需更新',
  'update.settings.failed': '检查失败：{message}',
  'update.settings.managed': '设备由企业策略管理',
  'update.settings.retry': '请稍后重试',
  'update.preview.title': '更新就绪浮层 · 六态预览',
  'update.preview.note': '仅用于视觉核对，数据为固定夹具，不代表真实更新状态',
} as const;

export type MessageKey = keyof typeof MESSAGES;

export function t(key: string, vars?: Record<string, string | number>): string {
  const template = (MESSAGES as Record<string, string>)[key] ?? key;
  if (vars === undefined) return template;
  return template.replace(/\{(\w+)\}/g, (_match, name: string) =>
    vars[name] === undefined ? `{${name}}` : String(vars[name]),
  );
}

export function messageKeys(): readonly string[] {
  return Object.keys(MESSAGES);
}

/**
 * 账户角色枚举的中文标签。主进程透传的是后台枚举值（ADM-*），
 * 用户面不展示原始枚举；未收录的值原样回落，避免出现空白或伪造标签。
 */
const ROLE_LABELS: Readonly<Record<string, string>> = {
  'ADM-SUPER': '超级管理员',
  'ADM-ORG': '组织管理员',
  'ADM-DEPT': '部门管理员',
  'ADM-TPL': '模板管理员',
  'ADM-REV': '审核员',
  'ADM-AUD': '审计只读',
  'ADM-USER': '普通用户',
};

/** 账户页与后续任何账户信息展示都必须共用这一处映射 */
export function roleLabel(role: string): string {
  return ROLE_LABELS[role] ?? role;
}
