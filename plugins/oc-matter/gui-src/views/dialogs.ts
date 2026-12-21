/**
 * Modal dialogs for creating an issue, linking a document and handling the
 * close gate. All use host dialog primitives and synthetic tokens.
 *
 * @module @matter/oc-matter/gui-src/views/dialogs
 */

import ui from "@opencode/ui"
import { DOCUMENT_LINK_ROLES, ISSUE_PRIORITIES, ISSUE_TYPES } from "../types"
import { priorityLabelKey, typeLabelKey } from "../domain/labels"
import { asHostEditor, failureDescription, roleText, tt, versionOf, type ViewEnv } from "./common"

function FormField(key: string, label: string, control: UiNode, help?: string): UiNode {
  const labelNode = help === undefined
    ? ui.text(label, { key: `${key}-label`, size: 12, lineHeight: 18, color: "text-weak" })
    : ui.text(label, { key: `${key}-label`, size: 12, lineHeight: 18, color: "text-weak", help })
  return ui.col({ key, w: "full", gap: 4 }, [labelNode, control])
}

function ErrorAlert(env: ViewEnv, failure: { code: string; message: string } | undefined, key: string): UiNode | null {
  if (failure === undefined) return null
  return ui.row({ key, w: "full", gap: 8, align: "center", px: 8, py: 6, radius: 4, fill: "status-danger-bg", role: "alert" }, [
    ui.icon("matter-alert", { size: 14, color: "status-danger" }),
    ui.text(failureDescription(env, failure), { size: 12, lineHeight: 18, color: "text-base", wrap: true, grow: 1 }),
  ])
}

