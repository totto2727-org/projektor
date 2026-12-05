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

import { cryptoOperation, effectOperation, operation } from './domain-bindings.ts'

export const collaborationOperations = fieldsInOrder([
  effectOperation('apiRegisterAgent', 'write', agents.registerAgent),
  effectOperation('apiStartWork', 'write', agents.startWork),
  operation('apiHeartbeatAgent', 'write', agents.heartbeatAgent),
  operation('apiEndAgent', 'write', agents.endAgent),
  cryptoOperation('apiFinishWork', 'write', agents.finishWork),
  effectOperation('apiListActiveAgents', 'read', agents.listActiveAgents),
  effectOperation('apiPostMessage', 'write', messages.postMessage),
  operation('apiListMessages', 'read', messages.listMessages),
  effectOperation('apiGetCodeHeatmap', 'read', heatmap.getCodeHeatmap),
  effectOperation('apiListComments', 'read', comments.listComments),
  cryptoOperation('apiAddComment', 'write', comments.addComment),
  operation('apiUpdateComment', 'write', comments.updateComment),
  operation('apiDeleteComment', 'write', comments.deleteComment),
  effectOperation('apiListCustomFieldDefs', 'read', fields.listCustomFieldDefs),
  cryptoOperation('apiCreateCustomFieldDef', 'write', fields.createCustomFieldDef),
  operation('apiUpdateCustomFieldDef', 'write', fields.updateCustomFieldDef),
  operation('apiDeleteCustomFieldDef', 'write', fields.deleteCustomFieldDef),
  effectOperation('apiListFeedback', 'read', feedback.listFeedback),
  operation('apiUpdateFeedbackStatus', 'write', feedback.updateFeedbackStatus),
  effectOperation('apiConvertFeedbackToIssue', 'write', feedback.convertFeedbackToIssue),
  operation('apiBulkMarkReviewed', 'write', feedback.bulkMarkReviewed),
  effectOperation('apiBulkConvertToIssue', 'write', feedback.bulkConvertToIssue),
  effectOperation('apiGetFeedbackSummary', 'read', feedback.getFeedbackSummary),
  effectOperation('apiCreateFeedbackSource', 'write', sources.createFeedbackSource),
  effectOperation('apiListFeedbackSources', 'read', sources.listFeedbackSources),
  effectOperation('apiGetFeedbackSource', 'read', sources.getFeedbackSource),
  operation('apiUpdateFeedbackSource', 'write', sources.updateFeedbackSource),
  effectOperation('apiRotateFeedbackSourceToken', 'write', sources.rotateFeedbackSourceToken),
  operation('apiRevokeFeedbackSource', 'write', sources.revokeFeedbackSource),
  effectOperation('apiClaimFiles', 'write', claims.claimFiles),
  operation('apiReleaseFiles', 'write', claims.releaseFiles),
  effectOperation('apiListFileClaims', 'read', claims.listFileClaims),
  effectOperation('apiListAttachments', 'read', files.listAttachments),
  cryptoOperation('apiCreateLinkAttachment', 'write', files.createLinkAttachment),
  effectOperation('apiGetAttachment', 'read', files.getAttachment),
  operation('apiDeleteAttachment', 'write', files.deleteAttachment),
  operation('apiSetAttachmentReviewStatus', 'write', files.setAttachmentReviewStatus),
  effectOperation('apiGetFlowMetrics', 'read', metrics.getFlowMetrics),
  effectOperation('apiListGroups', 'read', groups.listGroups),
  effectOperation('apiGetGroup', 'read', groups.getGroup),
  effectOperation('apiListMemberGroups', 'read', groups.listMemberGroups),
  cryptoOperation('apiCreateGroup', 'write', groups.createGroup),
  operation('apiUpdateGroup', 'write', groups.updateGroup),
  operation('apiDeleteGroup', 'write', groups.deleteGroup),
  operation('apiAddGroupMember', 'write', groups.addGroupMember),
  operation('apiRemoveGroupMember', 'write', groups.removeGroupMember),
  operation('apiSetGroupGrant', 'write', groups.setGroupGrant),
  operation('apiRemoveGroupGrant', 'write', groups.removeGroupGrant),
  effectOperation('apiClaimIssue', 'write', leases.claimIssue),
  operation('apiReleaseIssue', 'write', leases.releaseIssue),
  effectOperation('apiListIssueLeases', 'read', leases.listIssueLeases),
  cryptoOperation('apiCreateLink', 'write', links.createLink),
  operation('apiDeleteLink', 'write', links.deleteLink),
  effectOperation('apiListLinksForIssue', 'read', links.listLinksForIssue),
])
