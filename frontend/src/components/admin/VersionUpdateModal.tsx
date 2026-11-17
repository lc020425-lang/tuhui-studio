// Compatibility barrel: update state machine, update dialog, and API endpoint center are decoupled by concern.
export {
  parseStructuredChangelog,
  renderInlineCodeTokens,
  type ParsedChangelogSection,
} from './version-update/changelogParser';
export {
  useRepoUpdateController,
  type RepoUpdateController,
} from './version-update/useRepoUpdateController';
export { VersionUpdateModal } from './version-update/VersionUpdateModalView';
export { ApiEndpointInfoModal } from './api-docs/ApiEndpointInfoModal';
export {
  API_ENDPOINT_CATEGORIES,
  API_ENDPOINT_DOCS,
  type ApiEndpointCategory,
  type ApiEndpointDoc,
} from './api-docs/apiEndpointCatalog';
