/**
 * Property icon renderer and catalog. Icons come from two sources only: the
 * DSH system icon sprite (`dsh:<name>`) and the bundled Lucide icon set
 * (`lucide:<Name>`). Property rows read the persisted override for their key
 * and fall back to the semantic type glyph.
 *
 * @module @matter/ui-matter/client/components/PropertyIcon
 */

import { useSyncExternalStore, type ComponentType, type ReactNode } from "react"
import {
  Activity, Award, Bell, Blocks, Bookmark, Bot, Box, Briefcase, Bug, Calendar, CalendarDays,
  Camera, ChartColumn, ChartLine, Circle, CircleCheck, CircleCheckBig, CircleDot, CircleQuestionMark,
  CircleX, ClipboardCheck, ClipboardList, Clock, Code, CodeXml, Coffee, Compass, Component, Cpu,
  Crown, Database, Eye, EyeOff, FileCode, FilePlus, FileText, Flag, Flame, FlaskConical, Folder,
  FolderClosed, FolderCode, Funnel, Gift, GitBranch, GitPullRequest, Globe, Hammer, Hash, Heart,
  Image, Info, Kanban, KeyRound, Laptop, Layers, LayoutGrid, Leaf, Lightbulb, Link, ListChecks,
  ListFilter, ListTodo, Lock, LockOpen, Mail, MapPin, MessageCircle, MessageSquare, Monitor, Moon,
  Network, Package, Palette, Paperclip, Pencil, Plane, Puzzle, Radio, Rocket, Ruler, Scissors,
  Search, Send, Settings, Shield, ShieldCheck, Shuffle, Smartphone, Sparkles, SquareCheck,
  SquareCheckBig, Star, Sun, Table, Tag, Tags, Target, Terminal, TrendingUp, Trophy, Type, User,
  UserCheck, UserCog, UserPlus, Users, Wrench, Zap,
} from "lucide-react"
import { DswIcon } from "../views/icons.tsx"
import { getPropertyIcon, subscribePropertyIcons } from "../property-icon-store.ts"
import { PropertyTypeIcon, type PropertyFieldKind } from "../detail/property-info.tsx"

/** One Lucide icon component shape used by the catalog. */
type LucideGlyph = ComponentType<{ size?: number; strokeWidth?: number; "aria-hidden"?: boolean }>

const LUCIDE_ICONS: Readonly<Record<string, LucideGlyph>> = {
  Activity, Award, Bell, Blocks, Bookmark, Bot, Box, Briefcase, Bug, Calendar, CalendarDays,
  Camera, ChartColumn, ChartLine, Circle, CircleCheck, CircleCheckBig, CircleDot, CircleQuestionMark,
  CircleX, ClipboardCheck, ClipboardList, Clock, Code, CodeXml, Coffee, Compass, Component, Cpu,
  Crown, Database, Eye, EyeOff, FileCode, FilePlus, FileText, Flag, Flame, FlaskConical, Folder,
  FolderClosed, FolderCode, Funnel, Gift, GitBranch, GitPullRequest, Globe, Hammer, Hash, Heart,
  Image, Info, Kanban, KeyRound, Laptop, Layers, LayoutGrid, Leaf, Lightbulb, Link, ListChecks,
  ListFilter, ListTodo, Lock, LockOpen, Mail, MapPin, MessageCircle, MessageSquare, Monitor, Moon,
  Network, Package, Palette, Paperclip, Pencil, Plane, Puzzle, Radio, Rocket, Ruler, Scissors,
  Search, Send, Settings, Shield, ShieldCheck, Shuffle, Smartphone, Sparkles, SquareCheck,
  SquareCheckBig, Star, Sun, Table, Tag, Tags, Target, Terminal, TrendingUp, Trophy, Type, User,
  UserCheck, UserCog, UserPlus, Users, Wrench, Zap,
}

/** Icon picker group keys. */
export type PropertyIconGroup = "system" | "objects" | "people" | "symbols"

/** One selectable icon row in the picker. */
export interface PropertyIconOption {
  /** Stored icon id: `dsh:<name>` or `lucide:<Name>`. */
  readonly id: string
  /** Human-readable name (also searchable). */
  readonly label: string
  /** Extra search keywords, including Chinese terms. */
  readonly keywords: string
  /** Picker group. */
  readonly group: PropertyIconGroup
}

