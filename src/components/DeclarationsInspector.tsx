import { uid } from '../core/hash';
import { emptyRecipe } from '../state/projectFactory';
import type { ItemOp, Recipe, StoryProject } from '../core/types';
import RecipeEditor from './RecipeEditor';

interface Props {
  project: StoryProject;
  onChange: (next: StoryProject) => void;
}

/** 物品（含整数上限与稀有标记）、布尔标记、修理台配方与初态声明 */
export default function DeclarationsInspector({ project, onChange }: Props) {
  const patch = (mutate: (p: StoryProject) => void) => {
    const clone = structuredClone(project);
    mutate(clone);
    clone.updatedAt = new Date().toISOString();
    onChange(clone);
  };

  const removeItem = (itemId: string) => {
    patch((p) => {
      p.items = p.items.filter((i) => i.id !== itemId);
      delete p.initialInventory[itemId];
      // 同步清理配方里对该物品的引用，避免留下悬空配方
      p.recipes.forEach((r) => {
        r.ingredients = r.ingredients.filter((op) => op.item !== itemId);
        r.outputs = r.outputs.filter((op) => op.item !== itemId);
      });
    });
  };

  const addRecipe = () => {
    const nextOrder = project.recipes.reduce((max, r) => Math.max(max, r.order), 0) + 1;
    patch((p) => p.recipes.push(emptyRecipe(nextOrder)));
  };

  const updateRecipe = (recipeId: string, mutate: (r: Recipe) => void) => {
    patch((p) => {
      const r = p.recipes.find((x) => x.id === recipeId);
      if (r) mutate(r);
    });
  };

  const removeRecipe = (recipeId: string) => {
    patch((p) => {
      p.recipes = p.recipes.filter((r) => r.id !== recipeId);
    });
  };

  const moveRecipe = (recipeId: string, delta: number) => {
    patch((p) => {
      const idx = p.recipes.findIndex((r) => r.id === recipeId);
      const swap = idx + delta;
      if (idx < 0 || swap < 0 || swap >= p.recipes.length) return;
      const [moved] = p.recipes.splice(idx, 1);
      p.recipes.splice(swap, 0, moved);
      // 配方号按当前顺序重排为连续整数，保留作者给定的相对裁决次序
      p.recipes.forEach((r, i) => { r.order = i + 1; });
    });
  };

  const addOp = (recipeId: string, key: 'ingredients' | 'outputs') => {
    const first = project.items[0]?.id ?? '';
    updateRecipe(recipeId, (r) => {
      const op: ItemOp = { item: first, delta: 1 };
      r[key] = [...r[key], op];
    });
  };

  return (
    <div className="stack">
      <div className="card">
        <div className="flex-between">
          <h3 style={{ margin: 0 }}>物品声明（整数数量 + 显式上限 + 稀有标记）</h3>
          <button
            className="small-btn"
            onClick={() =>
              patch((p) => {
                const id = uid('item');
                p.items.push({ id, name: '新物品', max: 1, rare: false });
                p.initialInventory[id] = 0;
              })
            }
          >
            + 物品
          </button>
        </div>
        {project.items.map((item) => (
          <div className="row" key={item.id} style={{ marginTop: 8 }}>
            <input
              value={item.name}
              aria-label="物品名称"
              onChange={(e) => patch((p) => { p.items.find((i) => i.id === item.id)!.name = e.target.value; })}
            />
            <input
              className="fixed"
              style={{ width: 72 }}
              type="number"
              min={1}
              value={item.max}
              aria-label="数量上限"
              onChange={(e) => patch((p) => { p.items.find((i) => i.id === item.id)!.max = Number(e.target.value); })}
            />
            <input
              className="fixed"
              style={{ width: 72 }}
              type="number"
              min={0}
              value={project.initialInventory[item.id] ?? 0}
              aria-label="初始数量"
              onChange={(e) => patch((p) => { p.initialInventory[item.id] = Number(e.target.value); })}
            />
            <button
              className="small-btn danger fixed"
              onClick={() => removeItem(item.id)}
            >
              删
            </button>
            <label className="fixed" style={{ margin: 0, whiteSpace: 'nowrap', display: 'flex', alignItems: 'center' }}>
              <input
                type="checkbox"
                style={{ width: 'auto', marginRight: 4 }}
                checked={item.rare === true}
                aria-label={`${item.name} 是否稀有`}
                onChange={(e) => patch((p) => { p.items.find((i) => i.id === item.id)!.rare = e.target.checked; })}
              />
              稀有
            </label>
          </div>
        ))}
        <div className="muted" style={{ marginTop: 6 }}>
          每行依次为：名称 · 上限 · 初始数量（须在 [0, 上限]）· 删除 · 稀有。
          勾为稀有的物品会在合成排序时优先保住，其消耗按各步实际用作原料的次数累计。
        </div>
      </div>

      <div className="card">
        <div className="flex-between">
          <h3 style={{ margin: 0 }}>修理台配方（有界整数原料 / 产物，可多步合成）</h3>
          <button className="small-btn" onClick={addRecipe}>+ 配方</button>
        </div>
        <div className="muted" style={{ margin: '6px 0' }}>
          同一产物可写多条配方；配方号用于排序指标相同时的裁决。每步执行前核对原料，产物在该步完成后才进入背包，
          任一步越过物品上限的计划都不合法。
        </div>
        {project.recipes.length === 0 && <div className="muted">暂无配方。</div>}
        {project.recipes.map((recipe, idx) => (
          <RecipeEditor
            key={recipe.id}
            recipe={recipe}
            index={idx}
            total={project.recipes.length}
            project={project}
            onChange={(mutate) => updateRecipe(recipe.id, mutate)}
            onRemove={() => removeRecipe(recipe.id)}
            onMove={(delta) => moveRecipe(recipe.id, delta)}
            onAddOp={(key) => addOp(recipe.id, key)}
          />
        ))}
      </div>

      <div className="card">
        <div className="flex-between">
          <h3 style={{ margin: 0 }}>布尔标记声明</h3>
          <button
            className="small-btn"
            onClick={() => patch((p) => p.flags.push({ id: uid('flag'), name: '新标记' }))}
          >
            + 标记
          </button>
        </div>
        {project.flags.map((flag) => (
          <div className="row" key={flag.id} style={{ marginTop: 8 }}>
            <input
              value={flag.name}
              aria-label="标记名称"
              onChange={(e) => patch((p) => { p.flags.find((f) => f.id === flag.id)!.name = e.target.value; })}
            />
            <label className="fixed" style={{ margin: 0, whiteSpace: 'nowrap' }}>
              <input
                type="checkbox"
                style={{ width: 'auto', marginRight: 4 }}
                checked={project.initialFlags.includes(flag.id)}
                onChange={(e) =>
                  patch((p) => {
                    p.initialFlags = e.target.checked
                      ? [...p.initialFlags, flag.id]
                      : p.initialFlags.filter((f) => f !== flag.id);
                  })
                }
              />
              初态为真
            </label>
            <button
              className="small-btn danger fixed"
              onClick={() =>
                patch((p) => {
                  p.flags = p.flags.filter((f) => f.id !== flag.id);
                  p.initialFlags = p.initialFlags.filter((f) => f !== flag.id);
                })
              }
            >
              删
            </button>
          </div>
        ))}
        {project.flags.length === 0 && <div className="muted" style={{ marginTop: 6 }}>暂无标记。</div>}
      </div>
    </div>
  );
}
