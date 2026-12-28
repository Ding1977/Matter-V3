/**
 * Small maintained Chinese glossary for English programming terms.
 * Shared by the Host analyzer (first-occurrence line lookup) and the Client
 * (the full glossary view). Each entry is intentionally plain-language.
 */
import type { GlossaryTermDto } from './remote-types.ts'

export interface GlossaryTerm extends GlossaryTermDto {
  /** Lowercase ASCII keywords may be matched case-sensitively; this flag is never serialized. */
  readonly flags?: string
}

export const GLOSSARY_TERMS: readonly GlossaryTerm[] = [
  { term: 'function', zh: '函数', explanation: '一段能重复使用的指令：给它输入，它会给出结果。' },
  { term: 'variable', zh: '变量', explanation: '一个放数据的盒子，盒子有名字，里面的东西可以换。' },
  { term: 'const', zh: '常量', explanation: '一个放进去后就不打算再改的盒子。' },
  { term: 'let', zh: '局部变量', explanation: '在当前这段范围内有效、之后可以修改的变量。' },
  { term: 'class', zh: '类', explanation: '一张制作某类东西的图纸，可以照着造出很多个对象。' },
  { term: 'object', zh: '对象', explanation: '按图纸造出来、真正装着数据的一个东西。' },
  { term: 'array', zh: '数组', explanation: '一排按顺序摆放的格子，用编号找到里面的每一项。' },
  { term: 'string', zh: '字符串', explanation: '一段文字（文字、句子或符号）。' },
  { term: 'number', zh: '数字', explanation: '一个数值。' },
  { term: 'boolean', zh: '布尔值', explanation: '只有“是”和“否”（true/false）两种结果的值。' },
  { term: 'import', zh: '导入', explanation: '把别的文件写好的功能拿过来用。' },
  { term: 'export', zh: '导出', explanation: '把本文件写好的功能开放给别人用。' },
  { term: 'return', zh: '返回', explanation: '把计算结果交回给调用它的地方。' },
  { term: 'async', zh: '异步', explanation: '先去做别的事、稍后再拿结果；不会一直卡住等。' },
  { term: 'await', zh: '等待', explanation: '在异步操作前停一下，等结果回来再继续。' },
  { term: 'Promise', zh: '承诺对象', explanation: '代表“一个以后才会有的结果”的凭证。' },
  { term: 'callback', zh: '回调', explanation: '先交给别人、等事情发生时再被叫回来执行的指令。' },
  { term: 'interface', zh: '接口', explanation: '规定“应该长什么样”的约定清单。' },
  { term: 'type', zh: '类型', explanation: '给某种数据形状起名字，或用它来约束数据的形状。' },
  { term: 'module', zh: '模块', explanation: '一个独立打包的功能单元，通常就是一个文件。' },
  { term: 'package', zh: '包', explanation: '一堆模块打包成的可安装、可复用的整体。' },
  { term: 'component', zh: '组件', explanation: '界面上一块可重复使用的小积木。' },
  { term: 'props', zh: '属性', explanation: '从外面传给组件的数据。' },
  { term: 'state', zh: '状态', explanation: '程序或组件当前记住的数据。' },
  { term: 'hook', zh: '钩子', explanation: '插到某个流程节点上、在那里自动执行的一段代码。' },
  { term: 'route', zh: '路由', explanation: '把不同网址或请求分给不同处理函数的规则。' },
  { term: 'request', zh: '请求', explanation: '一方发给另一方、要求它做事的消息。' },
  { term: 'response', zh: '响应', explanation: '对方处理完后回传的结果。' },
  { term: 'server', zh: '服务器', explanation: '在后台一直运行、随时响应请求的程序。' },
  { term: 'client', zh: '客户端', explanation: '用户直接使用的这一端程序（浏览器、桌面应用或手机应用）。' },
  { term: 'database', zh: '数据库', explanation: '有组织地长期存放数据的地方。' },
  { term: 'cache', zh: '缓存', explanation: '把算过或取过的结果先存起来，下次直接用，省时间。' },
  { term: 'API', zh: '接口（通信约定）', explanation: '程序之间约定好的调用方式。' },
  { term: 'JSON', zh: '一种数据文本格式', explanation: '用大括号装“名称: 值”的数据文本格式，人和程序都比较好读。' },
  { term: 'error', zh: '错误', explanation: '程序出错时抛出的异常信息。' },
  { term: 'token', zh: '令牌', explanation: '代表身份或权限的一小段凭证。' },
  { term: 'test', zh: '测试', explanation: '自动检查代码是否按预期工作的代码。' },
  { term: 'dependency', zh: '依赖', explanation: '本项目需要用到、但并不由本项目自己写的包或库。' },
  { term: 'config', zh: '配置', explanation: '不改代码、用来调整程序行为的设置。' },
  { term: 'build', zh: '构建', explanation: '把源代码加工成可直接运行产物的过程。' },
  { term: 'debug', zh: '调试', explanation: '查找并修复程序问题的过程。' },
  { term: 'repository', zh: '仓库', explanation: '保存项目历史和文件的版本管理目录。' },
  { term: 'commit', zh: '提交', explanation: '把一组修改正式记入版本历史的一份记录。' },
  { term: 'branch', zh: '分支', explanation: '从主线分出来、可并行开发的一条线。' },
  { term: 'event', zh: '事件', explanation: '程序里“发生了某件事”的通知。' },
  { term: 'listener', zh: '监听器', explanation: '专门等待某个事件、事件发生后执行动作的代码。' },
  { term: 'parameter', zh: '参数', explanation: '交给函数的一次具体输入。' },
  { term: 'argument', zh: '实参', explanation: '调用函数时实际传进去的值。' },
  { term: 'null', zh: '空值', explanation: '明确表示“这里没有值”。' },
  { term: 'undefined', zh: '未定义', explanation: '还从来没有被赋值、或值不存在的状态。' },
  { term: 'default', zh: '默认', explanation: '没有特别指定时采用的预设值。' },
  { term: 'runtime', zh: '运行时', explanation: '程序真正跑起来时所在的环境。' },
  { term: 'compiler', zh: '编译器', explanation: '把一种语言翻译成另一种语言（常是可执行代码）的工具。' },
  { term: 'typecheck', zh: '类型检查', explanation: '按类型约定自动检查代码有没有矛盾。' },
  { term: 'lint', zh: '代码规范检查', explanation: '自动挑出风格问题或潜在问题的工具。' },
  { term: 'schema', zh: '结构约束', explanation: '规定数据应该有哪些字段、分别是什么类型。' },
  { term: 'index', zh: '索引 / 目录入口', explanation: '用来快速定位的编号；文件名 index 常表示这个目录的入口。' },
  { term: 'entry', zh: '入口', explanation: '程序开始执行的地方，常见文件名是 index、main、app。' },
  { term: 'plugin', zh: '插件', explanation: '挂到宿主程序上、额外增加功能的模块。' },
  { term: 'host', zh: '宿主', explanation: '负责加载和托管插件的那个主程序。' },
  { term: 'service', zh: '服务', explanation: '对外提供某项能力的对象。' },
  { term: 'store', zh: '存储 / 状态仓库', explanation: '集中保存状态数据的地方。' },
  { term: 'format', zh: '格式化', explanation: '把数据整理成某种规定的样子。' },
  { term: 'parse', zh: '解析', explanation: '把一段文字或字节拆解成程序能理解的结构。' },
  { term: 'instance', zh: '实例', explanation: '按图纸或类实际造出来的一个对象。' },
  { term: 'override', zh: '覆盖', explanation: '用自己的版本替换掉原本的实现。' },
  { term: 'map', zh: '映射表 / 字典', explanation: '把“键”对应到“值”的集合。' },
  { term: 'set', zh: '集合', explanation: '不重复元素组成的集合。' },
  { term: 'stream', zh: '流', explanation: '数据像水流一样分块、陆续送来。' },
  { term: 'nullish', zh: '空值类', explanation: '指 null 或 undefined 这类“没有值”的情况。' },
]

/** JSON-safe list for the public glossary endpoint. */
export function glossaryList(): readonly GlossaryTermDto[] {
  return GLOSSARY_TERMS.map(({ term, zh, explanation }) => ({ term, zh, explanation }))
}
