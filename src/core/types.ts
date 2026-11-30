// 互动故事工程的核心数据模型。
// 设计原则：一切逻辑都是声明式数据（条件 AST + 效果列表），不存在任何可执行脚本。

export type ItemId = string;
export type FlagId = string;
export type SceneId = string;
export type ChoiceId = string;

/** 物品声明：整数数量，带显式上限 */
export interface ItemDef {
  id: ItemId;
  name: string;
  /** 声明式整数上限，必须为正整数；运行时数量恒满足 0 <= n <= max */
  max: number;
  /**
   * 作者标记的稀有剧情物品。合成计划排序时优先保住它：
   * 稀有消耗按计划各步中“实际被当作原料使用”的次数累计，而非只看末尾数量差。
   * 缺省视为 false（兼容旧工程）。
   */
  rare?: boolean;
}

/** 布尔标记声明 */
export interface FlagDef {
  id: FlagId;
  name: string;
}

/**
 * 条件 AST —— 仅允许三种原子与三种组合：
 *  - flag：布尔标记为真
 *  - cmp ：物品数量与整数常量比较
 *  - and / or / not：与或非
 * 不含变量引用、函数调用或任何脚本。
 */
export type Condition =
  | { kind: 'flag'; flag: FlagId }
  | { kind: 'cmp'; item: ItemId; op: CompareOp; value: number }
  | { kind: 'and'; children: Condition[] }
  | { kind: 'or'; children: Condition[] }
  | { kind: 'not'; child: Condition };

export type CompareOp = '>=' | '<=' | '==' | '>' | '<';

/** 单次物品增减操作；同一物品可出现多次，应用前先合计 */
export interface ItemOp {
  item: ItemId;
  delta: number;
}

/** 选择的效果：物品增减 + 标记置真/置假，全部声明式 */
export interface Effect {
  itemOps: ItemOp[];
  setFlags: FlagId[];
  clearFlags: FlagId[];
}

export interface Choice {
  id: ChoiceId;
  text: string;
  /** null 表示无条件选项 */
  condition: Condition | null;
  effects: Effect;
  target: SceneId;
}

/**
 * 修理台配方（有界物品合成）：
 *  - ingredients：整数原料（执行前背包必须备足，按步扣减）
 *  - outputs：整数产物（该步完成后才进入背包，供后续步骤使用）
 *  - instruction：作者写给玩家的操作说明
 *  - order：配方号，作者给定的裁决序号（数字越小优先级越高），用于同指标下的稳定裁决
 * 同一产物可以存在多条配方（不同配方消耗不同剧情资源）。
 */
export interface Recipe {
  id: string;
  /** 配方号：作者维护的裁决序号，排序指标全部相同时按它裁决 */
  order: number;
  /** 操作说明，逐步预览时原样展示给玩家 */
  instruction: string;
  ingredients: ItemOp[];
  outputs: ItemOp[];
}

export interface Scene {
  id: SceneId;
  title: string;
  text: string;
  x: number;
  y: number;
  /** 结局场景：不再提供任何可执行选择 */
  ending: boolean;
  choices: Choice[];
}

export interface StoryProject {
  format: 'branchwork-story/v1';
  id: string;
  title: string;
  author: string;
  createdAt: string;
  updatedAt: string;
  startSceneId: SceneId | null;
  items: ItemDef[];
  flags: FlagDef[];
  /** 修理台配方集合；同一产物允许多条配方，按 order/策略裁决 */
  recipes: Recipe[];
  initialInventory: Record<ItemId, number>;
  initialFlags: FlagId[];
  scenes: Scene[];
}

/** 完整玩家状态：当前场景 + 布尔标记集合 + 各物品数量 */
export interface StoryState {
  sceneId: SceneId;
  flags: FlagId[];
  inventory: Record<ItemId, number>;
}

/** 发布快照：不可变，草稿再怎么改都不影响已发布作品 */
export interface StorySnapshot {
  format: 'branchwork-snapshot/v1';
  snapshotId: string;
  projectId: string;
  title: string;
  publishedAt: string;
  version: number;
  /** 对工程内容计算的哈希，存档据此绑定快照 */
  contentHash: string;
  project: StoryProject;
}

/** 玩家走的一步（用于回放与存档历史） */
export interface PlayStep {
  sceneId: SceneId;
  choiceId: ChoiceId;
  choiceText: string;
  /** 在旧状态下求值的条件 */
  conditionText: string | null;
  conditionPassed: boolean;
  /** 实际生效的效果摘要 */
  effectTexts: string[];
  nextSceneId: SceneId;
}

/** 存档：绑定作品快照 + 完整玩家状态 */
export interface SaveSlot {
  format: 'branchwork-save/v1';
  saveId: string;
  snapshotId: string;
  projectId: string;
  contentHash: string;
  storyTitle: string;
  label: string;
  savedAt: string;
  state: StoryState;
  history: PlayStep[];
  /** 已确认提交的合成记录（含计划与配方快照），用于回看与撤销裁决 */
  craftRecords?: CraftRecord[];
}