/** Create-issue dialog body. */
export function CreateIssueDialog(env: ViewEnv, view: View): UiNode | null {
  return view.Memo("matter-create-dialog", versionOf(env, JSON.stringify({ ...env.controller.state.create })), () => {
    const controller = env.controller
    const form = controller.state.create
    const typeOptions = ISSUE_TYPES.map(type => ({ value: type, label: tt(env, typeLabelKey(type) ?? type) }))
    const priorityOptions = [
      { value: "", label: tt(env, "priority.unset") },
      ...ISSUE_PRIORITIES.filter(priority => priority !== "none").map(priority => ({
        value: priority,
        label: tt(env, priorityLabelKey(priority)),
      })),
    ]
    return ui.col({ key: "create-issue-dialog", w: "full", gap: 10, pad: 16 }, [
      ui.dialogHeader({
        title: tt(env, "create.title"),
        description: tt(env, "create.description"),
        closeLabel: tt(env, "common.close"),
      }),
      ErrorAlert(env, form.error, "create-error"),
      FormField(
        "create-title",
        tt(env, "create.fieldTitle"),
        ui.field({
          key: "create-title-field",
          editor: asHostEditor(controller.editors.createTitle),
          w: "full",
          placeholder: tt(env, "create.titlePlaceholder"),
          onSubmit: () => {
            void controller.submitCreateIssue()
          },
        }),
      ),
      FormField(
        "create-description",
        tt(env, "create.fieldDescription"),
        ui.field({
          key: "create-description-field",
          editor: asHostEditor(controller.editors.createDescription),
          w: "full",
          multiline: true,
          minH: 72,
          placeholder: tt(env, "create.descriptionPlaceholder"),
        }),
      ),
      ui.row({ key: "create-type-priority", w: "full", gap: 10, wrap: true }, [
        ui.col({ key: "create-type", grow: 1, minW: 120, gap: 4 }, [
          ui.text(tt(env, "create.fieldType"), { key: "create-type-label", size: 12, lineHeight: 18, color: "text-weak" }),
          ui.select({
            key: "create-type-select",
            value: form.issueType,
            options: typeOptions,
            disabled: form.busy,
            onChange: event => {
              if (event.value !== undefined) controller.setCreateField({ issueType: event.value })
            },
          }),
        ]),
        ui.col({ key: "create-priority", grow: 1, minW: 120, gap: 4 }, [
          ui.text(tt(env, "create.fieldPriority"), { key: "create-priority-label", size: 12, lineHeight: 18, color: "text-weak" }),
          ui.select({
            key: "create-priority-select",
            value: form.priority,
            options: priorityOptions,
            disabled: form.busy,
            onChange: event => {
              controller.setCreateField({ priority: event.value ?? "" })
            },
          }),
        ]),
      ]),
      ui.row({ key: "create-labels-due", w: "full", gap: 10, wrap: true }, [
        ui.col({ key: "create-labels", grow: 2, minW: 150, gap: 4 }, [
          ui.text(tt(env, "create.fieldLabels"), { key: "create-labels-label", size: 12, lineHeight: 18, color: "text-weak" }),
          ui.field({
            key: "create-labels-field",
            editor: asHostEditor(controller.editors.createLabels),
            w: "full",
            placeholder: tt(env, "create.labelsPlaceholder"),
            disabled: form.busy,
          }),
        ]),
        ui.col({ key: "create-due", grow: 1, minW: 120, gap: 4 }, [
          ui.text(tt(env, "create.fieldDue"), { key: "create-due-label", size: 12, lineHeight: 18, color: "text-weak" }),
          ui.field({
            key: "create-due-field",
            editor: asHostEditor(controller.editors.createDueDate),
            w: "full",
            mono: true,
            placeholder: "YYYY-MM-DD",
            disabled: form.busy,
          }),
        ]),
      ]),
      ui.checkbox({
        key: "create-more",
        text: tt(env, "create.more"),
        checked: form.more,
        disabled: form.busy,
        onChange: event => {
          controller.setCreateField({ more: event.checked === true })
        },
      }),
      ui.divider({ key: "create-divider", color: "border-weak" }),
      ui.row({ key: "create-actions", w: "full", gap: 8, justify: "end", align: "center" }, [
        ui.button({
          key: "create-cancel",
          text: tt(env, "common.cancel"),
          size: "small",
          variant: "ghost",
          disabled: form.busy,
          onPress: () => controller.closeCurrentDialog(),
        }),
        ui.button({
          key: "create-submit",
          text: tt(env, "common.create"),
          size: "small",
          variant: "primary",
          loading: form.busy,
          disabled: form.busy,
          onPress: () => {
            void controller.submitCreateIssue()
          },
        }),
      ]),
    ])
  })
}

