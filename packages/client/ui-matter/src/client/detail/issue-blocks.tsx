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
  ...issueDetailSessionBlocks,
]
