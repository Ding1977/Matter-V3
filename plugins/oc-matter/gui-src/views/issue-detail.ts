/**
 * Issue detail view: title, editable properties, Markdown body, linked
 * documents, references and operation errors.
 *
 * @module @matter/oc-matter/gui-src/views/issue-detail
 */

import ui from "@opencode/ui"
import { priorityIconName, priorityLabelKey, statusColor, statusIconName, typeLabelKey } from "../domain/labels"
import { ISSUE_PRIORITIES, ISSUE_STATUSES, ISSUE_TYPES, type IssueDto, type IssueLinkDto } from "../types"
import {
  DetailSection,
  asHostEditor,
  MemberAvatar,
  MutedText,
  PropertyLabel,
  errorState,
  failureDescription,
  loadingRows,
  roleText,
  statusText,
  tt,
  type ViewEnv,
} from "./common"

function PropButton(env: ViewEnv, key: string, text: string, onPress: () => void, help?: string): UiNode {
  return ui.button({
    key,
    text,
    size: "small",
    variant: "ghost",
    ...(help === undefined ? {} : { help }),
    onPress: () => onPress(),
  })
}

function PropertyRow(key: string, label: string, control: UiNode): UiNode {
  return ui.row({ key, w: "full", gap: 8, align: "center", minH: 26 }, [PropertyLabel(label, `${key}-label`), control])
}

function splitIds(text: string): string[] {
  return [...new Set(text.split(/[,，\n]/).map(item => item.trim()).filter(item => item !== ""))]
}

async function promptDate(env: ViewEnv, titleKey: string, initial: string | undefined): Promise<string | null> {
  const answer = await env.dialog.PromptAsync({
    title: tt(env, titleKey),
    initial: initial ?? "",
    placeholder: "YYYY-MM-DD",
    confirmLabel: tt(env, "common.save"),
    cancelLabel: tt(env, "common.cancel"),
  })
  return answer === null || answer === undefined ? null : answer.trim()
}

function TitleBlock(env: ViewEnv, issue: IssueDto): UiNode {
  const controller = env.controller
  if (controller.state.editingTitle) {
    return ui.row({ key: "detail-title-edit", w: "full", gap: 6, align: "center", wrap: true }, [
      ui.field({
        key: "detail-title-field",
        editor: asHostEditor(controller.editors.title),
        w: "full",
        size: "normal",
        placeholder: tt(env, "issue.titlePlaceholder"),
        onSubmit: () => {
          void controller.saveTitleEdit()
        },
        keys: ["Escape"],
      }),
      ui.button({
        key: "detail-title-save",
        text: tt(env, "common.save"),
        size: "small",
        variant: "primary",
        onPress: () => {
          void controller.saveTitleEdit()
        },
      }),
      ui.button({
        key: "detail-title-cancel",
        text: tt(env, "common.cancel"),
        size: "small",
        variant: "ghost",
        onPress: () => {
          controller.cancelTitleEdit()
        },
      }),
    ])
  }
  const links = issue.externalLinks ?? []
  const children: UiNode[] = [
    ui.text(issue.title, {
      key: "detail-title",
      size: 16,
      weight: "medium",
      lineHeight: 22,
      color: "text-strong",
      wrap: true,
      grow: 1,
      minW: 0,
    }),
    ui.iconButton({
      key: "detail-title-edit-btn",
      icon: "matter-edit",
      label: tt(env, "issue.editTitle"),
      size: "small",
      variant: "ghost",
      onPress: () => {
        controller.startTitleEdit()
      },
    }),
  ]
  if (links.length > 0) {
    const externalButtons: UiNode[] = links
      .filter(link => link.url !== undefined && link.url !== "")
      .map(link =>
        ui.button({
          key: `detail-external-${link.provider}-${link.externalId}`,
          text: `${link.provider} #${link.externalId}`,
          icon: "matter-external",
          size: "small",
          variant: "ghost",
          onPress: () => {
            if (link.url !== undefined) controller.openExternal(link.url)
          },
        }),
      )
    if (externalButtons.length > 0) {
      children.push(ui.row({ key: "detail-external", gap: 4, align: "center", shrink: false }, externalButtons))
    }
  }
  return ui.row({ key: "detail-title-row", w: "full", gap: 6, align: "start" }, children)
}