/** Link-document dialog body. */
export function LinkDocumentDialog(env: ViewEnv, view: View): UiNode | null {
  return view.Memo("matter-link-dialog", versionOf(env, JSON.stringify({
    link: env.controller.state.linkDialog,
    docsStatus: env.controller.state.documents.status,
  })), () => {
    const controller = env.controller
    const dialog = controller.state.linkDialog
    if (dialog === null) return null
    const documents = controller.state.documents
    const docs = documents.items.filter(doc => doc.kind === "doc")
    const docOptions = docs.map(doc => ({ value: doc.id, label: `${doc.title} · ${doc.id}` }))
    const roleOptions = DOCUMENT_LINK_ROLES.map(role => ({ value: role, label: roleText(env, role) }))
    const docSection: UiNode =
      documents.status === "loading"
        ? ui.row({ key: "link-docs-loading", gap: 8, align: "center", py: 6 }, [
            ui.loader({ size: 14 }),
            ui.text(tt(env, "loading.placeholder"), { size: 12, lineHeight: 18, color: "text-weak" }),
          ])
        : documents.status === "error"
          ? ui.col({ key: "link-docs-error", gap: 6, w: "full" }, [
              ErrorAlert(env, documents.failure, "link-docs-alert"),
              ui.button({
                key: "link-docs-retry",
                text: tt(env, "common.retry"),
                size: "small",
                variant: "outline",
                onPress: () => {
                  void controller.loadDocuments(true)
                },
              }),
            ])
          : docs.length === 0
            ? ui.text(tt(env, "link.noDocuments"), { key: "link-no-docs", size: 12, lineHeight: 18, color: "text-weak" })
            : ui.select({
                key: "link-doc-select",
                value: dialog.documentId,
                placeholder: tt(env, "link.selectDocument"),
                options: docOptions,
                disabled: dialog.busy,
                onChange: event => controller.setLinkDocument(event.value ?? ""),
              })
    return ui.col({ key: "link-document-dialog", w: "full", gap: 10, pad: 16 }, [
      ui.dialogHeader({
        title: tt(env, "link.title"),
        description: tt(env, "link.description", { title: dialog.issueTitle }),
        closeLabel: tt(env, "common.close"),
      }),
      ErrorAlert(env, dialog.error, "link-error"),
      FormField("link-doc", tt(env, "link.fieldDocument"), docSection),
      FormField(
        "link-role",
        tt(env, "link.fieldRole"),
        ui.select({
          key: "link-role-select",
          value: dialog.role,
          options: roleOptions,
          disabled: dialog.busy,
          onChange: event => {
            if (event.value !== undefined) controller.setLinkRole(event.value)
          },
        }),
      ),
      ui.divider({ key: "link-divider", color: "border-weak" }),
      ui.row({ key: "link-actions", w: "full", gap: 8, justify: "end", align: "center" }, [
        ui.button({
          key: "link-cancel",
          text: tt(env, "common.cancel"),
          size: "small",
          variant: "ghost",
          disabled: dialog.busy,
          onPress: () => controller.closeCurrentDialog(),
        }),
        ui.button({
          key: "link-submit",
          text: tt(env, "link.submit"),
          size: "small",
          variant: "primary",
          loading: dialog.busy,
          disabled: dialog.busy || dialog.documentId === "",
          onPress: () => {
            void controller.submitLinkDocument()
          },
        }),
      ]),
    ])
  })
}

/** Close-gate dialog body. */
export function CloseGateDialog(env: ViewEnv, view: View): UiNode | null {
  return view.Memo("matter-close-gate-dialog", versionOf(env, JSON.stringify(env.controller.state.closeGate)), () => {
    const controller = env.controller
    const gate = controller.state.closeGate
    if (gate === null) return null
    return ui.col({ key: "close-gate-dialog", w: "full", gap: 10, pad: 16 }, [
      ui.dialogHeader({
        title: tt(env, "closeGate.title"),
        description: tt(env, "closeGate.description", { title: gate.issueTitle }),
        closeLabel: tt(env, "common.close"),
      }),
      ErrorAlert(env, gate.error, "close-gate-error"),
      ui.text(tt(env, "closeGate.body"), { key: "close-gate-body", size: 13, lineHeight: 20, color: "text-base", wrap: true }),
      ui.field({
        key: "close-gate-reason",
        editor: asHostEditor(controller.editors.closeReason),
        w: "full",
        multiline: true,
        minH: 64,
        invalid: gate.error !== undefined,
        placeholder: tt(env, "closeGate.placeholder"),
        disabled: gate.busy,
      }),
      ui.row({ key: "close-gate-actions", w: "full", gap: 8, justify: "end", align: "center", wrap: true }, [
        ui.button({
          key: "close-gate-link",
          text: tt(env, "closeGate.linkDocument"),
          size: "small",
          variant: "outline",
          disabled: gate.busy,
          onPress: () => controller.closeGateOpenLink(),
        }),
        ui.button({
          key: "close-gate-cancel",
          text: tt(env, "common.cancel"),
          size: "small",
          variant: "ghost",
          disabled: gate.busy,
          onPress: () => {
            controller.dismissCloseGate()
            env.dialog.Close()
          },
        }),
        ui.button({
          key: "close-gate-submit",
          text: tt(env, "closeGate.confirm"),
          size: "small",
          variant: "primary",
          loading: gate.busy,
          disabled: gate.busy,
          onPress: () => {
            void controller.submitCloseGate()
          },
        }),
      ]),
    ])
  })
}
