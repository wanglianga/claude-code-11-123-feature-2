// 修理台合成核心：有界物品配方、多步计划搜索与原子提交。
// 规则要点：
//  - 每步按“执行前背包”核对原料，产物在该步完成后才进入背包、供后一步使用；
//  - 任一步使物品数量越过 [0, 上限] 的计划不合法，搜索时直接剪枝；
//  - 循环配方按完整背包去重，不会无限展开；预算耗尽只报“未完成”，绝不伪称无配方；
//  - 稀有消耗按各步“实际用作原料”的次数逐布累计，不以末尾数量差掩盖中间消耗；
//  - 确认时先核对当前背包与计划起点是否一致，再整条重放，全部通过才原子提交，不执行半条。

import { isConditionMet, conditionToText, collectRefs, type ConditionContext } from './condition';
import { buildContext } from './engine';
import { uid } from './hash';
import type {
  CraftPlan,
  CraftPlanResult,
  CraftRecord,
  CraftStep,
  CraftStrategy,
  ItemDef,
  ItemId,
  ItemOp,
  Recipe,
  StoryProject,
  StoryState,
  UndoVerdict,
} from './types';

export class CraftError extends Error {}

const DEFAULT_CRAFT_BUDGET = 5000;

function itemDefMap(project: StoryProject): Map<ItemId, ItemDef> {
  return new Map(project.items.map((i) => [i.id, i]));
}

/** 完整背包序列化键：任何一个物品数量不同都视为不同状态（循环配方据此去重） */
export function inventoryKey(inventory: Record<ItemId, number>): string {
  return Object.keys(inventory)
    .sort()
    .map((k) => `${k}=${inventory[k]}`)
    .join(',');
}

function mergePositive(ops: ItemOp[], defs: Map<ItemId, ItemDef>, label: string): Map<ItemId, number> {
  const merged = new Map<ItemId, number>();
  for (const op of ops) {
    const def = defs.get(op.item);
    if (!def) throw new CraftError(`${label}引用了未声明物品：${op.item}`);
    if (!Number.isInteger(op.delta) || op.delta <= 0) {
      throw new CraftError(`${label}「${def.name}」的数量必须是正整数（当前：${op.delta}）`);
    }
    merged.set(op.item, (merged.get(op.item) ?? 0) + op.delta);
  }
  return merged;
}

export interface AppliedRecipe {
  inventory: Record<ItemId, number>;
  ingredients: ItemOp[];
  outputs: ItemOp[];
  /** 本步实际被当作原料使用的稀有物品次数 */
  rareUsed: Record<ItemId, number>;
}

/**
 * 在给定背包上尝试执行一条配方。
 * 严格顺序：核对原料（执行前背包）→ 扣减 → 加入产物并核对上限。
 * 任何一项不满足都抛 CraftError，传入的背包不会被修改。
 */
export function applyRecipeStep(
  project: StoryProject,
  inventory: Record<ItemId, number>,
  recipe: Recipe,
): AppliedRecipe {
  const defs = itemDefMap(project);
  const need = mergePositive(recipe.ingredients, defs, '配方原料');
  const gain = mergePositive(recipe.outputs, defs, '配方产物');

  // 1. 执行前背包必须备足全部原料
  for (const [itemId, amount] of need) {
    const have = inventory[itemId] ?? 0;
    if (have < amount) {
      throw new CraftError(`原料不足：「${defs.get(itemId)!.name}」需要 ${amount}，当前只有 ${have}`);
    }
  }

  const next: Record<ItemId, number> = { ...inventory };

  // 2. 扣减原料（已保证不会低于 0）
  for (const [itemId, amount] of need) {
    next[itemId] = (next[itemId] ?? 0) - amount;
  }

  // 3. 产物在该步完成后才进入背包，且不得越过物品上限
  for (const [itemId, amount] of gain) {
    const def = defs.get(itemId)!;
    const value = (next[itemId] ?? 0) + amount;
    if (value > def.max) {
      throw new CraftError(`产物将使「${def.name}」变为 ${value}，超过上限 ${def.max}`);
    }
    next[itemId] = value;
  }

  // 稀有消耗按“实际用作原料”的次数计，与末尾数量差无关
  const rareUsed: Record<ItemId, number> = {};
  for (const [itemId, amount] of need) {
    if (defs.get(itemId)?.rare) rareUsed[itemId] = amount;
  }

  return {
    inventory: next,
    ingredients: [...need.entries()].map(([item, delta]) => ({ item, delta })),
    outputs: [...gain.entries()].map(([item, delta]) => ({ item, delta })),
    rareUsed,
  };
}

function recipeMap(project: StoryProject): Map<string, Recipe> {
  return new Map((project.recipes ?? []).map((r) => [r.id, r]));
}

