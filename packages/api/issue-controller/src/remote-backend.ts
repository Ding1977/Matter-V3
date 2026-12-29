/**
 * HTTP adapter for the work-item backend port.
 *
 * @module @matter/issue-controller/remote-backend
 */

import type { MatterHttpClient } from "@matter/matter-http-client"
import type {
  AnswerAskRequest,
  AnswerAskResult,
  AppendBotTimelineRequest,
  AppendBotTimelineResultDto,
  CreateIssuePropertyRequest,
  CreateIssueRequest,
  CreateLabelRequest,
  DeleteIssuePropertyRequest,
  DeleteLabelRequest,
  GetIssueActivityRequest,
  IssueActivityPageDto,
  IssueBotStateDto,
  IssueDetailDto,
  IssueDto,
  IssueEditorDto,
  IssueListFilters,
  IssueSessionLinkDto,
  IssuePropertyDto,
  LabelDto,
  LinkDocumentRequest,
  ListBotStatesRequest,
  SetAssigneesRequest,
  SetStatusRequest,
  UpdateIssueContentRequest,
  UpdateIssuePropertyRequest,
  UpdateIssueRequest,
  UpdateLabelRequest,
} from "./dto.ts"
import type { IssueBackend, IssueCaller } from "./service.ts"

/** Remote implementation of {@link IssueBackend} over HTTP. */
export class IssueRemoteBackend implements IssueBackend {
  /**
   * @param client - Matter HTTP client bound to the standalone service.
   */
  constructor(private readonly client: MatterHttpClient) {}

  private call<T>(method: string, args: Record<string, unknown>): Promise<T> {
    return this.client.call<T>(`matterIssues/${method}`, args)
  }

  list(_caller: IssueCaller, options: IssueListFilters = {}): Promise<readonly IssueDto[]> {
    return this.call("list", { options })
  }

  get(_caller: IssueCaller, issueId: string): Promise<IssueDetailDto> {
    return this.call("get", { issueId })
  }

  getSessions(_caller: IssueCaller, issueId: string): Promise<readonly IssueSessionLinkDto[]> {
    return this.call("getSessions", { issueId })
  }

  getActivity(_caller: IssueCaller, request: GetIssueActivityRequest): Promise<IssueActivityPageDto> {
    return this.call("getActivity", { request })
  }

  answerAsk(_caller: IssueCaller, request: AnswerAskRequest): Promise<AnswerAskResult> {
    return this.call("answerAsk", { request })
  }

  listBotStates(_caller: IssueCaller, request: ListBotStatesRequest = {}): Promise<readonly IssueBotStateDto[]> {
    return this.call("listBotStates", { request })
  }

  appendBotTimeline(_caller: IssueCaller, request: AppendBotTimelineRequest): Promise<AppendBotTimelineResultDto> {
    return this.call("appendBotTimeline", { request })
  }

  getForEditor(_caller: IssueCaller, issueId: string): Promise<IssueEditorDto> {
    return this.call("getForEditor", { issueId })
  }

  create(_caller: IssueCaller, request: CreateIssueRequest): Promise<IssueDto> {
    return this.call("create", { request })
  }

  update(_caller: IssueCaller, request: UpdateIssueRequest): Promise<IssueDto> {
    return this.call("update", { request })
  }

  updateContent(_caller: IssueCaller, request: UpdateIssueContentRequest): Promise<IssueDto> {
    return this.call("updateContent", { request })
  }

  setAssignees(_caller: IssueCaller, request: SetAssigneesRequest): Promise<readonly string[]> {
    return this.call("setAssignees", { request })
  }

  setStatus(_caller: IssueCaller, request: SetStatusRequest): Promise<IssueDto> {
    return this.call("setStatus", { request })
  }

  linkDocument(_caller: IssueCaller, request: LinkDocumentRequest): Promise<void> {
    return this.call("linkDocument", { request })
  }

  unlinkDocument(_caller: IssueCaller, request: LinkDocumentRequest): Promise<boolean> {
    return this.call("unlinkDocument", { request })
  }

  trash(_caller: IssueCaller, issueId: string): Promise<IssueDto> {
    return this.call("trash", { issueId })
  }

  restore(_caller: IssueCaller, issueId: string): Promise<IssueDto> {
    return this.call("restore", { issueId })
  }

  listProperties(_caller: IssueCaller): Promise<readonly IssuePropertyDto[]> {
    return this.call("listProperties", {})
  }

  createProperty(_caller: IssueCaller, request: CreateIssuePropertyRequest): Promise<IssuePropertyDto> {
    return this.call("createProperty", { request })
  }

  updateProperty(_caller: IssueCaller, request: UpdateIssuePropertyRequest): Promise<IssuePropertyDto> {
    return this.call("updateProperty", { request })
  }

  deleteProperty(_caller: IssueCaller, request: DeleteIssuePropertyRequest): Promise<void> {
    return this.call("deleteProperty", { request })
  }

  listLabels(_caller: IssueCaller): Promise<readonly LabelDto[]> {
    return this.call("listLabels", {})
  }

  createLabel(_caller: IssueCaller, request: CreateLabelRequest): Promise<LabelDto> {
    return this.call("createLabel", { request })
  }

  updateLabel(_caller: IssueCaller, request: UpdateLabelRequest): Promise<LabelDto> {
    return this.call("updateLabel", { request })
  }

  deleteLabel(_caller: IssueCaller, request: DeleteLabelRequest): Promise<LabelDto> {
    return this.call("deleteLabel", { request })
  }
}
