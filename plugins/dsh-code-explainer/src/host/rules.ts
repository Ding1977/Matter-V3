/**
 * Deterministic Chinese fallback copy built only from analyzer evidence.
 * Used whenever no model is reachable (or the model answer fails validation);
 * the Client shows the "未接模型" badge in that case.
 */
import type { BlockKind, FileCardSummaryDto, ModelInfoDto } from '../shared/remote-types.ts'
import type { FileAnalysis, RawBlock } from './analyzer.ts'

export const FALLBACK_MODEL: ModelInfoDto = {
  provider: 'rules',
  model: 'rule-explainer-v1',
  isModel: false,
  label: '未接模型',
}

export function modelInfoLabel(provider: string, model: string): string {
  return `已接模型 · ${provider}/${model}`
}

export function blockKindLabel(kind: BlockKind): string {
  switch (kind) {
    case 'header': return '顶部说明'
    case 'imports': return '导入依赖'
    case 'function': return '函数'
    case 'method': return '方法'
    case 'class': return '类'
    case 'type': return '类型约定'
    case 'constant': return '常量'
    case 'export': return '导出'
    case 'comment': return '说明注释'
    case 'section': return '代码段'
    case 'python-function': return '函数'
    case 'python-class': return '类'
  }
}

export function languageLabel(language: string): string {
  const labels: Record<string, string> = {
    typescript: 'TypeScript（一种 JavaScript 语言）', tsx: 'TSX（带界面的 TypeScript）',
    javascript: 'JavaScript', jsx: 'JSX（带界面的 JavaScript）', python: 'Python',
    json: 'JSON 数据', yaml: 'YAML 配置', markdown: 'Markdown 文档', text: '纯文本',
    css: 'CSS 样式', scss: 'SCSS 样式', html: 'HTML 页面', shell: 'Shell 脚本',
    rust: 'Rust', go: 'Go', java: 'Java', sql: 'SQL 数据库语句',
  }
  return labels[language] ?? language
}

function baseName(path: string): string {
  return path.replace(/\\/g, '/').split('/').pop() ?? path
}

function parentName(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  const parts = normalized.split('/').filter(part => part !== '')
  return parts.length >= 2 ? parts[parts.length - 2]! : parts[0] ?? '当前项目'
}

function shortName(block: RawBlock): string {
  return block.name.includes('.') ? block.name.split('.').pop()! : block.name
}

function exportLineOf(analysis: FileAnalysis, block: RawBlock): number | undefined {
  for (let line = block.startLine; line <= block.endLine; line += 1) {
    const text = analysis.lines[line - 1] ?? ''
    if (/^\s*export\b/.test(text)) return line
  }
  return undefined
}

function insideMethods(analysis: FileAnalysis, block: RawBlock): RawBlock[] {
  if (block.kind !== 'class' && block.kind !== 'python-class') return []
  return analysis.blocks.filter(other => other.kind === 'method' && other.startLine >= block.startLine && other.endLine <= block.endLine)
}

function usedByOf(analysis: FileAnalysis, block: RawBlock): string[] {
  const own = shortName(block)
  if (own.length < 2) return []
  const usedBy: string[] = []
  for (const other of analysis.blocks) {
    if (other.id === block.id) continue
    for (const ref of other.references) {
      if (ref.targetId === block.id) {
        usedBy.push(`${other.name}（第 ${ref.line} 行）`)
      }
    }
  }
  return [...new Set(usedBy)].slice(0, 4)
}

function excerptOf(block: RawBlock): string {
  return block.signature.length > 80 ? `${block.signature.slice(0, 77)}...` : block.signature
}

