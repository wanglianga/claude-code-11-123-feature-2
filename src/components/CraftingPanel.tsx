import { useEffect, useMemo, useState } from 'react';
import type {
  CraftPlan,
  CraftPlanResult,
  CraftRecord,
  CraftStrategy,
  StoryProject,
  StoryState,
} from '../core/types';
import {
  assessUndo,
  buildCraftPlan,
  commitCraftPlan,
  createCraftRecord,
  displayNameMap,
  planSummary,
  previewGateHints,
} from '../core/crafting';
import { useToast } from '../state/toast';

interface Props {
  project: StoryProject;
  state: StoryState;
  craftRecords: CraftRecord[];
  onCommit: (inventoryAfter: Record<string, number>, record: CraftRecord) => void;
  onUndo: (recordId: string, restoredInventory: Record<string, number>) => void;
}

const STRATEGY_TEXT: Record<CraftStrategy, string> = {
  'fewer-steps': '优先少动作',
  'preserve-rare': '优先保稀有',
};

/** 修理台合成面板：玩家只提目标数量，应用生成完整计划、逐步预览后再确认 */
export default function CraftingPanel({ project, state, craftRecords, onCommit, onUndo }: Props) {
  const toast = useToast();
  const names = useMemo(() => displayNameMap(project), [project]);
  const [targetItem, setTargetItem] = useState<string>(project.items[0]?.id ?? '');
  const [quantity, setQuantity] = useState<number>(1);
  const [strategy, setStrategy] = useState<CraftStrategy>('fewer-steps');
  const [budget, setBudget] = useState<number>(5000);
  const [result, setResult] = useState<CraftPlanResult | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [committedKeys, setCommittedKeys] = useState<Set<string>>(new Set());
  const [planBaseKey, setPlanBaseKey] = useState<string | null>(null);

  // 背包一旦在计划生成后被改动（剧情选择等），旧计划立即标记过期，确认时会被拦下要求重算
  const currentKey = useMemo(
    () => Object.keys(state.inventory).sort().map((k) => `${k}=${state.inventory[k]}`).join(','),
    [state.inventory],
  );
  const stale = planBaseKey !== null && planBaseKey !== currentKey;

  useEffect(() => {
    if (!targetItem && project.items.length > 0) setTargetItem(project.items[0].id);
  }, [project.items, targetItem]);

  if (!project.recipes || project.recipes.length === 0) {
    return (
      <div className="card">
        <h3>修理台合成</h3>
        <p className="muted">本作品还没有任何配方。</p>
      </div>
    );
  }

  const generate = () => {
    if (!targetItem) {
      toast('请先选择目标物品', 'err');
      return;
    }
    const r = buildCraftPlan(
      project,
      state.inventory,
      targetItem,
      Math.max(1, Math.floor(quantity)),
      strategy,
      Math.max(1, Math.floor(budget)),
    );
    setResult(r);
    setSelectedPath(r.plan ? r.plan.recipePath.join('|') : null);
    setPlanBaseKey(currentKey);
    if (!r.ok) toast(r.message, 'err');
  };

  const selectedPlan: CraftPlan | null = (() => {
    if (!result) return null;
    const all = result.alternatives;
    return all.find((p) => p.recipePath.join('|') === selectedPath) ?? result.plan ?? null;
  })();

  const commitKey = selectedPlan
    ? `${Object.entries(selectedPlan.startInventory).map(([k, v]) => `${k}=${v}`).join(',')}::${selectedPlan.recipePath.join('|')}`
    : '';
  const alreadyCommitted = selectedPlan ? committedKeys.has(commitKey) : false;

  const confirm = () => {
    if (!selectedPlan) return;
    try {
      const finalInventory = commitCraftPlan(project, state.inventory, selectedPlan);
      const record = createCraftRecord(
        project,
        selectedPlan,
        selectedPlan.startInventory,
        finalInventory,
        new Date().toISOString(),
      );
      onCommit(finalInventory, record);
      setCommittedKeys((prev) => new Set(prev).add(commitKey));
      toast(`合成已原子提交：${selectedPlan.actionCount} 步全部成功，未执行任何半条计划`, 'ok');
    } catch (err) {
      // 后台剧情已消耗原料 / 配方被改 → 要求重算，绝不执行半条
      toast(`确认被拒绝：${(err as Error).message}`, 'err');
      setResult(null);
      setSelectedPath(null);
      setPlanBaseKey(null);
    }
  };

  const gates = selectedPlan ? previewGateHints(project, state, selectedPlan) : null;

  const renderBag = (inv: Record<string, number>) => (
    <div className="bag" style={{ marginTop: 4 }}>
      {project.items.map((item) => (
        <span key={item.id} className="item" data-testid={`stepbag-${item.id}`}>
          {names.get(item.id)}：{inv[item.id] ?? 0} / {item.max}
          {item.rare ? ' ★' : ''}
        </span>
      ))}
    </div>
  );

  return (
    <div className="card">
      <h3>修理台合成</h3>
      <p className="muted">
        你只需提出目标物品与数量，应用从<strong>当前背包</strong>生成完整计划；每步按执行前背包核对，
        产物在该步完成后才可供下一步使用，任一步越过物品上限的计划都不合法。
      </p>

      <div className="stack">
        <div className="row">
          <div style={{ flex: 2 }}>
            <label>目标物品</label>
            <select aria-label="目标物品" value={targetItem} onChange={(e) => setTargetItem(e.target.value)}>
              {project.items.map((item) => (
                <option key={item.id} value={item.id}>
                  {names.get(item.id)}{item.rare ? '（稀有）' : ''}
                </option>
              ))}
            </select>
          </div>
          <div style={{ flex: 1 }}>
            <label>目标数量</label>
            <input
              aria-label="目标数量"
              type="number"
              min={1}
              value={quantity}
              onChange={(e) => setQuantity(Number(e.target.value))}
            />
          </div>
        </div>

        <div>
          <label>裁决策略</label>
          <div className="row">
            <button
              className={`small-btn ${strategy === 'fewer-steps' ? 'primary' : ''}`}
              onClick={() => setStrategy('fewer-steps')}
            >
              {STRATEGY_TEXT['fewer-steps']}
            </button>
            <button
              className={`small-btn ${strategy === 'preserve-rare' ? 'primary' : ''}`}
              onClick={() => setStrategy('preserve-rare')}
            >
              {STRATEGY_TEXT['preserve-rare']}
            </button>
          </div>
          <p className="muted" style={{ marginTop: 4 }}>
            主指标按所选策略，另一指标次之；仍相同时按配方号、再按配方 id 裁决。
            稀有消耗按各步实际用作原料的次数累计，不看末尾数量差。
          </p>
        </div>

        <div>
          <label>搜索预算（最多展开的背包状态数）</label>
          <input
            aria-label="搜索预算"
            type="number"
            min={1}
            value={budget}
            onChange={(e) => setBudget(Number(e.target.value))}
          />
        </div>

        <button className="primary" onClick={generate}>生成合成计划</button>
      </div>

      {result && (
        <div className="stack" style={{ marginTop: 10 }}>
          <div className={`pill ${result.ok ? 'ok' : result.truncated ? 'warn' : 'err'}`}>
            {result.message}
          </div>
          <div className="muted mono">
            展开 {result.stats.expanded} · 去重状态 {result.stats.visitedStates} · 峰值 {result.stats.peakStored}
            {result.truncated ? ' · 预算耗尽，只报未完成，不伪称无配方' : ''}
          </div>

          {stale && selectedPlan && (
            <div className="issue warning">
              计划生成后背包已变化（剧情可能消耗了原料），当前预览已过期；确认时会要求重新生成，不会执行半条。
            </div>
          )}

          {result.ok && result.alternatives.length > 1 && (
            <div>
              <label>候选方案（每条都是真实逐步计算出来的，不是未经计算的建议）</label>
              <div className="stack">
                {result.alternatives.map((p, idx) => {
                  const key = p.recipePath.join('|');
                  return (
                    <button
                      key={key}
                      className={`small-btn ${selectedPath === key ? 'primary' : ''}`}
                      style={{ textAlign: 'left' }}
                      onClick={() => setSelectedPath(key)}
                      data-testid={`alt-plan-${idx}`}
                    >
                      方案 {idx + 1}：{planSummary(project, p)}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {selectedPlan && (
            <>
              <div>
                <label>确认前必读 · 将净减少的剧情物品</label>
                {selectedPlan.consumedItems.length === 0 ? (
                  <div className="pill ok">不净减少任何物品</div>
                ) : (
                  <div className="bag">
                    {selectedPlan.consumedItems.map((c) => (
                      <span key={c.item} className="item" style={{ borderColor: '#fecaca' }}>
                        失去 {names.get(c.item)} ×{c.amount}
                      </span>
                    ))}
                  </div>
                )}
                <div className="muted" style={{ marginTop: 4 }}>
                  全计划稀有原料实际使用 <strong data-testid="rare-usage-total">{selectedPlan.rareUsageTotal}</strong> 次
                  {Object.keys(selectedPlan.rareUsageByItem).length > 0 &&
                    `（${Object.entries(selectedPlan.rareUsageByItem)
                      .map(([id, n]) => `${names.get(id)}×${n}`)
                      .join('、')}）`}
                  ；中间步骤用过又补回的稀有物也计入次数。
                </div>
              </div>

              <div>
                <label>逐步预览（共 {selectedPlan.steps.length} 步）</label>
                {selectedPlan.steps.map((step) => (
                  <div className="route-step" key={step.index} data-testid={`craft-step-${step.index}`}>
                    <div className="flex-between">
                      <strong>第 {step.index + 1} 步 · 配方 #{step.recipeOrder}</strong>
                      {Object.keys(step.rareUsed).length > 0 && (
                        <span className="pill warn">
                          本步耗稀有 {Object.entries(step.rareUsed).map(([id, n]) => `${names.get(id)}×${n}`).join('、')}
                        </span>
                      )}
                    </div>
                    <div>{step.instruction || '（作者未填写操作说明）'}</div>
                    <div className="muted">
                      原料：
                      {step.ingredients.map((op) => `${names.get(op.item)}×${op.delta}`).join('、') || '无'}
                      {' ｜ 产物：'}
                      {step.outputs.map((op) => `${names.get(op.item)}×${op.delta}`).join('、') || '无'}
                    </div>
                    <div className="muted">执行前背包：</div>
                    {renderBag(step.beforeInventory)}
                    <div className="muted" style={{ marginTop: 4 }}>完成后背包（产物此时才进入）：</div>
                    {renderBag(step.afterInventory)}
                  </div>
                ))}
              </div>

              {gates && (gates.opened.length > 0 || gates.closed.length > 0) && (
                <div>
                  <label>故事后续门槛提示（合成后条件按新背包立即更新）</label>
                  {gates.opened.map((g) => (
                    <div key={`o-${g.sceneId}-${g.choiceId}`} className="pill ok" style={{ marginBottom: 4 }}>
                      新开放：「{g.sceneTitle}」的「{g.choiceText}」（{g.conditionText}）
                    </div>
                  ))}
                  {gates.closed.map((g) => (
                    <div key={`c-${g.sceneId}-${g.choiceId}`} className="pill err" style={{ marginBottom: 4 }}>
                      将关闭：「{g.sceneTitle}」的「{g.choiceText}」（{g.conditionText}）
                    </div>
                  ))}
                </div>
              )}

              <button
                className="primary"
                onClick={confirm}
                disabled={alreadyCommitted || stale}
                data-testid="craft-confirm"
              >
                {alreadyCommitted
                  ? '该计划已提交（防重复确认）'
                  : stale
                    ? '背包已变化，请重新生成计划'
                    : '确认并原子提交整条计划'}
              </button>
            </>
          )}
        </div>
      )}

      {craftRecords.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <label>合成记录与撤销（{craftRecords.length}）</label>
          {[...craftRecords].reverse().map((record) => {
            const verdict = assessUndo(project, state, record);
            return (
              <div className="choice-item" key={record.recordId} style={{ marginBottom: 8 }} data-testid={`craft-record-${record.recordId}`}>
                <div className="flex-between">
                  <strong>
                    造 {names.get(record.targetItem)} ×{record.targetQuantity}（{record.plan.actionCount} 步 ·{' '}
                    {STRATEGY_TEXT[record.strategy]}）
                  </strong>
                  <span className="muted">{new Date(record.createdAt).toLocaleString()}</span>
                </div>
                <div className="muted">
                  每步背包可在计划详情回看；配方已随记录快照保存。
                </div>
                {verdict.canUndo ? (
                  <button
                    className="small-btn"
                    style={{ marginTop: 6 }}
                    onClick={() => onUndo(record.recordId, record.inventoryBefore)}
                  >
                    撤销并恢复合成前背包
                  </button>
                ) : (
                  <div className="issue warning" style={{ marginTop: 6 }}>
                    存在后续剧情依赖，不能直接撤销：{verdict.blockers.join('；')}。请从存档重新试玩。
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
