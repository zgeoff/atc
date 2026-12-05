import { RESOLVE_AGENT_HOME_SCRIPT } from '../auth/read-host-agent-home';
import { READ_PROJECT_SETTINGS_SCRIPT } from '../auth/read-project-settings-script';
import { READ_TRANSCRIPT_WINDOW_SCRIPT } from '../sessions/constants';
import {
  REMOVE_DIR_SCRIPT,
  RESOLVE_DIR_SCRIPT,
  RESOLVE_HOME_SCRIPT,
  RESOLVE_UNLINKED_DIR_SCRIPT,
} from '../sessions/create-host-dir-claims';
import {
  LIST_LOG_FILES_SCRIPT,
  OPEN_LOG_FILE_SCRIPT,
  READ_LOG_FILE_SCRIPT,
} from '../sessions/create-log-host';
import { PLACE_COPY_SCRIPT, REFRESH_COPY_SCRIPT } from '../sessions/create-published-records';
import { DIR_BYTES_SCRIPT } from '../sessions/read-host-dir-bytes';
import { LIST_SUBDIRS_SCRIPT } from '../sessions/read-host-subdirs';
import { WORKSPACE_CHECK_SCRIPT } from '../sessions/run-workspace-check';
import { CLAIM_DIR_SCRIPT } from '../workspace/claim-landing';
import { ASKPASS_SCRIPT } from '../workspace/create-git-askpass';
import { GUEST_CLONE_SCRIPT } from '../workspace/create-guest-clone';
import { EMPTY_DIR_SCRIPT } from '../workspace/empty-guest-directory';
import { VERIFY_SCRIPT } from '../workspace/verify-target-head';

export const DAEMON_GUEST_SCRIPTS = {
  ASKPASS_SCRIPT,
  CLAIM_DIR_SCRIPT,
  DIR_BYTES_SCRIPT,
  EMPTY_DIR_SCRIPT,
  GUEST_CLONE_SCRIPT,
  LIST_LOG_FILES_SCRIPT,
  LIST_SUBDIRS_SCRIPT,
  OPEN_LOG_FILE_SCRIPT,
  PLACE_COPY_SCRIPT,
  READ_LOG_FILE_SCRIPT,
  READ_PROJECT_SETTINGS_SCRIPT,
  READ_TRANSCRIPT_WINDOW_SCRIPT,
  REFRESH_COPY_SCRIPT,
  REMOVE_DIR_SCRIPT,
  RESOLVE_AGENT_HOME_SCRIPT,
  RESOLVE_DIR_SCRIPT,
  RESOLVE_HOME_SCRIPT,
  RESOLVE_UNLINKED_DIR_SCRIPT,
  VERIFY_SCRIPT,
  WORKSPACE_CHECK_SCRIPT,
};