export function ruleBlockRole(analysis: FileAnalysis, block: RawBlock): string {
  const range = `第 ${block.startLine}–${block.endLine} 行`
  const exported = exportLineOf(analysis, block)
  switch (block.kind) {
    case 'header':
      return `文件最上面的说明注释，先用文字交代这个文件是做什么的；开头写着「${excerptOf(block)}」（依据：${range}）。`
    case 'imports':
      return `把别的文件或安装包里已经写好的功能拿过来用，一共引用了 ${analysis.imports.length} 项（依据：${range}）。${analysis.imports.length > 0 ? `例如：${analysis.imports.slice(0, 5).join('、')}。` : ''}`
    case 'function':
    case 'python-function': {
      const asyncText = /\basync\b/.test(block.signature) ? '这是一个异步函数，执行时不会一直卡住等结果。' : ''
      if (analysis.classification.kind === 'entry' && block.exported && ['apply', 'main', 'default', 'run', 'start'].includes(block.name)) {
        return `入口函数「${block.name}」：程序或插件从这里开始启动，负责把后面的能力接起来。${asyncText}（依据：${range}，${exported === undefined ? `声明在${range}` : `第 ${exported} 行有 export`}）`
      }
      return `函数「${block.name}」：一段可以重复使用的指令，给它输入、它会交出结果。${asyncText}（依据：${range} 的声明「${excerptOf(block)}」）`
    }
    case 'method': {
      const className = block.name.split('.')[0] ?? ''
      return `类「${className}」里的方法「${shortName(block)}」：这个类的一项具体操作步骤（依据：${range}）。`
    }
    case 'class':
    case 'python-class': {
      const methods = insideMethods(analysis, block)
      const methodText = methods.length > 0 ? `里面解析到 ${methods.length} 个方法：${methods.slice(0, 4).map(method => shortName(method)).join('、')}${methods.length > 4 ? ' 等' : ''}。` : ''
      return `类「${block.name}」：一张“图纸”，按它可以在运行时造出对象来干活。${methodText}（依据：${range}）`
    }
    case 'type':
      return `类型/接口约定「${block.name}」：规定某类数据应该长什么样、有哪些字段（依据：${range}）。`
    case 'constant': {
      const exportedText = block.exported ? `并通过 export 开放给外部使用（依据：第 ${exported ?? block.startLine} 行）` : ''
      return `常量「${block.name}」：文件里定义后供其他段落使用的固定值或配置对象${exportedText}（依据：${range}）。`
    }
    case 'export':
      return `导出入口：把本文件写好的结果开放给外部使用；${analysis.exports.length > 0 ? `导出项包括：${analysis.exports.slice(0, 6).join('、')}。` : '导出清单写在导出块里。'}（依据：${range}）`
    case 'comment':
      return `说明注释：用文字补充这段代码的意图或注意事项，开头写着「${excerptOf(block)}」（依据：${range}）。`
    case 'section':
    default:
      return `代码段：文件里第 ${block.startLine}–${block.endLine} 行的一组连续语句，首行是「${excerptOf(block)}」（依据：${range}）。`
  }
}

export function ruleBlockWhenUsed(analysis: FileAnalysis, block: RawBlock): string {
  const range = `第 ${block.startLine}–${block.endLine} 行`
  if (block.kind === 'header' || block.kind === 'comment') {
    return `人阅读或修改这个文件时先看这里，用来理解下面的代码（依据：${range}）。`
  }
  if (block.kind === 'imports') {
    return `文件运行到第 ${range} 时先把依赖取进来；这些依赖后面会在函数/类里被调用（依据：${range} 的导入语句）。`
  }
  if (block.kind === 'type') {
    return `定义数据、参数或返回值时，用这份清单核对“应该包含哪些字段”（依据：${range}）。`
  }
  const usedBy = usedByOf(analysis, block)
  const exported = exportLineOf(analysis, block)
  const entryApply = analysis.classification.kind === 'entry' && block.exported
    && ['apply', 'main', 'start', 'run'].includes(block.name)
  if (entryApply) {
    return `作为入口文件的主函数，在程序/插件启动时被调用（依据：第 ${exported ?? block.startLine} 行 export function ${block.name}）。${usedBy.length > 0 ? `同一文件里还会被：${usedBy.join('、')}。` : ''}`
  }
  if (usedBy.length > 0) {
    return `在同一文件里被 ${usedBy.join('、')} 引用（依据为括号内的行号）；${exported === undefined ? '本文件内没有发现 export 声明' : `并在第 ${exported} 行以 export 暴露给外部导入`}。`
  }
  if (exported !== undefined) {
    return `文件内部暂时没有发现其他段落直接引用它；它在第 ${exported} 行以 export 暴露，供其他文件 import 后使用（依据：全文检索「${shortName(block)}」仅命中定义处）。`
  }
  return `文件内部暂时没有发现其他段落直接引用它，也没有发现 export 声明（依据：全文检索「${shortName(block)}」）。`
}

export function ruleBlockPartners(analysis: FileAnalysis, block: RawBlock): string[] {
  if (block.kind === 'imports') {
    const names = analysis.importNames.length > 0 ? analysis.importNames : analysis.imports.map(spec => spec.split('/').pop() ?? spec)
    return names.slice(0, 6).map(name => `${name}（第 ${block.startLine} 行导入）`)
  }
  if (block.kind === 'class' || block.kind === 'python-class') {
    const methods = insideMethods(analysis, block)
    if (methods.length > 0) return methods.slice(0, 6).map(method => `${shortName(method)}（第 ${method.startLine}–${method.endLine} 行）`)
  }
  const partners = block.references.map(ref => `${ref.name}（第 ${ref.line} 行）`)
  return [...new Set(partners)].slice(0, 6)
}

