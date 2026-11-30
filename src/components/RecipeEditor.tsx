import type { ItemOp, Recipe, StoryProject } from '../core/types';

interface Props {
  recipe: Recipe;
  index: number;
  total: number;
  project: StoryProject;
  onChange: (mutate: (r: Recipe) => void) => void;
  onRemove: () => void;
  onMove: (delta: number) => void;
  onAddOp: (key: 'ingredients' | 'outputs') => void;
}

function OpRows({
  ops,
  project,
  onChangeOps,
}: {
  ops: ItemOp[];
  project: StoryProject;
  onChangeOps: (next: ItemOp[]) => void;
}) {
  return (
    <div className="stack">
      {ops.map((op, idx) => (
        <div className="row" key={idx} style={{ gap: 6 }}>
          <select
            aria-label="选择物品"
            value={op.item}
            onChange={(e) =>
              onChangeOps(ops.map((o, i) => (i === idx ? { ...o, item: e.target.value } : o)))
            }
          >
            <option value="">— 物品 —</option>
            {project.items.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}（0~{item.max}）{item.rare ? ' · 稀有' : ''}
              </option>
            ))}
          </select>
          <input
            className="fixed"
            style={{ width: 70 }}
            type="number"
            min={1}
            value={op.delta}
            aria-label="数量（正整数）"
            onChange={(e) =>
              onChangeOps(ops.map((o, i) => (i === idx ? { ...o, delta: Number(e.target.value) } : o)))
            }
          />
          <button className="small-btn danger fixed" onClick={() => onChangeOps(ops.filter((_, i) => i !== idx))}>
            删
          </button>
        </div>
      ))}
      {ops.length === 0 && <span className="muted">（空）</span>}
    </div>
  );
}

/** 单条配方编辑：配方号、操作说明、整数原料与产物 */
export default function RecipeEditor({
  recipe,
  index,
  total,
  project,
  onChange,
  onRemove,
  onMove,
  onAddOp,
}: Props) {
  const rareOutputs = recipe.outputs
    .map((op) => project.items.find((i) => i.id === op.item))
    .filter((d) => d?.rare);

  return (
    <div className="choice-item" style={{ marginBottom: 10 }}>
      <div className="flex-between">
        <strong>配方 #{recipe.order}</strong>
        <div className="row" style={{ flex: '0 0 auto' }}>
          <button className="small-btn" disabled={index === 0} onClick={() => onMove(-1)}>↑</button>
          <button className="small-btn" disabled={index === total - 1} onClick={() => onMove(1)}>↓</button>
          <button className="small-btn danger" onClick={onRemove}>删</button>
        </div>
      </div>

      <div className="stack" style={{ marginTop: 8 }}>
        <div>
          <label>配方号（整数，指标相同时按它裁决）</label>
          <input
            type="number"
            value={recipe.order}
            aria-label="配方号"
            onChange={(e) => onChange((r) => { r.order = Number(e.target.value); })}
          />
        </div>
        <div>
          <label>操作说明（逐步预览时展示给玩家）</label>
          <input
            value={recipe.instruction}
            placeholder="例如：将两枚碎片放进熔炉，熔成一枚熔片"
            aria-label="操作说明"
            onChange={(e) => onChange((r) => { r.instruction = e.target.value; })}
          />
        </div>
        <div>
          <label>原料（执行前背包必须备足，正整数）</label>
          <OpRows
            ops={recipe.ingredients}
            project={project}
            onChangeOps={(next) => onChange((r) => { r.ingredients = next; })}
          />
          <button className="small-btn" style={{ marginTop: 6 }} onClick={() => onAddOp('ingredients')}>
            + 一行原料
          </button>
        </div>
        <div>
          <label>产物（该步完成后才进入背包，不得越过上限）</label>
          <OpRows
            ops={recipe.outputs}
            project={project}
            onChangeOps={(next) => onChange((r) => { r.outputs = next; })}
          />
          <button className="small-btn" style={{ marginTop: 6 }} onClick={() => onAddOp('outputs')}>
            + 一行产物
          </button>
        </div>
        {rareOutputs.length > 0 && (
          <div className="pill warn">该配方产出稀有物品：{rareOutputs.map((d) => d!.name).join('、')}</div>
        )}
      </div>
    </div>
  );
}