/** 验证搜索产出的路线一步 */
export interface RouteStep {
  sceneId: SceneId;
  choiceId: ChoiceId;
  choiceText: string;
  conditionText: string | null;
  effectTexts: string[];
  nextSceneId: SceneId;
}

export type SearchAlgorithm = 'BFS' | 'IDDFS';

export interface SearchStats {
  algorithm: SearchAlgorithm;
  /** 累计展开的状态数 */
  expanded: number;
  /** 搜索过程中同时保存的峰值状态数 */
  peakStored: number;
  /** 去重后见过的完整状态数 */
  visitedStates: number;
  depthReached: number;
  budget: number;
  budgetUsed: number;
  /** 因预算耗尽而提前停止 */
  truncated: boolean;
  /** IDDFS 每个深度限制轮次的展开数（展示重复走浅层的代价）；BFS 为空 */
  depthRounds: number[];
}

export interface SearchResult {
  reachable: boolean;
  truncated: boolean;
  depth: number | null;
  route: RouteStep[] | null;
  stats: SearchStats;
  message: string;
}

export interface ValidationIssue {
  level: 'error' | 'warning';
  code: string;
  message: string;
  sceneId?: SceneId;
  choiceId?: ChoiceId;
}

// ---------- 修理台合成（有界物品配方） ----------

/** 计划排序策略：优先少动作，或优先保住稀有物品 */
export type CraftStrategy = 'fewer-steps' | 'preserve-rare';

/** 合成计划中的一步：在执行前背包上核对原料，完成后产物才进入背包 */
export interface CraftStep {
  index: number;
  recipeId: string;
  /** 配方号快照，用于界面展示与裁决溯源 */
  recipeOrder: number;
  instruction: string;
  /** 本步实际扣减的原料（同物品合计后的净值） */
  ingredients: ItemOp[];
  /** 本步产出的物品（同物品合计后的净值） */
  outputs: ItemOp[];
  /** 执行该步之前的完整背包（玩家可回看每步背包） */
  beforeInventory: Record<ItemId, number>;
  /** 该步成功完成后的完整背包 */
  afterInventory: Record<ItemId, number>;
  /** 本步中实际被当作原料使用的稀有物品次数（按使用次数计，不按末尾差值） */
  rareUsed: Record<ItemId, number>;
}

/** 一条完整、逐步合法的合成计划 */
export interface CraftPlan {
  steps: CraftStep[];
  targetItem: ItemId;
  targetQuantity: number;
  strategy: CraftStrategy;
  /** 动作数（步数） */
  actionCount: number;
  /** 全计划稀有物品被实际用作原料的总次数（逐布累计，含中间步骤） */
  rareUsageTotal: number;
  /** 逐物品稀有使用次数明细 */
  rareUsageByItem: Record<ItemId, number>;
  /** 计划起点背包（生成计划时的当前背包快照） */
  startInventory: Record<ItemId, number>;
  /** 计划终点背包 */
  endInventory: Record<ItemId, number>;
  /** 相对起点背包，净减少的剧情物品（确认前让玩家知道会丢掉什么） */
  consumedItems: { item: ItemId; amount: number }[];
  /** 用到的配方 id 顺序，便于去重与展示 */
  recipePath: string[];
}

/** 计划生成结果；预算耗尽且未找到时只报未完成，绝不伪称无配方 */
export interface CraftPlanResult {
  ok: boolean;
  plan: CraftPlan | null;
  /** 候选计划（不同配方路径），供玩家对比 1 步耗徽章 / 2 步保徽章等方案 */
  alternatives: CraftPlan[];
  truncated: boolean;
  message: string;
  stats: {
    expanded: number;
    visitedStates: number;
    peakStored: number;
    budget: number;
    budgetUsed: number;
  };
}

/**
 * 已提交合成的存档记录：保存计划及配方快照。
 * recipeSnapshots 冻结提交时的配方内容，草稿/快照变化后仍可回看当时的真实操作。
 */
export interface CraftRecord {
  format: 'branchwork-craft/v1';
  recordId: string;
  createdAt: string;
  targetItem: ItemId;
  targetQuantity: number;
  strategy: CraftStrategy;
  plan: CraftPlan;
  /** 提交时的配方快照（按 recipeId 索引） */
  recipeSnapshots: Record<string, Recipe>;
  /** 提交前的完整背包，供撤销恢复 */
  inventoryBefore: Record<ItemId, number>;
  /** 提交后的完整背包 */
  inventoryAfter: Record<ItemId, number>;
  /** 撤销是否被后续剧情依赖阻止（评估时计算，不持久化决策） */
}

/** 撤销评估结果 */
export interface UndoVerdict {
  canUndo: boolean;
  /** 阻止撤销的后续剧情依赖说明（场景条件/标记等） */
  blockers: string[];
}
