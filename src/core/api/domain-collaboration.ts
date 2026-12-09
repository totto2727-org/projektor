import * as messages from '#commands/agent-messages.ts'
import * as agents from '#commands/agents.ts'
import * as heatmap from '#commands/code-heatmap.ts'
import * as comments from '#commands/comments.ts'
import * as fields from '#commands/custom-fields.ts'
import * as sources from '#commands/feedback-sources.ts'
import * as feedback from '#commands/feedback.ts'
import * as claims from '#commands/file-claims.ts'
import * as files from '#commands/files.ts'
import * as metrics from '#commands/flow-metrics.ts'
import * as groups from '#commands/groups.ts'
import * as leases from '#commands/issue-leases.ts'
import * as links from '#commands/issue-links.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'

import { effectOperation } from './domain-bindings.ts'

export const collaborationOperations = fieldsInOrder([
  effectOperation('apiRegisterAgent', 'write', agents.registerAgent),
  effectOperation('apiStartWork', 'write', agents.startWork),
  effectOperation('apiHeartbeatAgent', 'write', agents.heartbeatAgent),
  effectOperation('apiEndAgent', 'write', agents.endAgent),
  effectOperation('apiFinishWork', 'write', agents.finishWork),
  effectOperation('apiListActiveAgents', 'read', agents.listActiveAgents),
  effectOperation('apiPostMessage', 'write', messages.postMessage),
  effectOperation('apiListMessages', 'read', messages.listMessages),
  effectOperation('apiGetCodeHeatmap', 'read', heatmap.getCodeHeatmap),
  effectOperation('apiListComments', 'read', comments.listComments),
  effectOperation('apiAddComment', 'write', comments.addComment),
  effectOperation('apiUpdateComment', 'write', comments.updateComment),
  effectOperation('apiDeleteComment', 'write', comments.deleteComment),
  effectOperation('apiListCustomFieldDefs', 'read', fields.listCustomFieldDefs),
  effectOperation('apiCreateCustomFieldDef', 'write', fields.createCustomFieldDef),
  effectOperation('apiUpdateCustomFieldDef', 'write', fields.updateCustomFieldDef),
  effectOperation('apiDeleteCustomFieldDef', 'write', fields.deleteCustomFieldDef),
  effectOperation('apiListFeedback', 'read', feedback.listFeedback),
  effectOperation('apiUpdateFeedbackStatus', 'write', feedback.updateFeedbackStatus),
  effectOperation('apiConvertFeedbackToIssue', 'write', feedback.convertFeedbackToIssue),
  effectOperation('apiBulkMarkReviewed', 'write', feedback.bulkMarkReviewed),
  effectOperation('apiBulkConvertToIssue', 'write', feedback.bulkConvertToIssue),
  effectOperation('apiGetFeedbackSummary', 'read', feedback.getFeedbackSummary),
  effectOperation('apiCreateFeedbackSource', 'write', sources.createFeedbackSource),
  effectOperation('apiListFeedbackSources', 'read', sources.listFeedbackSources),
  effectOperation('apiGetFeedbackSource', 'read', sources.getFeedbackSource),
  effectOperation('apiUpdateFeedbackSource', 'write', sources.updateFeedbackSource),
  effectOperation('apiRotateFeedbackSourceToken', 'write', sources.rotateFeedbackSourceToken),
  effectOperation('apiRevokeFeedbackSource', 'write', sources.revokeFeedbackSource),
  effectOperation('apiClaimFiles', 'write', claims.claimFiles),
  effectOperation('apiReleaseFiles', 'write', claims.releaseFiles),
  effectOperation('apiListFileClaims', 'read', claims.listFileClaims),
  effectOperation('apiListAttachments', 'read', files.listAttachments),
  effectOperation('apiCreateLinkAttachment', 'write', files.createLinkAttachment),
  effectOperation('apiGetAttachment', 'read', files.getAttachment),
  effectOperation('apiDeleteAttachment', 'write', files.deleteAttachment),
  effectOperation('apiSetAttachmentReviewStatus', 'write', files.setAttachmentReviewStatus),
  effectOperation('apiGetFlowMetrics', 'read', metrics.getFlowMetrics),
  effectOperation('apiListGroups', 'read', groups.listGroups),
  effectOperation('apiGetGroup', 'read', groups.getGroup),
  effectOperation('apiListMemberGroups', 'read', groups.listMemberGroups),
  effectOperation('apiCreateGroup', 'write', groups.createGroup),
  effectOperation('apiUpdateGroup', 'write', groups.updateGroup),
  effectOperation('apiDeleteGroup', 'write', groups.deleteGroup),
  effectOperation('apiAddGroupMember', 'write', groups.addGroupMember),
  effectOperation('apiRemoveGroupMember', 'write', groups.removeGroupMember),
  effectOperation('apiSetGroupGrant', 'write', groups.setGroupGrant),
  effectOperation('apiRemoveGroupGrant', 'write', groups.removeGroupGrant),
  effectOperation('apiClaimIssue', 'write', leases.claimIssue),
  effectOperation('apiReleaseIssue', 'write', leases.releaseIssue),
  effectOperation('apiListIssueLeases', 'read', leases.listIssueLeases),
  effectOperation('apiCreateLink', 'write', links.createLink),
  effectOperation('apiDeleteLink', 'write', links.deleteLink),
  effectOperation('apiListLinksForIssue', 'read', links.listLinksForIssue),
])