function OpErrorBanner(env: ViewEnv): UiNode | null {
  const controller = env.controller
  const failure = controller.state.detail?.opError
  if (failure === undefined) return null
  return ui.row(
    {
      key: "detail-op-error",
      w: "full",
      gap: 8,
      px: 10,
      py: 7,
      radius: 4,
      fill: "status-danger-bg",
      align: "center",
      role: "alert",
    },
    [
      ui.icon("matter-alert", { size: 14, color: "status-danger" }),
      ui.text(failureDescription(env, failure), { size: 12, lineHeight: 18, color: "text-base", wrap: true, grow: 1 }),
      ui.button({
        key: "detail-op-retry",
        text: tt(env, "common.reload"),
        size: "small",
        variant: "ghost",
        onPress: () => {
          controller.dismissOpError()
          controller.retryDetail()
        },
      }),
    ],
  )
}

async function editAssignees(env: ViewEnv, current: readonly string[]): Promise<void> {
  const answer = await env.dialog.PromptAsync({
    title: tt(env, "issue.editAssignees"),
    body: tt(env, "issue.editAssigneesBody"),
    initial: current.join(", "),
    placeholder: tt(env, "issue.editAssigneesPlaceholder"),
    confirmLabel: tt(env, "common.save"),
    cancelLabel: tt(env, "common.cancel"),
  })
  if (answer === null || answer === undefined) return
  const ids = splitIds(answer)
  void env.controller.updateAssignees(ids)
}

async function editLabels(env: ViewEnv, kind: "labels" | "areas", current: readonly string[]): Promise<void> {
  const answer = await env.dialog.PromptAsync({
    title: tt(env, kind === "labels" ? "issue.editLabels" : "issue.editAreas"),
    initial: current.join(", "),
    placeholder: tt(env, "issue.editListPlaceholder"),
    confirmLabel: tt(env, "common.save"),
    cancelLabel: tt(env, "common.cancel"),
  })
  if (answer === null || answer === undefined) return
  const list = splitIds(answer)
  void env.controller.updateFields({ [kind]: list })
}

async function editKind(env: ViewEnv, current: string | undefined): Promise<void> {
  const answer = await env.dialog.PromptAsync({
    title: tt(env, "issue.editKind"),
    initial: current ?? "",
    placeholder: tt(env, "issue.kindPlaceholder"),
    confirmLabel: tt(env, "common.save"),
    cancelLabel: tt(env, "common.cancel"),
  })
  if (answer === null || answer === undefined) return
  const value = answer.trim()
  void env.controller.updateFields({ kind: value === "" ? null : value })
}

async function editDate(env: ViewEnv, field: "startDate" | "dueDate", current: string | undefined): Promise<void> {
  const answer = await promptDate(env, field === "startDate" ? "issue.editStartDate" : "issue.editDueDate", current)
  if (answer === null) return
  void env.controller.updateFields({ [field]: answer === "" ? null : answer })
}

async function pickStatus(env: ViewEnv, issue: IssueDto): Promise<void> {
  const picked = await env.menu.OpenAsync({
    anchorKey: "prop-status-btn",
    label: tt(env, "issue.field.status"),
    minWidth: 180,
    items: ISSUE_STATUSES.map(status => ({
      id: status,
      title: statusText(env, status),
      checked: status === issue.status,
    })),
  })
  if (typeof picked === "string" && picked !== issue.status) {
    void env.controller.requestStatusChange(issue.id, picked)
  }
}

