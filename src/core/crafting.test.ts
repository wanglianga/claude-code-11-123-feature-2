import { describe, expect, it } from 'vitest';
import {
  applyRecipeStep,
  assessUndo,
  buildCraftPlan,
  commitCraftPlan,
  CraftError,
  displayNameMap,
  inventoryKey,
  previewGateHints,
} from './crafting';
import { validateProject } from './validation';
import { createSampleStory } from './sampleStory';
import type { Recipe, StoryProject, StoryState } from './types';

function sample(): StoryProject {
  return structuredClone(createSampleStory());
}

/** 构造只含物品与配方的最小工程，用于不受故事条件干扰的合成测试 */
function craftProject(
  items: { id: string; name: string; max: number; rare?: boolean }[],
  recipes: Recipe[],
  initial: Record<string, number>,
): StoryProject {
  return {
    format: 'branchwork-story/v1',
    id: 'craft-test',
    title: '合成测试',
    author: '',
    createdAt: '',
    updatedAt: '',
    startSceneId: 's1',
    items,
    flags: [],
    recipes,
    initialInventory: Object.fromEntries(items.map((i) => [i.id, initial[i.id] ?? 0])),
    initialFlags: [],
    scenes: [
      { id: 's1', title: '起点', text: '', x: 0, y: 0, ending: false, choices: [] },
    ],
  };
}

describe('修理台配方逐步应用', () => {
  it('每步按执行前背包核对原料，产物在该步完成后才进入背包', () => {
    const p = sample();
    const start = structuredClone(p.initialInventory);
    // 第一步：2 枚碎片 -> 1 枚熔片
    const fuse = p.recipes.find((r) => r.id === 'r_fuse_shard')!;
    const r1 = applyRecipeStep(p, start, fuse);
    expect(r1.inventory.fragment).toBe(1);
    expect(r1.inventory.shard).toBe(0);
    // 第二步才能用上一步的熔片制钥匙
    const keyRecipe = p.recipes.find((r) => r.id === 'r_key_fragment')!;
    const r2 = applyRecipeStep(p, r1.inventory, keyRecipe);
    expect(r2.inventory.key).toBe(1);
    expect(r2.inventory.fragment).toBe(0);
  });

  it('原料不足时拒绝且不修改传入背包', () => {
    const p = sample();
    const inv = { ...p.initialInventory, shard: 1 }; // 熔片需要 2 枚
    const snapshot = inventoryKey(inv);
    const fuse = p.recipes.find((r) => r.id === 'r_fuse_shard')!;
    expect(() => applyRecipeStep(p, inv, fuse)).toThrow(CraftError);
    expect(inventoryKey(inv)).toBe(snapshot);
  });

  it('产物会越过物品上限时拒绝（中间超上限的计划不合法）', () => {
    const p = sample();
    // fragment 上限为 1，已持有 1 枚时再熔片会变成 2
    const inv = { ...p.initialInventory, fragment: 1, shard: 2 };
    const fuse = p.recipes.find((r) => r.id === 'r_fuse_shard')!;
    expect(() => applyRecipeStep(p, inv, fuse)).toThrow(/上限/);
  });
});

describe('双方案裁决：1 步耗徽章 vs 2 步保徽章', () => {
  it('少动作策略选 1 步徽章方案，保稀有策略选 2 步碎片方案', () => {
    const p = sample();
    const start = structuredClone(p.initialInventory); // badge=1(稀有), shard=2

    const fewer = buildCraftPlan(p, start, 'key', 1, 'fewer-steps');
    expect(fewer.ok).toBe(true);
    expect(fewer.plan!.actionCount).toBe(1);
    expect(fewer.plan!.recipePath).toEqual(['r_key_badge']);
    expect(fewer.plan!.rareUsageTotal).toBe(1);
    expect(fewer.plan!.consumedItems.find((c) => c.item === 'badge')?.amount).toBe(1);

    const preserve = buildCraftPlan(p, start, 'key', 1, 'preserve-rare');
    expect(preserve.ok).toBe(true);
    expect(preserve.plan!.actionCount).toBe(2);
    expect(preserve.plan!.recipePath).toEqual(['r_fuse_shard', 'r_key_fragment']);
    expect(preserve.plan!.rareUsageTotal).toBe(0);
    expect(preserve.plan!.endInventory.badge).toBe(1); // 徽章保住了
  });

  it('两条方案都是真实逐步计算出来的计划，同时出现在候选中', () => {
    const p = sample();
    const r = buildCraftPlan(p, structuredClone(p.initialInventory), 'key', 1, 'fewer-steps');
    const paths = r.alternatives.map((plan) => plan.recipePath.join('|'));
    expect(paths).toContain('r_key_badge');
    expect(paths).toContain('r_fuse_shard|r_key_fragment');
    // 每个候选都带逐步背包快照，不是未经计算的建议
    for (const plan of r.alternatives) {
      expect(plan.steps.length).toBeGreaterThan(0);
      plan.steps.forEach((step) => {
        expect(step.beforeInventory).toBeDefined();
        expect(step.afterInventory).toBeDefined();
      });
    }
  });
});

