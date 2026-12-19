/**
 * Built-in issue detail blocks: properties, body and related documents. These
 * are shell-owned contributions to the same container/controller contract that
 * feature plugins use for comments, activity, review, timeline and tasks.
 *
 * @module @matter/ui-matter/client/detail/issue-blocks
 */

import { IssueBodyEditor } from "../editor/IssueBodyEditor.tsx"
import { IssueLinks } from "../views/IssueLinks.tsx"
import type { IssueDetailBlockContribution } from "./contract.ts"
import { IssuePropertiesBlock } from "./IssuePropertiesBlock.tsx"
import { IssueActionsBlock } from "./IssueActionsBlock.tsx"
import { IssueActivityBlock } from "./IssueActivityBlock.tsx"
import { IssueReferencesBlock } from "./IssueReferencesBlock.tsx"
import { issueDetailSessionBlocks } from "./session-blocks.tsx"

/** Issue detail blocks owned by the shell. */
export const issueDetailBuiltinBlocks: readonly IssueDetailBlockContribution[] = [
  {
    id: "properties",
    scope: "issue",
    order: 10,
    title: (t) => t("detailTabProperties"),
    group: (t) => t("detailGroupOverview"),
    render: ({ detail, source, t, onIssueUpdated, onDetailUpdated }) => (
      <IssuePropertiesBlock
        source={source}
        detail={detail}
        t={t}
        onIssueUpdated={onIssueUpdated}
        onDetailUpdated={onDetailUpdated}
      />
    ),
  },
  {
    id: "actions",
    scope: "issue",
    order: 15,
    title: (t) => t("detailTabActions"),
    group: (t) => t("detailGroupOverview"),
    render: ({ detail, source, t, onIssueUpdated }) => (
      <IssueActionsBlock
        source={source}
        detail={detail}
        t={t}
        onIssueUpdated={onIssueUpdated}
      />
    ),
  },
  {
    id: "body",
    scope: "issue",
    order: 20,
    title: (t) => t("detailTabBody"),
    group: (t) => t("detailGroupContent"),
    defaultActive: true,
    render: ({ detail: { issue }, source, t, onIssueUpdated }) => (
      <IssueBodyEditor
        key={issue.id}
        heading={false}
        source={source}
        issueId={issue.id}
        md={issue.md}
        t={t}
        onSaved={onIssueUpdated}
      />
    ),
  },
  {
    id: "links",
    scope: "issue",
    order: 30,
    title: (t) => t("detailTabLinks"),
    group: (t) => t("detailGroupContent"),
    render: ({ detail, source, t, onDetailUpdated }) => (
      <IssueLinks
        links={detail.links}
        t={t}
        source={source}
        issueId={detail.issue.id}
        onDetailUpdated={onDetailUpdated}
      />
    ),
  },
  {
    id: "references",
    scope: "issue",
    order: 35,
    title: (t) => t("detailTabReferences"),
    group: (t) => t("detailGroupContent"),
    available: ({ source }) => typeof source.getIssueReferences === "function",
    render: ({ detail: { issue }, source, t }) => (
      <IssueReferencesBlock key={issue.id} source={source} issueId={issue.id} t={t} />
    ),
  },
  {
    id: "activity",
    scope: "issue",
    order: 45,
    title: (t) => t("detailTabActivity"),
    group: (t) => t("detailGroupCollaboration"),
    render: ({ detail: { issue }, source, t }) => (
      <IssueActivityBlock key={issue.id} source={source} issueId={issue.id} t={t} />
    ),
  },
  ...issueDetailSessionBlocks,
]