async function pickPriority(env: ViewEnv, issue: IssueDto): Promise<void> {
  const current = issue.priority ?? "none"
  const picked = await env.menu.OpenAsync({
    anchorKey: "prop-priority-btn",
    label: tt(env, "issue.field.priority"),
    minWidth: 160,
    items: [...ISSUE_PRIORITIES].reverse().map(priority => ({
      id: priority,
      title: tt(env, priorityLabelKey(priority)),
      checked: priority === current,
    })),
  })
  if (typeof picked === "string" && picked !== current) {
    void env.controller.updateFields({ priority: picked === "none" ? null : picked })
  }
}

async function pickType(env: ViewEnv, issue: IssueDto): Promise<void> {
  const picked = await env.menu.OpenAsync({
    anchorKey: "prop-type-btn",
    label: tt(env, "issue.field.type"),
    minWidth: 160,
    items: ISSUE_TYPES.map(type => ({
      id: type,
      title: tt(env, typeLabelKey(type) ?? type),
      checked: type === issue.issueType,
    })),
  })
  if (typeof picked === "string" && picked !== issue.issueType) {
    void env.controller.updateFields({ issueType: picked })
  }
}

async function pickProject(env: ViewEnv, issue: IssueDto): Promise<void> {
  await env.controller.loadProjects()
  const projects = env.controller.state.projects.items
  const picked = await env.menu.OpenAsync({
    anchorKey: "prop-project-btn",
    label: tt(env, "issue.field.project"),
    minWidth: 220,
    items: [
      { id: "", title: tt(env, "issue.noProject"), checked: issue.projectId === undefined },
      ...projects.map(project => ({
        id: project.id,
        title: `${project.key} ${project.title}`,
        detail: statusText(env, project.status),
        checked: project.id === issue.projectId,
      })),
    ],
  })
  if (typeof picked === "string" && picked !== (issue.projectId ?? "")) {
    void env.controller.updateFields({ projectId: picked === "" ? null : picked })
  }
}