export function ruleSummary(analysis: FileAnalysis): FileCardSummaryDto {
  const name = baseName(analysis.path)
  const project = parentName(analysis.path)
  const kind = analysis.classification.kind
  const codeBlocks = analysis.blocks.filter(block => ['function', 'class', 'method', 'python-function', 'python-class'].includes(block.kind))
  const firstCode = codeBlocks[0]
  const lastCode = codeBlocks[codeBlocks.length - 1]

  let oneLiner: string
  let analogy: string
  let detail: string

  if (kind === 'entry') {
    oneLiner = `这是「${project}」的入口文件（${name}）：程序启动时先进入这里，再由它把后面的各项能力接起来。`
    analogy = '可以把它想成一家店刚开门时的「总开关」：先把要用的部门叫齐（导入依赖），再把各岗位挂出来（定义并导出功能），有人来办事时按流程依次派活。'
  } else if (kind === 'code') {
    oneLiner = `这是「${project}」的一份核心代码文件（${name}）：里面写了 ${codeBlocks.length || analysis.blocks.length} 个可重复使用的函数/类，是功能实现的主体。`
    analogy = '可以把它想成一份岗位说明书：开头先把要用的工具放进工具箱（导入依赖），接着把一项项具体工作写成能反复照做的步骤（函数/类）。'
  } else if (kind === 'test') {
    oneLiner = `这是一份测试文件（${name}）：用自动检查确认其他代码有没有按预期工作。`
    analogy = '像一张检查清单：把“应该得到什么结果”写清楚，每次改动后交给机器自动核对。'
  } else if (kind === 'config') {
    oneLiner = `这是一份配置文件（${name}）：不改代码，用它来调整程序的行为。`
    analogy = '像电器的设置面板：不用拆开机器，只改旋钮就能决定机器怎么工作。'
  } else if (kind === 'style') {
    oneLiner = `这是一份样式文件（${name}）：决定界面看起来的样子（颜色、间距、排版）。`
    analogy = '像装修时的配色和尺寸表：管“看起来怎么样”，不管“功能怎么跑”。'
  } else if (kind === 'doc') {
    oneLiner = `这是一份说明文档（${name}）：用文字向人介绍这个项目或某个功能。`
    analogy = '像产品说明书：写给人看的，帮助人快速搞懂怎么用。'
  } else if (kind === 'data') {
    oneLiner = `这是一份数据文件（${name}）：按固定格式存放着供程序读取的数据。`
    analogy = '像一份整理好的档案袋：按分类装好资料，程序需要时按名字来取。'
  } else if (kind === 'asset') {
    oneLiner = `这是一份静态资源（${name}）：图片、字体或页面素材，供界面取用。`
    analogy = '像仓库里的素材箱：不负责做决定，只提供好看好用的零件。'
  } else if (kind === 'build') {
    oneLiner = `这是一份构建产物（${name}）：由工具自动生成，一般不需要手改。`
    analogy = '像工厂流水线产出的成品：改了它，下次构建又会被覆盖。'
  } else {
    oneLiner = `这是一份普通文本文件（${name}）：没有解析出代码结构，只按文件类型做了分类。`
    analogy = '像一页普通笔记：内容可以阅读，但看不出明确的“步骤”或“图纸”。'
  }

  const details: string[] = []
  details.push(`文件共 ${analysis.totalLines} 行，识别语言为 ${languageLabel(analysis.language)}。分类依据：${analysis.classification.reasons.join('；') || '按文件名与后缀判断'}。`)
  if (analysis.imports.length > 0) details.push(`第 ${analysis.blocks.find(block => block.kind === 'imports')?.startLine ?? 1} 行起导入了 ${analysis.imports.length} 项依赖：${analysis.imports.slice(0, 8).join('、')}${analysis.imports.length > 8 ? ' 等' : ''}。`)
  if (analysis.exports.length > 0) details.push(`对外导出 ${analysis.exports.length} 项：${analysis.exports.slice(0, 10).join('、')}${analysis.exports.length > 10 ? ' 等' : ''}。`)
  if (codeBlocks.length > 0) {
    const lines = codeBlocks.slice(0, 8).map(block => `${block.name}（${blockKindLabel(block.kind)}，第 ${block.startLine}–${block.endLine} 行）`)
    details.push(`主要部分：${lines.join('；')}${codeBlocks.length > 8 ? `；另有 ${codeBlocks.length - 8} 个未逐一列出` : ''}。`)
  } else if (analysis.blocks.length > 0) {
    details.push(`主要部分：${analysis.blocks.slice(0, 6).map(block => `${block.name}（${blockKindLabel(block.kind)}，第 ${block.startLine}–${block.endLine} 行）`).join('；')}。`)
  }
  if (firstCode !== undefined && lastCode !== undefined && firstCode !== lastCode) {
    details.push(`结构上，从第 ${firstCode.startLine} 行到第 ${lastCode.endLine} 行分布着函数/类定义；其余行是导入、注释或辅助语句。`)
  }
  if (analysis.classification.reasons.length > 0) {
    details.push(`为什么这样分类：${analysis.classification.reasons.join('；')}。`)
  }
  detail = details.join('\n').slice(0, 1200)
  return { oneLiner, analogy, detail }
}
