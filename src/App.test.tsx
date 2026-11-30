import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import App from './App';
import { __resetDatabaseForTests } from './db/storage';

beforeEach(async () => {
  await __resetDatabaseForTests();
});

describe('应用集成流程（示例《雾灯塔》）', () => {
  it('发布 → BFS/IDDFS 验证 4 步 → 玩家回放至结局 → 存档 → 改稿后验证标记过期', async () => {
    render(<App />);

    // 1. 首页载入示例
    fireEvent.click(screen.getByRole('button', { name: '载入示例《雾灯塔》' }));
    expect(await screen.findByRole('img', { name: '故事场景连线图' })).toBeTruthy();

    // 2. 发布快照（样例工程校验零错误）
    fireEvent.click(screen.getByRole('button', { name: '发布快照' }));
    expect(await screen.findByText(/已发布 v1 不可变快照/)).toBeTruthy();

    // 3. 进入验证页，先跑 BFS
    fireEvent.click(screen.getByRole('button', { name: '可达性验证' }));
    fireEvent.click(screen.getByRole('button', { name: '开始验证搜索' }));
    expect(await screen.findByText('可达 · 最少 4 步')).toBeTruthy();
    expect(screen.getByText('BFS')).toBeTruthy();
    expect(screen.getByText(/累计展开状态数/)).toBeTruthy();
    expect(screen.getByText(/峰值同时保存状态数/)).toBeTruthy();
    // 路线见证恰有 4 步
    expect(screen.getAllByText(/^第 \d 步$/)).toHaveLength(4);

    // 4. 切换 IDDFS 重跑：同样 4 步，并展示逐轮展开
    fireEvent.click(screen.getByRole('button', { name: 'IDDFS 逐深加深' }));
    fireEvent.click(screen.getByRole('button', { name: '开始验证搜索' }));
    expect(await screen.findByText('可达 · 最少 4 步')).toBeTruthy();
    expect(screen.getByText('IDDFS 各深度轮次展开数')).toBeTruthy();

    // 5. 一键回放：跳到玩家视图并进入回放模式
    fireEvent.click(screen.getByRole('button', { name: /一键在玩家视图按快照回放/ }));
    expect(await screen.findByText('验证路线回放模式')).toBeTruthy();

    // 6. 逐步播放 4 次，每步都展示条件与效果
    for (let i = 1; i <= 4; i += 1) {
      const stepBtn = await screen.findByRole('button', { name: new RegExp(`回放第 ${i} 步`) });
      expect(within(stepBtn).getByText(/条件：/)).toBeTruthy();
      expect(within(stepBtn).getByText(/效果：/)).toBeTruthy();
      fireEvent.click(stepBtn);
    }
    expect(await screen.findByText('路线回放完毕，已到达验证的目标结局。')).toBeTruthy();
    // 结局场景不再提供可执行选择
    expect(screen.queryByRole('button', { name: /回放第/ })).toBeNull();
    expect(screen.getByText('结局场景不再提供可执行选择。可重新开始或读取存档。')).toBeTruthy();

    // 7. 保存进度：存档绑定快照与完整状态
    fireEvent.click(screen.getByRole('button', { name: '保存进度' }));
    expect(await screen.findByText(/进度已保存/)).toBeTruthy();
    expect(await screen.findByText('绑定匹配')).toBeTruthy();

    // 8. 验证中改稿：重跑搜索后修改草稿，回到验证页应提示结果过期
    fireEvent.click(screen.getByRole('button', { name: '可达性验证' }));
    fireEvent.click(await screen.findByRole('button', { name: '开始验证搜索' }));
    await screen.findByText('可达 · 最少 4 步');
    fireEvent.click(screen.getByRole('button', { name: '编辑' }));
    const titleInput = screen.getByRole('textbox', { name: '作品标题' });
    fireEvent.change(titleInput, { target: { value: '雾灯塔（修订稿）' } });
    fireEvent.click(screen.getByRole('button', { name: '可达性验证' }));
    expect(await screen.findByText(/草稿在本次搜索之后被修改过/)).toBeTruthy();
  }, 30000);

  it('草稿与已发布作品隔离：发布后改草稿，玩家仍进入旧快照', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: '载入示例《雾灯塔》' }));
    await screen.findByRole('img', { name: '故事场景连线图' });
    fireEvent.click(screen.getByRole('button', { name: '发布快照' }));
    await screen.findByText(/已发布 v1 不可变快照/);

    // 玩家进入快照
    fireEvent.click(screen.getByRole('button', { name: '玩家试玩' }));
    fireEvent.click(await screen.findByRole('button', { name: '进入' }));
    expect(await screen.findByTestId('player-scene-title')).toBeTruthy();
    expect(screen.getByTestId('player-scene-title').textContent).toContain('雾锁村口');

    // 回编辑页改草稿标题并再次发布 v2
    fireEvent.click(screen.getByRole('button', { name: '编辑' }));
    fireEvent.change(screen.getByRole('textbox', { name: '作品标题' }), { target: { value: '全新书名' } });
    fireEvent.click(screen.getByRole('button', { name: '发布快照' }));
    await screen.findByText(/已发布 v2 不可变快照/);

    // 发布页显示 v1 快照内容保持旧标题
    fireEvent.click(screen.getByRole('button', { name: /发布与作品/ }));
    const publishPanel = await screen.findByText('本作品的已发布快照（2）');
    expect(publishPanel).toBeTruthy();
    expect(screen.getByText('草稿已改动，快照保持旧内容')).toBeTruthy();

    // 玩家视图的 v1 快照仍可正常游戏（存档绑定不串快照）
    fireEvent.click(screen.getByRole('button', { name: '玩家试玩' }));
    await waitFor(() =>
      expect(screen.getByTestId('player-scene-title').textContent).toContain('雾锁村口'),
    );
  }, 30000);

  it('修理台：双方案对比、逐步预览、原子确认后故事门槛立即更新、撤销受剧情依赖拦截', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: '载入示例《雾灯塔》' }));
    await screen.findByRole('img', { name: '故事场景连线图' });
    fireEvent.click(screen.getByRole('button', { name: '发布快照' }));
    await screen.findByText(/已发布 v1 不可变快照/);

    fireEvent.click(screen.getByRole('button', { name: '玩家试玩' }));
    fireEvent.click(await screen.findByRole('button', { name: '进入' }));
    await screen.findByTestId('player-scene-title');

    // 走到修理台
    fireEvent.click(screen.getByRole('button', { name: '去海边修理台看看' }));
    expect(await screen.findByTestId('player-scene-title')).toBeTruthy();
    expect(screen.getByTestId('player-scene-title').textContent).toContain('海边修理台');

    // 目标选钥匙、数量 1，生成计划
    fireEvent.change(screen.getByLabelText('目标物品'), { target: { value: 'key' } });
    fireEvent.change(screen.getByLabelText('目标数量'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: '生成合成计划' }));

    // 默认少动作：1 步徽章方案，并同时给出 2 步保徽章候选（真实计算，不是建议）
    await screen.findByText(/找到 \d+ 条可行计划/);
    expect(screen.getByTestId('alt-plan-0').textContent).toContain('1 步');
    expect(screen.getByTestId('alt-plan-1').textContent).toContain('2 步');
    // 逐步预览出现 1 步，且展示执行前/后背包
    expect(screen.getByTestId('craft-step-0')).toBeTruthy();
    expect(screen.getByText(/确认前必读/)).toBeTruthy();

    // 切到保稀有策略重新生成，应为 2 步且不耗稀有
    fireEvent.click(screen.getByRole('button', { name: '优先保稀有' }));
    fireEvent.click(screen.getByRole('button', { name: '生成合成计划' }));
    await screen.findByText(/找到 \d+ 条可行计划/);
    expect(screen.getByTestId('alt-plan-0').textContent).toContain('2 步');
    expect(screen.getAllByTestId(/craft-step-/)).toHaveLength(2);
    expect(screen.getByTestId('rare-usage-total').textContent).toBe('0');

    // 门槛提示：合成后钥匙条件开放
    expect(screen.getByText(/新开放：「海边修理台」的「用钥匙打开海边储藏室的铁门」/)).toBeTruthy();

    // 确认前储藏室选项还不可见（背包还没有钥匙）
    expect(screen.queryByRole('button', { name: /用钥匙打开海边储藏室的铁门/ })).toBeNull();

    // 原子确认整条计划
    fireEvent.click(screen.getByTestId('craft-confirm'));
    await screen.findByText(/合成已原子提交/);
    // 背包出现钥匙，故事选择条件按新背包立即更新
    expect(screen.getByTestId('bag-key').textContent).toContain('钥匙：1');
    const vaultChoice = await screen.findByRole('button', { name: /用钥匙打开海边储藏室的铁门/ });
    expect(vaultChoice).toBeTruthy();
    // 稀有徽章被保住
    expect(screen.getByTestId('bag-badge').textContent).toContain('稀有徽章：1');

    // 防重复确认：同一计划按钮已禁用
    expect((screen.getByTestId('craft-confirm') as HTMLButtonElement).disabled).toBe(true);

    // 合成记录存在；因钥匙已开启储藏室门槛，撤销被剧情依赖拦截
    const record = await screen.findByTestId(/craft-record-/);
    expect(within(record).getByText(/存在后续剧情依赖，不能直接撤销/)).toBeTruthy();
  }, 30000);

  it('修理台：少动作方案耗徽章，提交后存档携带合成记录与配方快照', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: '载入示例《雾灯塔》' }));
    await screen.findByRole('img', { name: '故事场景连线图' });
    fireEvent.click(screen.getByRole('button', { name: '发布快照' }));
    await screen.findByText(/已发布 v1 不可变快照/);

    fireEvent.click(screen.getByRole('button', { name: '玩家试玩' }));
    fireEvent.click(await screen.findByRole('button', { name: '进入' }));
    await screen.findByTestId('player-scene-title');
    fireEvent.click(screen.getByRole('button', { name: '去海边修理台看看' }));
    await screen.findByTestId('player-scene-title');

    fireEvent.change(screen.getByLabelText('目标物品'), { target: { value: 'key' } });
    fireEvent.change(screen.getByLabelText('目标数量'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: '生成合成计划' }));
    await screen.findByText(/找到 \d+ 条可行计划/);
    fireEvent.click(screen.getByTestId('craft-confirm'));
    await screen.findByText(/合成已原子提交/);

    // 少动作默认方案消耗稀有徽章
    expect(screen.getByTestId('bag-badge').textContent).toContain('稀有徽章：0');
    expect(screen.getByTestId('bag-key').textContent).toContain('钥匙：1');

    // 存档：合成记录（含配方快照）一并保存
    fireEvent.click(screen.getByRole('button', { name: '保存进度' }));
    await screen.findByText(/进度已保存/);
    expect(screen.getByText('绑定匹配')).toBeTruthy();
  }, 30000);

  it('修理台：无剧情依赖时撤销恢复合成前背包，并移除合成记录', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: '载入示例《雾灯塔》' }));
    await screen.findByRole('img', { name: '故事场景连线图' });
    fireEvent.click(screen.getByRole('button', { name: '发布快照' }));
    await screen.findByText(/已发布 v1 不可变快照/);

    fireEvent.click(screen.getByRole('button', { name: '玩家试玩' }));
    fireEvent.click(await screen.findByRole('button', { name: '进入' }));
    await screen.findByTestId('player-scene-title');
    fireEvent.click(screen.getByRole('button', { name: '去海边修理台看看' }));
    await screen.findByTestId('player-scene-title');

    // 造熔片：没有任何故事条件引用熔片/碎片，撤销不应被剧情依赖拦截
    fireEvent.change(screen.getByLabelText('目标物品'), { target: { value: 'fragment' } });
    fireEvent.change(screen.getByLabelText('目标数量'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: '生成合成计划' }));
    await screen.findByText(/找到 \d+ 条可行计划/);
    fireEvent.click(screen.getByTestId('craft-confirm'));
    await screen.findByText(/合成已原子提交/);
    expect(screen.getByTestId('bag-fragment').textContent).toContain('熔片：1');
    expect(screen.getByTestId('bag-shard').textContent).toContain('普通碎片：0');

    // 出现可点击的撤销按钮（无后续剧情依赖）
    const undoBtn = await screen.findByRole('button', { name: '撤销并恢复合成前背包' });
    fireEvent.click(undoBtn);
    await screen.findByText(/已撤销合成并恢复合成前背包/);
    expect(screen.getByTestId('bag-fragment').textContent).toContain('熔片：0');
    expect(screen.getByTestId('bag-shard').textContent).toContain('普通碎片：2');
    expect(screen.queryByTestId(/craft-record-/)).toBeNull();
  }, 30000);

  it('作者侧：维护稀有标记与有界配方，空产物配方被校验拦截', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: '载入示例《雾灯塔》' }));
    await screen.findByRole('img', { name: '故事场景连线图' });

    // 进入“物品与标记”声明页
    fireEvent.click(screen.getByRole('button', { name: '物品与标记' }));

    // 示例已带 4 条配方，配方号连续，操作说明作为输入框值可见
    expect(screen.getByText('配方 #1')).toBeTruthy();
    expect(screen.getByText('配方 #4')).toBeTruthy();
    expect(screen.getAllByDisplayValue(/把稀有徽章嵌入修理台凹槽/).length).toBeGreaterThan(0);

    // 稀有徽章已被作者标为稀有
    const rareCheckbox = screen.getByLabelText('稀有徽章 是否稀有') as HTMLInputElement;
    expect(rareCheckbox.checked).toBe(true);

    // 新增一条空配方（无产物），随后校验应拦截
    fireEvent.click(screen.getByRole('button', { name: '+ 配方' }));
    expect(screen.getByText('配方 #5')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '校验发布' }));
    expect(await screen.findByText(/没有任何产物/)).toBeTruthy();
  }, 30000);
});