interface SearchNode {
  inv: Record<ItemId, number>;
  path: string[];
}

/** 根据配方路径重放出完整计划（含每步执行前/后的背包快照） */
function buildPlanFromPath(
  project: StoryProject,
  startInventory: Record<ItemId, number>,
  path: string[],
  targetItem: ItemId,
  targetQuantity: number,
  strategy: CraftStrategy,
): CraftPlan {
  const recipes = recipeMap(project);
  const steps: CraftStep[] = [];
  let inv = { ...startInventory };
  const rareByItem: Record<ItemId, number> = {};
  let rareTotal = 0;

  path.forEach((recipeId, index) => {
    const recipe = recipes.get(recipeId);
    if (!recipe) throw new CraftError(`计划引用了不存在的配方：${recipeId}`);
    const before = { ...inv };
    const applied = applyRecipeStep(project, inv, recipe);
    inv = applied.inventory;
    for (const [itemId, amount] of Object.entries(applied.rareUsed)) {
      rareByItem[itemId] = (rareByItem[itemId] ?? 0) + amount;
      rareTotal += amount;
    }
    steps.push({
      index,
      recipeId,
      recipeOrder: recipe.order,
      instruction: recipe.instruction,
      ingredients: applied.ingredients,
      outputs: applied.outputs,
      beforeInventory: before,
      afterInventory: { ...inv },
      rareUsed: applied.rareUsed,
    });
  });

  const consumedItems: CraftPlan['consumedItems'] = [];
  for (const item of project.items) {
    const start = startInventory[item.id] ?? 0;
    const end = inv[item.id] ?? 0;
    if (end < start) consumedItems.push({ item: item.id, amount: start - end });
  }

  return {
    steps,
    targetItem,
    targetQuantity,
    strategy,
    actionCount: steps.length,
    rareUsageTotal: rareTotal,
    rareUsageByItem: rareByItem,
    startInventory: { ...startInventory },
    endInventory: { ...inv },
    consumedItems,
    recipePath: [...path],
  };
}

/** 排序裁决：主指标按策略，另一指标次之，配方号序列与配方 id 兜底保证确定性 */
function comparePlans(a: CraftPlan, b: CraftPlan): number {
  const orderSeq = (p: CraftPlan) => p.steps.map((s) => s.recipeOrder);
  const lexCompare = (xs: number[], ys: number[]): number => {
    const n = Math.min(xs.length, ys.length);
    for (let i = 0; i < n; i += 1) {
      if (xs[i] !== ys[i]) return xs[i] - ys[i];
    }
    return xs.length - ys.length;
  };
  let primary: number;
  let secondary: number;
  if (a.strategy === 'fewer-steps') {
    primary = a.actionCount - b.actionCount;
    secondary = a.rareUsageTotal - b.rareUsageTotal;
  } else {
    primary = a.rareUsageTotal - b.rareUsageTotal;
    secondary = a.actionCount - b.actionCount;
  }
  if (primary !== 0) return primary;
  if (secondary !== 0) return secondary;
  const byOrder = lexCompare(orderSeq(a), orderSeq(b));
  if (byOrder !== 0) return byOrder;
  const pa = a.recipePath.join('|');
  const pb = b.recipePath.join('|');
  return pa < pb ? -1 : pa > pb ? 1 : 0;
}

/**
 * 从当前背包出发，搜索达到目标数量的完整合成计划。
 * BFS + 完整背包去重：天然先得到短计划，且循环配方不会死循环。
 * 预算耗尽仍未找到时 truncated=true，只报“搜索未完成”，不伪称无配方。
 */