function PropertiesBlock(env: ViewEnv, issue: IssueDto, assignees: readonly string[]): UiNode {
  const controller = env.controller
  const typeLabel = typeLabelKey(issue.issueType)
  const project = issue.projectId === undefined ? undefined : controller.state.projects.items.find(item => item.id === issue.projectId)
  const assigneeNodes: (UiNode | null)[] =
    assignees.length === 0
      ? [
          PropButton(env, "prop-assignees-btn", tt(env, "issue.unset"), () => {
            void editAssignees(env, assignees)
          }),
        ]
      : [
          ...assignees.slice(0, 3).map((member, index) => MemberAvatar(member, `prop-assignee-${String(index)}`)),
          ui.row(
            {
              key: "prop-assignees-btn",
              h: 24,
              px: 6,
              radius: 4,
              align: "center",
              role: "button",
              focusable: true,
              hover: "surface-hover",
              hoverTransition: "instant",
              label: tt(env, "issue.editAssignees"),
              onPress: () => {
                void editAssignees(env, assignees)
              },
            },
            [ui.text(assignees.join(", "), { size: 12, lineHeight: 18, color: "text-base", truncate: true, maxW: 200 })],
          ),
        ]
  return DetailSection("detail-properties", tt(env, "detail.properties"), [
    PropertyRow("prop-status", tt(env, "issue.field.status"), ui.button({
      key: "prop-status-btn",
      text: statusText(env, issue.status),
      icon: statusIconName(issue.status),
      size: "small",
      variant: "ghost",
      onPress: () => {
        void pickStatus(env, issue)
      },
    })),
    PropertyRow("prop-priority", tt(env, "issue.field.priority"), ui.button({
      key: "prop-priority-btn",
      text: tt(env, priorityLabelKey(issue.priority)),
      icon: priorityIconName(issue.priority),
      size: "small",
      variant: "ghost",
      onPress: () => {
        void pickPriority(env, issue)
      },
    })),
    PropertyRow("prop-type", tt(env, "issue.field.type"), PropButton(env, "prop-type-btn", typeLabel ?? issue.issueType, () => {
      void pickType(env, issue)
    }, tt(env, "issue.field.type"))),
    PropertyRow("prop-assignees", tt(env, "issue.field.assignees"), ui.row({ gap: 4, align: "center", wrap: true }, assigneeNodes)),
    PropertyRow("prop-dates", tt(env, "issue.field.dates"), ui.row({ gap: 4, align: "center", wrap: true }, [
      PropButton(env, "prop-start-btn", issue.startDate ?? tt(env, "issue.startPlaceholder"), () => {
        void editDate(env, "startDate", issue.startDate)
      }, tt(env, "issue.field.startDate")),
      ui.text("→", { size: 12, lineHeight: 18, color: "text-weaker" }),
      PropButton(env, "prop-due-btn", issue.dueDate ?? tt(env, "issue.duePlaceholder"), () => {
        void editDate(env, "dueDate", issue.dueDate)
      }, tt(env, "issue.field.dueDate")),
    ])),
    PropertyRow("prop-project", tt(env, "issue.field.project"), PropButton(
      env,
      "prop-project-btn",
      project === undefined ? (issue.projectId ?? tt(env, "issue.noProject")) : `${project.key} ${project.title}`,
      () => {
        void pickProject(env, issue)
      },
    )),
    PropertyRow("prop-labels", tt(env, "issue.field.labels"), issue.labels.length === 0
      ? PropButton(env, "prop-labels-btn", tt(env, "issue.unset"), () => {
          void editLabels(env, "labels", issue.labels)
        })
      : ui.row({ gap: 4, align: "center", wrap: true, key: "prop-labels-wrap" }, [
          ...issue.labels.map(label => ui.badge({ key: `prop-label-${label}`, text: label, variant: "subtle" })),
          ui.iconButton({
            key: "prop-labels-edit",
            icon: "matter-edit",
            label: tt(env, "issue.editLabels"),
            size: "small",
            variant: "ghost",
            onPress: () => {
              void editLabels(env, "labels", issue.labels)
            },
          }),
        ])),
    PropertyRow("prop-areas", tt(env, "issue.field.areas"), issue.areas.length === 0
      ? PropButton(env, "prop-areas-btn", tt(env, "issue.unset"), () => {
          void editLabels(env, "areas", issue.areas)
        })
      : ui.row({ gap: 4, align: "center", wrap: true, key: "prop-areas-wrap" }, [
          ...issue.areas.map(area => ui.badge({ key: `prop-area-${area}`, text: area, variant: "neutral" })),
          ui.iconButton({
            key: "prop-areas-edit",
            icon: "matter-edit",
            label: tt(env, "issue.editAreas"),
            size: "small",
            variant: "ghost",
            onPress: () => {
              void editLabels(env, "areas", issue.areas)
            },
          }),
        ])),
    PropertyRow("prop-kind", tt(env, "issue.field.kind"), PropButton(env, "prop-kind-btn", issue.kind ?? tt(env, "issue.unset"), () => {
      void editKind(env, issue.kind)
    })),
  ])
}

