/**
 * DSH 插件宿主与 8090 界面宿主共用的本地服务。
 *
 * 只负责“同一份数据、同一套权限”：偏好（白名单/权限预设）、工作区注册表、
 * Always allow 规则、资料库、技能目录、时策文件、任务/交付物/改动集。
 * 不复制界面宿主里的 HTTP、插件市场、MCP、飞书等进程级服务。
 */

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createPreferencesStore } from "../src/server/preferences.ts";
import { createWorkspaceStore } from "../src/server/workspaces.ts";
import { createApprovalRuleStore, defaultApprovalRulesPath } from "../src/tool/approval-rules.ts";
import { createLibraryStore } from "../src/library/attachment-store.ts";
import { createJobService, defaultJobsPath } from "../src/server/job-service.ts";
import { createDeliverableStore, defaultDeliverablesPath } from "../src/server/deliverable-store.ts";
import { createChangeTracker, defaultChangesPath } from "../src/server/change-tracker.ts";
import { createTrajectoryStore } from "../src/server/trajectory-store.ts";

export function createLocalHostOptions(input) {
  const repoRoot = input.repoRoot;
  const workspaceDirectory = input.workspaceDirectory;
  const now = input.now ?? new Date().toISOString();
  const uiStateDirectory = join(repoRoot, "ui_state");
  const libraryDirectory = join(repoRoot, "library");
  const skillsDirectory = join(repoRoot, "skills");
  const shiceDirectory = join(repoRoot, "shice");
  for (const directory of [uiStateDirectory, libraryDirectory, skillsDirectory, shiceDirectory]) {
    mkdirSync(directory, { recursive: true });
  }
  return {
    preferences: createPreferencesStore(join(uiStateDirectory, "preferences.json"), {
      characterDirectory: join(uiStateDirectory, "character-preferences"),
    }),
    workspaces: createWorkspaceStore(join(uiStateDirectory, "workspaces.json"), workspaceDirectory, now),
    approvalRules: createApprovalRuleStore(defaultApprovalRulesPath(uiStateDirectory)),
    approvalAuditPath: join(uiStateDirectory, "approvals", "audit.jsonl"),
    library: createLibraryStore(libraryDirectory),
    jobs: createJobService(defaultJobsPath(uiStateDirectory)),
    deliverables: createDeliverableStore(defaultDeliverablesPath(uiStateDirectory)),
    changes: createChangeTracker(defaultChangesPath(uiStateDirectory)),
    trajectoryStore: createTrajectoryStore(),
    skillsDirectory,
    schedulerFilePath: join(shiceDirectory, "tasks.json"),
  };
}