describe('稀有消耗按实际用作原料的次数计', () => {
  it('中间步骤用过又补回的稀有物仍计次数，不被末尾数量差掩盖', () => {
    // A 为稀有；r_use 用 A 造 B，r_restore 用普通 C 补回 A，r_make 用 B 造目标 K
    const p = craftProject(
      [
        { id: 'a', name: '稀有物', max: 2, rare: true },
        { id: 'b', name: '中间物', max: 2 },
        { id: 'c', name: '普通物', max: 2 },
        { id: 'k', name: '目标', max: 2 },
      ],
      [
        { id: 'r_use', order: 1, instruction: '', ingredients: [{ item: 'a', delta: 1 }], outputs: [{ item: 'b', delta: 1 }] },
        { id: 'r_restore', order: 2, instruction: '', ingredients: [{ item: 'c', delta: 1 }], outputs: [{ item: 'a', delta: 1 }] },
        { id: 'r_make', order: 3, instruction: '', ingredients: [{ item: 'b', delta: 1 }], outputs: [{ item: 'k', delta: 1 }] },
      ],
      { a: 1, b: 0, c: 1, k: 0 },
    );
    const r = buildCraftPlan(p, p.initialInventory, 'k', 1, 'preserve-rare');
    // 三步方案：用掉 A 又补回 A，末尾 A 数量与起点相同
    const threeStep = r.alternatives.find((plan) => plan.actionCount === 3)!;
    expect(threeStep).toBeDefined();
    expect(threeStep.startInventory.a).toBe(1);
    expect(threeStep.endInventory.a).toBe(1); // 末尾差值为 0
    expect(threeStep.rareUsageTotal).toBe(1); // 但实际用作原料 1 次照样计入
    expect(threeStep.rareUsageByItem.a).toBe(1);
  });
});

describe('循环配方按完整背包去重', () => {
  it('熔片与拆分互为逆操作，搜索不会死循环且能正常判定不可达', () => {
    const p = sample();
    // 没有任何配方产出火把，目标不可达；循环配方不应阻止搜索终止
    const r = buildCraftPlan(p, structuredClone(p.initialInventory), 'torch', 2, 'fewer-steps', 5000);
    expect(r.ok).toBe(false);
    expect(r.truncated).toBe(false);
    expect(r.message).toContain('没有任何配方组合');
    expect(Number.isFinite(r.stats.visitedStates)).toBe(true);
    expect(r.stats.visitedStates).toBeGreaterThan(0);
  });

  it('先产后耗：缺料时搜索会先安排产出步骤，再在后续步骤消费该产物', () => {
    // 目标 K 需要 B；当前没有 B，但可用普通 C 先造出 B（先产），再造 K（后耗）
    const p = craftProject(
      [
        { id: 'c', name: '普通料', max: 3 },
        { id: 'b', name: '中间件', max: 2 },
        { id: 'k', name: '目标', max: 2 },
      ],
      [
        { id: 'r_make_b', order: 1, instruction: '先造中间件', ingredients: [{ item: 'c', delta: 1 }], outputs: [{ item: 'b', delta: 1 }] },
        { id: 'r_make_k', order: 2, instruction: '再用中间件造目标', ingredients: [{ item: 'b', delta: 1 }], outputs: [{ item: 'k', delta: 1 }] },
      ],
      { c: 1, b: 0, k: 0 },
    );
    const r = buildCraftPlan(p, p.initialInventory, 'k', 1, 'fewer-steps');
    expect(r.ok).toBe(true);
    expect(r.plan!.recipePath).toEqual(['r_make_b', 'r_make_k']);
    // 第一步完成前 b 仍为 0，完成后才为 1；第二步的执行前背包必须已含 b
    expect(r.plan!.steps[0].beforeInventory.b).toBe(0);
    expect(r.plan!.steps[0].afterInventory.b).toBe(1);
    expect(r.plan!.steps[1].beforeInventory.b).toBe(1);
  });

  it('所有候选计划的每一步都满足物品上限与非负约束', () => {
    const p = sample();
    const r = buildCraftPlan(p, structuredClone(p.initialInventory), 'key', 1, 'fewer-steps', 5000);
    expect(r.ok).toBe(true);
    const maxOf = (id: string) => p.items.find((i) => i.id === id)!.max;
    for (const plan of r.alternatives) {
      for (const step of plan.steps) {
        for (const item of p.items) {
          const before = step.beforeInventory[item.id] ?? 0;
          const after = step.afterInventory[item.id] ?? 0;
          expect(before).toBeGreaterThanOrEqual(0);
          expect(after).toBeGreaterThanOrEqual(0);
          expect(before).toBeLessThanOrEqual(maxOf(item.id));
          expect(after).toBeLessThanOrEqual(maxOf(item.id));
        }
      }
    }
  });

  it('预算耗尽只报未完成，绝不伪称无配方', () => {
    const p = sample();
    const r = buildCraftPlan(p, structuredClone(p.initialInventory), 'key', 1, 'fewer-steps', 1);
    expect(r.ok).toBe(false);
    expect(r.truncated).toBe(true);
    expect(r.message).toContain('预算');
    expect(r.message).not.toContain('没有任何配方组合');
  });
});