function ContentBlock(env: ViewEnv, issue: IssueDto): UiNode {
  const controller = env.controller
  const detail = controller.state.detail
  const md = detail?.editor?.md ?? issue.md ?? ""
  const editing = controller.state.editingContent
  const trailing: UiNode[] = []
  if (editing) {
    if (controller.state.contentSaving === "saving") {
      trailing.push(ui.text(tt(env, "content.saving"), { key: "content-saving", size: 12, lineHeight: 18, color: "text-weak" }))
    } else if (controller.state.contentSaving === "saved") {
      trailing.push(ui.text(tt(env, "content.saved"), { key: "content-saved", size: 12, lineHeight: 18, color: "text-weak" }))
    }
    trailing.push(
      ui.button({
        key: "content-finish",
        text: tt(env, "content.finish"),
        size: "small",
        variant: "outline",
        onPress: () => {
          void controller.finishContentEdit()
        },
      }),
    )
  } else {
    trailing.push(
      ui.button({
        key: "content-edit",
        text: tt(env, "content.edit"),
        icon: "matter-edit",
        size: "small",
        variant: "outline",
        disabled: detail?.editorLoading === true || detail?.editor !== undefined ? false : true,
        onPress: () => {
          controller.startContentEdit()
        },
      }),
    )
  }

  const body: (UiNode | null | undefined | false)[] = []
  if (detail?.editorLoading === true) {
    body.push(ui.row({ key: "content-loading", gap: 6, align: "center", py: 8 }, [
      ui.loader({ size: 14 }),
      ui.text(tt(env, "content.loading"), { size: 12, lineHeight: 18, color: "text-weak" }),
    ]))
  } else if (detail?.editorFailure !== undefined && detail.editor === undefined) {
    body.push(ui.row({ key: "content-load-error", gap: 8, align: "center", role: "alert" }, [
      ui.text(failureDescription(env, detail.editorFailure), { size: 12, lineHeight: 18, color: "text-weak", wrap: true, grow: 1 }),
      ui.button({
        key: "content-reload-editor",
        text: tt(env, "common.reload"),
        size: "small",
        variant: "outline",
        onPress: () => {
          controller.retryDetail()
        },
      }),
    ]))
  } else if (editing) {
    const preview = controller.state.contentPreview
    body.push(
      ui.segmented({
        key: "content-mode",
        value: preview ? "preview" : "source",
        showLabels: true,
        items: [
          { id: "source", label: tt(env, "content.source"), icon: "matter-edit" },
          { id: "preview", label: tt(env, "content.preview"), icon: "matter-eye" },
        ],
        onChange: event => {
          const wantsPreview = event.value === "preview"
          if (wantsPreview !== controller.state.contentPreview) controller.toggleContentPreview()
        },
      }),
    )
    if (preview) {
      const source = controller.editors.content.Text()
      body.push(
        source.trim() === ""
          ? MutedText(tt(env, "content.empty"), { px: 2, py: 4 }, "content-preview-empty")
          : ui.markdown({ key: "content-preview", source, size: "normal", selectable: true, w: "full" }),
      )
    } else {
      body.push(
        ui.field({
          key: "content-editor",
          editor: asHostEditor(controller.editors.content),
          w: "full",
          multiline: true,
          minH: 160,
          placeholder: tt(env, "content.placeholder"),
        }),
      )
    }
    if (controller.state.contentError !== undefined) {
      body.push(
        ui.row({ key: "content-save-error", gap: 8, align: "center", role: "alert", wrap: true }, [
          ui.icon("matter-alert", { size: 14, color: "status-danger" }),
          ui.text(failureDescription(env, controller.state.contentError), { size: 12, lineHeight: 18, color: "text-base", wrap: true, grow: 1 }),
          ui.button({
            key: "content-save-retry",
            text: tt(env, "common.retry"),
            size: "small",
            variant: "outline",
            onPress: () => {
              void controller.flushContentSave()
            },
          }),
          ui.button({
            key: "content-save-reload",
            text: tt(env, "common.reload"),
            size: "small",
            variant: "ghost",
            onPress: () => {
              controller.retryDetail()
            },
          }),
        ]),
      )
    }
  } else if (md.trim() === "") {
    body.push(MutedText(tt(env, "content.empty"), { px: 2, py: 4 }, "content-empty"))
  } else {
    body.push(ui.markdown({ key: "content-read", source: md, size: "normal", selectable: true, w: "full" }))
  }

  return DetailSection("detail-content", tt(env, "detail.content"), body, ui.row({ key: "content-actions", gap: 8, align: "center", shrink: false }, trailing))
}