export function buildCraftPlan(
  project: StoryProject,
  startInventory: Record<ItemId, number>,
  targetItem: ItemId,
  targetQuantity: number,
  strategy: CraftStrategy = 'fewer-steps',
  budget: number = DEFAULT_CRAFT_BUDGET,
): CraftPlanResult {
  const stats = { expanded: 0, visitedStates: 0, peakStored: 0, budget, budgetUsed: 0 };
  const defs = itemDefMap(project);
  if (!defs.has(targetItem)) {
    return {
      ok: false, plan: null, alternatives: [], truncated: false,
      stats, message: `目标物品未声明：${targetItem}`,
    };
  }
  if (!Number.isInteger(targetQuantity) || targetQuantity <= 0) {
    return {
      ok: false, plan: null, alternatives: [], truncated: false,
      stats, message: '目标数量必须是正整数',
    };
  }

  const start = { ...startInventory };
  const reached = (inv: Record<ItemId, number>) => (inv[targetItem] ?? 0) >= targetQuantity;

  // 背包已满足目标：0 步计划
  if (reached(start)) {
    const zero = buildPlanFromPath(project, start, [], targetItem, targetQuantity, strategy);
    stats.visitedStates = 1;
    stats.peakStored = 1;
    return {
      ok: true, plan: zero, alternatives: [zero], truncated: false, stats,
      message: '当前背包已满足目标数量，无需合成（0 步）',
    };
  }

  const visited = new Set<string>([inventoryKey(start)]);
  const queue: SearchNode[] = [{ inv: start, path: [] }];
  const winningPaths: string[][] = [];
  let truncated = false;

  while (queue.length > 0) {
    stats.peakStored = Math.max(stats.peakStored, visited.size);
    const node = queue.shift()!;
    stats.expanded += 1;
    stats.budgetUsed = stats.expanded;
    if (stats.expanded >= budget) {
      truncated = true;
      break;
    }

    for (const recipe of project.recipes ?? []) {
      let applied: AppliedRecipe;
      try {
        applied = applyRecipeStep(project, node.inv, recipe);
      } catch {
        // 原料不足或越过上限的配方在该状态下封死，剪枝
        continue;
      }
      const nextPath = [...node.path, recipe.id];
      if (reached(applied.inventory)) {
        winningPaths.push(nextPath);
        continue;
      }
      const key = inventoryKey(applied.inventory);
      // 循环配方按完整背包去重：回到见过的背包不再展开
      if (!visited.has(key)) {
        visited.add(key);
        queue.push({ inv: applied.inventory, path: nextPath });
      }
    }
  }

  stats.visitedStates = visited.size;

  if (winningPaths.length === 0) {
    if (truncated) {
      return {
        ok: false, plan: null, alternatives: [], truncated: true, stats,
        message: `展开预算 ${budget} 已耗尽，搜索未完成：暂未找到可行配方，但不能据此断言不存在配方，可增大预算后重试`,
      };
    }
    return {
      ok: false, plan: null, alternatives: [], truncated: false, stats,
      message: '有限背包状态已全部查完，没有任何配方组合能从当前背包达到目标数量',
    };
  }

  // 每条获胜路径都是真正逐步计算出来的计划，绝不输出未经计算的建议
  const plans = winningPaths.map((path) =>
    buildPlanFromPath(project, start, path, targetItem, targetQuantity, strategy),
  );
  plans.sort(comparePlans);
  const [best, ...rest] = plans;
  return {
    ok: true,
    plan: best,
    alternatives: [best, ...rest].slice(0, 20),
    truncated: false,
    stats,
    message: `找到 ${plans.length} 条可行计划，已按「${strategy === 'fewer-steps' ? '优先少动作' : '优先保稀有'}」裁决`,
  };
}

/** 两条计划的对比摘要（供 UI 展示“1 步耗徽章 vs 2 步保徽章”这类差别） */
export function planSummary(project: StoryProject, plan: CraftPlan): string {
  const defs = itemDefMap(project);
  const rare = Object.entries(plan.rareUsageByItem)
    .filter(([, n]) => n > 0)
    .map(([id, n]) => `${defs.get(id)?.name ?? id}×${n}`)
    .join('、');
  return `${plan.actionCount} 步` + (rare ? ` · 耗稀有 ${rare}` : ' · 不耗稀有');
}

/**
 * 确认提交：先核对当前背包仍是计划起点（后台剧情消耗过原料则要求重算），
 * 再从当前背包整条重放，全部步骤合法才返回最终背包；任何失败都抛错且不产生部分修改。
 */
export function commitCraftPlan(
  project: StoryProject,
  currentInventory: Record<ItemId, number>,
  plan: CraftPlan,
): Record<ItemId, number> {
  if (inventoryKey(currentInventory) !== inventoryKey(plan.startInventory)) {
    throw new CraftError('背包在计划生成后发生过变化（剧情可能已消耗原料），请重新生成计划后再确认，本次不执行半条');
  }
  // 整条重放校验：任一步失败都会抛错，调用方拿不到部分结果
  let inv = { ...currentInventory };
  const recipes = recipeMap(project);
  for (const step of plan.steps) {
    const recipe = recipes.get(step.recipeId);
    if (!recipe) throw new CraftError(`配方已被作者删除或改动：${step.recipeId}，请重新生成计划`);
    inv = applyRecipeStep(project, inv, recipe).inventory;
  }
  if (inventoryKey(inv) !== inventoryKey(plan.endInventory)) {
    throw new CraftError('重放结果与计划终点背包不一致，配方可能已被修改，请重新生成计划');
  }
  return inv;
}