describe('计划确认的原子性', () => {
  it('背包与计划起点一致时整条重放并返回终点背包', () => {
    const p = sample();
    const r = buildCraftPlan(p, structuredClone(p.initialInventory), 'key', 1, 'fewer-steps');
    const finalInv = commitCraftPlan(p, structuredClone(p.initialInventory), r.plan!);
    expect(finalInv.key).toBe(1);
    expect(finalInv.badge).toBe(0);
    expect(inventoryKey(finalInv)).toBe(inventoryKey(r.plan!.endInventory));
  });

  it('后台剧情已消耗原料导致背包变化时拒绝提交，不执行半条', () => {
    const p = sample();
    const r = buildCraftPlan(p, structuredClone(p.initialInventory), 'key', 1, 'fewer-steps');
    const changed = { ...structuredClone(p.initialInventory), badge: 0 }; // 剧情消耗了徽章
    expect(() => commitCraftPlan(p, changed, r.plan!)).toThrow(/重新生成/);
    // 传入背包不被修改
    expect(changed.badge).toBe(0);
  });

  it('配方被作者删除后旧计划无法提交', () => {
    const p = sample();
    const r = buildCraftPlan(p, structuredClone(p.initialInventory), 'key', 1, 'fewer-steps');
    p.recipes = p.recipes.filter((x) => x.id !== 'r_key_badge');
    expect(() => commitCraftPlan(p, structuredClone(r.plan!.startInventory), r.plan!)).toThrow(CraftError);
  });

  it('背包已满足目标时给出 0 步计划', () => {
    const p = sample();
    const inv = { ...p.initialInventory, key: 1 };
    const r = buildCraftPlan(p, inv, 'key', 1);
    expect(r.ok).toBe(true);
    expect(r.plan!.actionCount).toBe(0);
  });
});

describe('撤销裁决与剧情依赖', () => {
  it('无剧情依赖时允许恢复合成前背包', () => {
    const p = craftProject(
      [
        { id: 'a', name: '原料', max: 2 },
        { id: 'k', name: '目标', max: 2 },
      ],
      [
        { id: 'r1', order: 1, instruction: '', ingredients: [{ item: 'a', delta: 1 }], outputs: [{ item: 'k', delta: 1 }] },
      ],
      { a: 1, k: 0 },
    );
    const r = buildCraftPlan(p, p.initialInventory, 'k', 1);
    const state: StoryState = { sceneId: 's1', flags: [], inventory: structuredClone(r.plan!.endInventory) };
    const record = {
      format: 'branchwork-craft/v1' as const,
      recordId: 'rec1',
      createdAt: '',
      targetItem: 'k',
      targetQuantity: 1,
      strategy: r.plan!.strategy,
      plan: r.plan!,
      recipeSnapshots: {},
      inventoryBefore: structuredClone(r.plan!.startInventory),
      inventoryAfter: structuredClone(r.plan!.endInventory),
    };
    const verdict = assessUndo(p, state, record);
    expect(verdict.canUndo).toBe(true);
    expect(verdict.blockers).toHaveLength(0);
  });

  it('合成产物开启了物品条件时，撤销被剧情依赖阻止', () => {
    const p = sample();
    const r = buildCraftPlan(p, structuredClone(p.initialInventory), 'key', 1, 'fewer-steps');
    // 玩家站在修理台，持有钥匙，储藏室选项条件 key>=1 已成立
    const state: StoryState = { sceneId: 'workshop', flags: [], inventory: structuredClone(r.plan!.endInventory) };
    const record = {
      format: 'branchwork-craft/v1' as const,
      recordId: 'rec2',
      createdAt: '',
      targetItem: 'key',
      targetQuantity: 1,
      strategy: r.plan!.strategy,
      plan: r.plan!,
      recipeSnapshots: {},
      inventoryBefore: structuredClone(r.plan!.startInventory),
      inventoryAfter: structuredClone(r.plan!.endInventory),
    };
    const verdict = assessUndo(p, state, record);
    expect(verdict.canUndo).toBe(false);
    expect(verdict.blockers.join(' ')).toContain('用钥匙打开海边储藏室的铁门');
  });

  it('产物已在后续剧情中消耗导致回退为负时阻止撤销', () => {
    const p = craftProject(
      [
        { id: 'a', name: '原料', max: 2 },
        { id: 'k', name: '目标', max: 2 },
      ],
      [
        { id: 'r1', order: 1, instruction: '', ingredients: [{ item: 'a', delta: 1 }], outputs: [{ item: 'k', delta: 1 }] },
      ],
      { a: 1, k: 0 },
    );
    const r = buildCraftPlan(p, p.initialInventory, 'k', 1);
    // 合成后剧情又把钥匙用完（k 回到 0），撤销会让 k 变成 -1
    const state: StoryState = { sceneId: 's1', flags: [], inventory: { ...structuredClone(r.plan!.endInventory), k: 0 } };
    const record = {
      format: 'branchwork-craft/v1' as const,
      recordId: 'rec3',
      createdAt: '',
      targetItem: 'k',
      targetQuantity: 1,
      strategy: r.plan!.strategy,
      plan: r.plan!,
      recipeSnapshots: {},
      inventoryBefore: structuredClone(r.plan!.startInventory),
      inventoryAfter: structuredClone(r.plan!.endInventory),
    };
    const verdict = assessUndo(p, state, record);
    expect(verdict.canUndo).toBe(false);
    expect(verdict.blockers.join(' ')).toContain('已在后续剧情中消耗');
  });
});