function LinkedDocumentsBlock(env: ViewEnv, detail: { issue: IssueDto; links: readonly IssueLinkDto[] }): UiNode {
  const controller = env.controller
  const references = controller.state.detail?.references
  const linked = references?.status === "ok" ? references.linkedDocuments : []
  const rows: UiNode[] = detail.links.map(link => {
    const info = linked.find(entry => entry.documentId === link.documentId && entry.role === link.role)
    const title = info?.title ?? link.documentId
    return ui.row(
      {
        key: `linked-${link.documentId}-${link.role}`,
        w: "full",
        gap: 6,
        align: "center",
        minH: 24,
        role: "listitem",
      },
      [
        ui.icon(info?.kind === "folder" ? "matter-folder" : "matter-doc", { size: 14, color: "icon-weak" }),
        ui.text(title, { size: 12, lineHeight: 18, color: "text-base", truncate: true, grow: 1, minW: 0 }),
        ui.badge({ key: `role-${link.role}`, text: roleText(env, link.role), variant: link.role === "deliverable" ? "success" : "neutral" }),
        ui.text(link.documentId, { size: 11, lineHeight: 18, mono: true, color: "text-weaker", shrink: false }),
        link.role === "deliverable"
          ? null
          : ui.iconButton({
              key: `unlink-${link.documentId}-${link.role}`,
              icon: "matter-remove",
              label: tt(env, "link.unlink"),
              size: "small",
              variant: "ghost",
              onPress: () => {
                void controller.unlinkDocument(link)
              },
            }),
      ],
    )
  })
  if (rows.length === 0) rows.push(MutedText(tt(env, "link.empty"), {}, "linked-empty"))
  return DetailSection(
    "detail-links",
    tt(env, "issue.linkedDocuments"),
    [ui.col({ key: "links-list", w: "full", gap: 4, role: "list" }, rows)],
    ui.button({
      key: "detail-link-btn",
      text: tt(env, "link.action"),
      icon: "matter-link",
      size: "small",
      variant: "outline",
      onPress: () => {
        controller.openLinkDialog(detail.issue.id, detail.issue.title)
      },
    }),
  )
}

function referenceIcon(kind: string): string {
  if (kind === "document" || kind === "doc") return "matter-doc"
  if (kind === "issue") return "matter-issues"
  return "matter-external"
}

function ReferencesBlock(env: ViewEnv): UiNode {
  const controller = env.controller
  const detail = controller.state.detail
  const references = detail?.references
  const rows: UiNode[] = []
  if (detail?.referencesLoading === true) {
    rows.push(ui.row({ key: "refs-loading", gap: 6, align: "center", py: 4 }, [
      ui.loader({ size: 14 }),
      ui.text(tt(env, "loading.placeholder"), { size: 12, lineHeight: 18, color: "text-weak" }),
    ]))
  } else if (detail?.referencesFailure !== undefined) {
    rows.push(ui.row({ key: "refs-error", gap: 8, align: "center", role: "alert" }, [
      ui.text(failureDescription(env, detail.referencesFailure), { size: 12, lineHeight: 18, color: "text-weak", wrap: true, grow: 1 }),
      ui.button({
        key: "refs-retry",
        text: tt(env, "common.retry"),
        size: "small",
        variant: "outline",
        onPress: () => {
          controller.retryReferences()
        },
      }),
    ]))
  } else if (references?.status === "unavailable") {
    rows.push(MutedText(tt(env, "references.unavailable"), {}, "refs-unavailable"))
  } else if (references?.status === "ok") {
    for (const entry of references.outgoing) {
      rows.push(
        ui.row({ key: `ref-out-${entry.targetKind}-${entry.targetId}-${entry.origin}`, w: "full", gap: 6, align: "center", minH: 22, role: "listitem" }, [
          ui.icon(referenceIcon(entry.targetKind), { size: 13, color: "icon-weak" }),
          ui.text(entry.targetTitle ?? entry.authorText ?? entry.targetId, {
            size: 12,
            lineHeight: 18,
            color: "text-base",
            truncate: true,
            grow: 1,
            minW: 0,
          }),
          entry.status === "ok" ? null : ui.badge({ key: "ref-status", text: tt(env, `reference.${entry.status}`), variant: "warning" }),
        ]),
      )
    }
    for (const entry of references.incoming) {
      rows.push(
        ui.row({ key: `ref-in-${entry.sourceKind}-${entry.sourceId}-${entry.origin}`, w: "full", gap: 6, align: "center", minH: 22, role: "listitem" }, [
          ui.icon(referenceIcon(entry.sourceKind), { size: 13, color: "icon-weak" }),
          ui.text(entry.sourceTitle, { size: 12, lineHeight: 18, color: "text-base", truncate: true, grow: 1, minW: 0 }),
          ui.text(entry.authorText, { size: 11, lineHeight: 18, color: "text-weaker", truncate: true, maxW: 160 }),
        ]),
      )
    }
    if (rows.length === 0) rows.push(MutedText(tt(env, "references.empty"), {}, "refs-empty"))
  }
  return DetailSection("detail-references", tt(env, "detail.references"), [ui.col({ key: "refs-list", w: "full", gap: 4, role: "list" }, rows)])
}