/** DSH sprite icon names (must exist in the official icon sprite). */
const SYSTEM_ICONS: readonly { readonly name: string; readonly keywords: string }[] = [
  { name: "folder-open-outline", keywords: "folder 文件夹 目录" },
  { name: "workspace-tree-outline", keywords: "tree 结构 树" },
  { name: "layers-outline", keywords: "layers 层 领域" },
  { name: "archive-outline", keywords: "archive 归档 归档盒" },
  { name: "plan-outline", keywords: "plan 计划 规划" },
  { name: "checklist-outline", keywords: "checklist 清单 列表" },
  { name: "goal-outline", keywords: "goal 目标" },
  { name: "pin-outline", keywords: "pin 图钉 固定" },
  { name: "link-outline", keywords: "link 链接" },
  { name: "branch-outline", keywords: "branch 分支" },
  { name: "files-diff-outline", keywords: "diff 差异 评审" },
  { name: "code-outline", keywords: "code 代码" },
  { name: "data-outline", keywords: "data 数据" },
  { name: "database-outline", keywords: "database 数据库" },
  { name: "clock-outline", keywords: "clock 时钟 时间" },
  { name: "alarm-clock-outline", keywords: "alarm 提醒 闹钟" },
  { name: "user-outline", keywords: "user 用户 成员" },
  { name: "users-outline", keywords: "users 成员 团队" },
  { name: "agents-outline", keywords: "agent 智能体" },
  { name: "browse-outline", keywords: "browse 浏览" },
  { name: "send-outline", keywords: "send 发送" },
  { name: "paperclip-outline", keywords: "attachment 附件" },
  { name: "globe-outline", keywords: "globe 全球 语言" },
  { name: "shield-outline", keywords: "shield 安全 防护" },
  { name: "plugin-pinwheel-outline", keywords: "plugin 插件" },
  { name: "apps-add-outline", keywords: "app 应用" },
  { name: "quote-outline", keywords: "quote 引用" },
  { name: "mail-read-outline", keywords: "mail 邮件 消息" },
]

const OBJECT_ICONS: readonly string[] = [
  "Briefcase", "Folder", "FolderClosed", "FolderCode", "Tags", "Tag", "Layers", "Calendar",
  "CalendarDays", "Clock", "Flag", "Star", "Bookmark", "Target", "Package", "Box", "FileText",
  "FileCode", "FilePlus", "Link", "Globe", "GitBranch", "GitPullRequest", "Code", "CodeXml",
  "Database", "Table", "LayoutGrid", "ListChecks", "ListTodo", "ClipboardList", "ClipboardCheck",
  "SquareCheck", "SquareCheckBig", "Kanban", "Component", "Blocks", "Palette", "Pencil", "Ruler",
  "Scissors", "Gift", "Trophy", "Award", "Crown", "Camera", "Image", "MapPin", "Compass", "Plane",
  "Coffee", "Flame", "Leaf", "Puzzle", "Cpu", "Smartphone", "Monitor", "Laptop", "Terminal",
  "FlaskConical",
]

const PEOPLE_ICONS: readonly string[] = [
  "User", "Users", "UserPlus", "UserCheck", "UserCog", "Bot", "Heart", "Sparkles", "Rocket",
]

const SYMBOL_ICONS: readonly string[] = [
  "Hash", "Type", "Circle", "CircleDot", "CircleCheck", "CircleCheckBig", "CircleX",
  "CircleQuestionMark", "Info", "Lightbulb", "Zap", "Bell", "Mail", "MessageSquare", "MessageCircle",
  "Send", "Paperclip", "Search", "Funnel", "Shuffle", "Settings", "Wrench", "Hammer", "Shield",
  "ShieldCheck", "Lock", "LockOpen", "KeyRound", "Eye", "EyeOff", "TrendingUp", "Activity",
  "ChartColumn", "ChartLine", "Workflow", "Network", "Radio", "Sun", "Moon", "Bug",
]