/** 生成一条可持久化的合成记录（冻结计划与配方快照、提交前后背包） */
export function createCraftRecord(
  project: StoryProject,
  plan: CraftPlan,
  inventoryBefore: Record<ItemId, number>,
  inventoryAfter: Record<ItemId, number>,
  nowIso: string,
): CraftRecord {
  const snapshots: Record<string, Recipe> = {};
  for (const step of plan.steps) {
    const recipe = (project.recipes ?? []).find((r) => r.id === step.recipeId);
    if (recipe) snapshots[recipe.id] = structuredClone(recipe);
  }
  return {
    format: 'branchwork-craft/v1',
    recordId: uid('craft'),
    createdAt: nowIso,
    targetItem: plan.targetItem,
    targetQuantity: plan.targetQuantity,
    strategy: plan.strategy,
    plan: structuredClone(plan),
    recipeSnapshots: snapshots,
    inventoryBefore: structuredClone(inventoryBefore),
    inventoryAfter: structuredClone(inventoryAfter),
  };
}

export interface GateHint {
  sceneId: string;
  choiceId: string;
  sceneTitle: string;
  choiceText: string;
  conditionText: string;
}

/**
 * 故事后续门槛提示：找出所有引用物品的选项条件，比较计划前后真假变化。
 * 合成确认后玩家状态背包即刻更新，这些条件会按新背包立即重新求值。
 */
export function previewGateHints(
  project: StoryProject,
  state: StoryState,
  plan: CraftPlan,
): { opened: GateHint[]; closed: GateHint[] } {
  const ctx: ConditionContext = buildContext(project);
  const beforeState: StoryState = { ...state, inventory: { ...plan.startInventory } };
  const afterState: StoryState = { ...state, inventory: { ...plan.endInventory } };
  const opened: GateHint[] = [];
  const closed: GateHint[] = [];

  for (const scene of project.scenes) {
    for (const choice of scene.choices) {
      if (!choice.condition) continue;
      if (collectRefs(choice.condition).items.size === 0) continue;
      const was = isConditionMet(choice.condition, beforeState, ctx);
      const now = isConditionMet(choice.condition, afterState, ctx);
      if (was === now) continue;
      const hint: GateHint = {
        sceneId: scene.id,
        choiceId: choice.id,
        sceneTitle: scene.title || scene.id,
        choiceText: choice.text,
        conditionText: conditionToText(choice.condition),
      };
      if (now) opened.push(hint);
      else closed.push(hint);
    }
  }
  return { opened, closed };
}

/**
 * 撤销裁决：仅当不存在后续剧情依赖时才允许恢复原背包。
 * 1) 回退计算必须仍落在 [0, 上限]（产物若已在剧情中消耗则无法回退）；
 * 2) 当前为真、回退后变假的物品条件视为后续剧情依赖，阻止撤销。
 */
export function assessUndo(
  project: StoryProject,
  currentState: StoryState,
  record: CraftRecord,
): UndoVerdict {
  const blockers: string[] = [];
  const restored: Record<ItemId, number> = { ...currentState.inventory };

  for (const item of project.items) {
    const before = record.inventoryBefore[item.id] ?? 0;
    const after = record.inventoryAfter[item.id] ?? 0;
    const value = (currentState.inventory[item.id] ?? 0) + (before - after);
    if (value < 0) {
      blockers.push(`「${item.name}」的合成产物已在后续剧情中消耗，无法回退到合成前背包`);
      continue;
    }
    if (value > item.max) {
      blockers.push(`回退会使「${item.name}」变为 ${value}，超过上限 ${item.max}`);
      continue;
    }
    restored[item.id] = value;
  }

  const ctx: ConditionContext = buildContext(project);
  const restoredState: StoryState = { ...currentState, inventory: restored };
  for (const scene of project.scenes) {
    for (const choice of scene.choices) {
      if (!choice.condition) continue;
      if (collectRefs(choice.condition).items.size === 0) continue;
      const now = isConditionMet(choice.condition, currentState, ctx);
      const afterUndo = isConditionMet(choice.condition, restoredState, ctx);
      if (now && !afterUndo) {
        blockers.push(
          `撤销将使「${scene.title || scene.id}」的选项「${choice.text}」条件失效（${conditionToText(choice.condition)}），存在后续剧情依赖`,
        );
      }
    }
  }
  return { canUndo: blockers.length === 0, blockers };
}

/** 同名物品显示：重名时附上 id 简写，避免稀有物与普通物同名时玩家认错 */
export function displayNameMap(project: StoryProject): Map<ItemId, string> {
  const nameCount = new Map<string, number>();
  for (const item of project.items) nameCount.set(item.name, (nameCount.get(item.name) ?? 0) + 1);
  const map = new Map<ItemId, string>();
  for (const item of project.items) {
    map.set(
      item.id,
      (nameCount.get(item.name) ?? 0) > 1 ? `${item.name}（#${item.id.slice(-4)}）` : item.name,
    );
  }
  return map;
}

export function itemDisplayName(project: StoryProject, itemId: ItemId): string {
  return displayNameMap(project).get(itemId) ?? itemId;
}
