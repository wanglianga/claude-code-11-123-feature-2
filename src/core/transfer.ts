// 工程 JSON 的导出/导入：导出的工程能在新浏览器存储里重新打开，全程不依赖远端服务。
// 导入分两层把关：结构体检（validateProjectShape）+ 引用体检（validateProject）。

import { validateProject, validateProjectShape } from './validation';
import { uid } from './hash';
import type { CraftRecord, SaveSlot, StoryProject, StorySnapshot, StoryState } from './types';

export interface ImportOutcome {
  ok: boolean;
  project?: StoryProject;
  shapeErrors: string[];
  referenceIssues: string[];
}

/**
 * 归一化旧版本工程：合成功能上线前的工程没有 recipes 字段，
 * 统一补为空数组，避免读取侧对 undefined 迭代而崩溃。
 */
export function normalizeProject(project: StoryProject): StoryProject {
  return {
    ...project,
    recipes: Array.isArray(project.recipes) ? project.recipes : [],
  };
}

export function exportProjectFile(project: StoryProject): void {
  const blob = new Blob([JSON.stringify(project, null, 2)], {
    type: 'application/json;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const safe = project.title.replace(/[\\/:*?"<>|\s]+/g, '_') || 'story';
  a.download = `${safe}.branchwork.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/** 解析并体检导入文件；缺引用等问题原样返回，由 UI 决定是否仍允许载入修订 */
export function importProjectFromText(text: string): ImportOutcome {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return { ok: false, shapeErrors: [`JSON 解析失败：${(err as Error).message}`], referenceIssues: [] };
  }
  const shapeErrors = validateProjectShape(raw);
  if (shapeErrors.length > 0) {
    return { ok: false, shapeErrors, referenceIssues: [] };
  }
  const project = normalizeProject(raw as StoryProject);
  // 重新生成本地 id，避免与浏览器里已有草稿主键冲突；其余内容保持原样
  project.id = uid('proj');
  const issues = validateProject(project);
  const referenceIssues = issues.map((i) => `[${i.level === 'error' ? '错误' : '警告'}] ${i.message}`);
  // 结构合法即允许载入（含引用问题也可载入，方便作者在编辑器里修），错误清单同时给出
  return { ok: true, project, shapeErrors: [], referenceIssues };
}

/** 新建存档：绑定作品快照与完整玩家状态，并冻结合成记录（含计划与配方快照） */
export function createSave(
  snapshot: StorySnapshot,
  state: StoryState,
  history: SaveSlot['history'],
  label: string,
  nowIso: string,
  craftRecords: CraftRecord[] = [],
): SaveSlot {
  return {
    format: 'branchwork-save/v1',
    saveId: uid('save'),
    snapshotId: snapshot.snapshotId,
    projectId: snapshot.projectId,
    contentHash: snapshot.contentHash,
    storyTitle: snapshot.title,
    label,
    savedAt: nowIso,
    state: structuredClone(state),
    history: structuredClone(history),
    craftRecords: structuredClone(craftRecords),
  };
}

/** 读取存档前核对快照绑定：哈希不一致（改稿/错配快照）时拒绝 */
export function verifySaveBinding(save: SaveSlot, snapshot: StorySnapshot): boolean {
  return (
    save.snapshotId === snapshot.snapshotId &&
    save.projectId === snapshot.projectId &&
    save.contentHash === snapshot.contentHash
  );
}