const OBJECT_KEYWORDS: Readonly<Record<string, string>> = {
  Briefcase: "公文包 项目 工作", Folder: "文件夹 目录", FolderClosed: "文件夹", FolderCode: "代码目录",
  Tags: "标签", Tag: "标签", Layers: "层 领域", Calendar: "日历 日期", CalendarDays: "日历 日期",
  Clock: "时钟 时间", Flag: "旗帜 标记", Star: "星标 收藏", Bookmark: "书签", Target: "目标",
  Package: "包裹 交付", Box: "盒子", FileText: "文档 文件", FileCode: "代码文件", FilePlus: "新建文件",
  Link: "链接", Globe: "全球 网站", GitBranch: "分支", GitPullRequest: "合并请求 评审", Code: "代码",
  CodeXml: "代码", Database: "数据库", Table: "表格", LayoutGrid: "网格 看板", ListChecks: "检查清单",
  ListTodo: "待办 列表", ClipboardList: "清单", ClipboardCheck: "检查", Kanban: "看板", Bug: "缺陷 虫子",
  Puzzle: "拼图 插件", Cpu: "处理器 计算", Monitor: "显示器", Terminal: "终端 命令行",
}
const PEOPLE_KEYWORDS: Readonly<Record<string, string>> = {
  User: "用户 成员 人", Users: "用户 成员 团队", UserPlus: "邀请 添加成员", UserCheck: "成员 确认",
  UserCog: "成员 设置", Bot: "机器人 智能体", Heart: "喜欢 收藏", Sparkles: "灵感 AI", Rocket: "火箭 发布",
}
const SYMBOL_KEYWORDS: Readonly<Record<string, string>> = {
  Hash: "井号 编号", Type: "类型 文本", Circle: "圆", CircleDot: "圆点", CircleCheck: "完成 勾选",
  CircleCheckBig: "完成 勾选", CircleX: "取消 错误", CircleQuestionMark: "帮助 疑问", Info: "信息",
  Lightbulb: "想法 提示", Zap: "闪电 自动化", Bell: "通知 提醒", Mail: "邮件", MessageSquare: "消息 评论",
  Search: "搜索", Funnel: "筛选", Shuffle: "随机", Settings: "设置", Wrench: "工具", Hammer: "构建",
  Shield: "安全 盾牌", Lock: "锁定 私有", KeyRound: "密钥", Eye: "查看", TrendingUp: "趋势 增长",
  Activity: "活动", ChartColumn: "图表 柱状", ChartLine: "图表 折线", Workflow: "工作流", Network: "网络",
  Sun: "太阳 浅色", Moon: "月亮 深色", Bug: "缺陷",
}

function lucideOption(name: string, group: PropertyIconGroup, keywords: Readonly<Record<string, string>>): PropertyIconOption {
  return {
    id: `lucide:${name}`,
    label: name.replace(/([a-z0-9])([A-Z])/g, "$1 $2"),
    keywords: keywords[name] ?? "",
    group,
  }
}

/** Complete selectable icon catalog: DSH system icons plus Lucide icons. */
export const PROPERTY_ICON_OPTIONS: readonly PropertyIconOption[] = [
  ...SYSTEM_ICONS.map(icon => ({
    id: `dsh:${icon.name}`,
    label: icon.name.replace(/-outline$/, "").replace(/-/g, " "),
    keywords: `系统 dsh ${icon.keywords}`,
    group: "system" as const,
  })),
  ...OBJECT_ICONS.map(name => lucideOption(name, "objects", OBJECT_KEYWORDS)),
  ...PEOPLE_ICONS.map(name => lucideOption(name, "people", PEOPLE_KEYWORDS)),
  ...SYMBOL_ICONS.map(name => lucideOption(name, "symbols", SYMBOL_KEYWORDS)),
]

/**
 * Render one stored icon id (`dsh:` or `lucide:`), or null when unknown.
 * @param icon - stored icon id.
 * @param size - square pixel size.
 * @returns icon element or null.
 */
export function renderPropertyIcon(icon: string, size = 14): ReactNode {
  if (icon.startsWith("dsh:")) {
    return <DswIcon name={icon.slice(4)} size={size} />
  }
  if (icon.startsWith("lucide:")) {
    const Glyph = LUCIDE_ICONS[icon.slice(7)]
    if (Glyph === undefined) return null
    return <Glyph size={size} strokeWidth={1.5} aria-hidden={true} />
  }
  return null
}

/** Subscribe to one property's icon override. */
export function usePropertyIcon(propertyKey: string): string | undefined {
  return useSyncExternalStore(
    subscribePropertyIcons,
    () => getPropertyIcon(propertyKey),
    () => getPropertyIcon(propertyKey),
  )
}

/**
 * Render one property's icon: the saved override when present, otherwise the
 * semantic type glyph for its kind.
 * @param props - property key, fallback kind and optional size.
 * @returns icon element.
 */
export function PropertyIcon(props: {
  readonly propertyKey: string
  readonly kind: PropertyFieldKind
}): ReactNode {
  const override = usePropertyIcon(props.propertyKey)
  if (override !== undefined) {
    const rendered = renderPropertyIcon(override)
    if (rendered !== null) return rendered
  }
  return <PropertyTypeIcon kind={props.kind} />
}