/** Render the selected issue's detail pane. */
export function IssueDetailView(env: ViewEnv, options: { showBack?: boolean; narrow?: boolean } = {}): UiNode {
  const controller = env.controller
  const detail = controller.state.detail
  const head: UiNode[] = []
  if (options.showBack === true) {
    head.push(
      ui.iconButton({
        key: "detail-back",
        icon: "matter-back",
        label: tt(env, "common.back"),
        size: "small",
        variant: "ghost",
        onPress: () => {
          controller.closeDetail()
        },
      }),
    )
  }
  if (detail === null || detail.status === "loading") {
    return ui.col({ key: "detail-root", w: "full", h: "full", fill: "bg-base" }, [
      ui.row({ key: "detail-top", w: "full", px: 12, py: 8, gap: 6, align: "center" }, head),
      loadingRows(env, "detail-loading", 6),
    ])
  }
  if (detail.status === "error") {
    return ui.col({ key: "detail-root", w: "full", h: "full", fill: "bg-base" }, [
      ui.row({ key: "detail-top", w: "full", px: 12, py: 8, gap: 6, align: "center" }, head),
      errorState(env, "detail-error", tt(env, "detail.loadFailed"), detail.failure, () => {
        controller.retryDetail()
      }),
    ])
  }
  const dto = detail.detail
  if (dto === undefined) {
    return ui.col({ key: "detail-root", w: "full", h: "full", fill: "bg-base" }, [])
  }
  head.push(
    ui.text(dto.issue.id, { key: "detail-id", size: 12, lineHeight: 18, mono: true, color: "text-weaker" }),
    ui.spacer(),
    ui.text(
      `${controller.t("issue.statusPrefix")}${statusText(env, dto.issue.status)}`,
      { key: "detail-status-text", size: 12, lineHeight: 18, color: statusColor(dto.issue.status) },
    ),
  )
  const content: (UiNode | null)[] = [
    TitleBlock(env, dto.issue),
    OpErrorBanner(env),
    PropertiesBlock(env, dto.issue, dto.assignees),
    ui.divider({ key: "detail-div-1", color: "border-weak" }),
    ContentBlock(env, dto.issue),
    ui.divider({ key: "detail-div-2", color: "border-weak" }),
    LinkedDocumentsBlock(env, dto),
    ui.divider({ key: "detail-div-3", color: "border-weak" }),
    ReferencesBlock(env),
  ]
  void (options.narrow === true)
  return ui.col({ key: "detail-root", w: "full", h: "full", minH: 0, fill: "bg-base" }, [
    ui.row({ key: "detail-top", w: "full", px: 12, py: 8, gap: 6, align: "center" }, head),
    ui.divider({ key: "detail-top-div", color: "border-weak" }),
    ui.col(
      {
        key: "detail-scroll",
        w: "full",
        grow: 1,
        minH: 0,
        scrollY: true,
        px: 12,
        pb: 20,
        gap: 12,
      },
      content,
    ),
  ])
}