describe('故事门槛提示与同名显示', () => {
  it('合成后引用物品的条件按新背包立即重新求值', () => {
    const p = sample();
    const r = buildCraftPlan(p, structuredClone(p.initialInventory), 'key', 1, 'fewer-steps');
    const state: StoryState = { sceneId: 'workshop', flags: [], inventory: structuredClone(r.plan!.startInventory) };
    const hints = previewGateHints(p, state, r.plan!);
    const opened = hints.opened.find((h) => h.choiceId === 'c_open_vault');
    expect(opened).toBeDefined();
    expect(opened!.conditionText).toContain('key');
  });

  it('稀有物与普通物同名时显示附 id 后缀以便区分', () => {
    const p = craftProject(
      [
        { id: 'rare_aaaa', name: '徽章', max: 1, rare: true },
        { id: 'plain_bbbb', name: '徽章', max: 2 },
      ],
      [],
      { rare_aaaa: 0, plain_bbbb: 0 },
    );
    const names = displayNameMap(p);
    expect(names.get('rare_aaaa')).toContain('#aaaa');
    expect(names.get('plain_bbbb')).toContain('#bbbb');
  });
});

describe('配方静态校验', () => {
  it('拦截未知引用、非正整数、空产物与永不可行配方', () => {
    const p = sample();
    p.recipes.push({
      id: 'r_bad_ref', order: 9, instruction: '',
      ingredients: [{ item: 'ghost', delta: 1 }],
      outputs: [{ item: 'key', delta: 1 }],
    });
    p.recipes.push({
      id: 'r_bad_num', order: 10, instruction: '',
      ingredients: [{ item: 'shard', delta: 0 }],
      outputs: [{ item: 'key', delta: 1 }],
    });
    p.recipes.push({ id: 'r_empty_out', order: 11, instruction: '', ingredients: [], outputs: [] });
    p.recipes.push({
      id: 'r_impossible', order: 12, instruction: '',
      ingredients: [{ item: 'shard', delta: 99 }], // 超过 shard 上限 4
      outputs: [{ item: 'key', delta: 1 }],
    });
    const issues = validateProject(p);
    const codes = new Set(issues.map((i) => i.code));
    expect(codes.has('UNKNOWN_ITEM')).toBe(true);
    expect(codes.has('BAD_DELTA')).toBe(true);
    expect(codes.has('EMPTY_OUTPUT')).toBe(true);
    expect(codes.has('RECIPE_IMPOSSIBLE')).toBe(true);
  });

  it('配方 id 重复会被拦截', () => {
    const p = sample();
    p.recipes.push({
      id: 'r_key_badge', order: 99, instruction: '重复',
      ingredients: [{ item: 'badge', delta: 1 }],
      outputs: [{ item: 'key', delta: 1 }],
    });
    expect(validateProject(p).some((i) => i.code === 'DUP_ID')).toBe(true);
  });

  it('示例工程含配方仍零 error', () => {
    const errors = validateProject(sample()).filter((i) => i.level === 'error');
    expect(errors).toEqual([]);
  });
});
