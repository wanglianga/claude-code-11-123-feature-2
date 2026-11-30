import { useEffect, useMemo, useRef, useState } from 'react';
import type { RouteStep, StoryProject, StorySnapshot } from './core/types';
import { createSampleStory } from './core/sampleStory';
import { createEmptyStory } from './state/projectFactory';
import {
  deleteDraft,
  listDrafts,
  listSnapshots,
  putSnapshot,
  saveDraft,
} from './db/storage';
import { publishProject, draftMatchesSnapshot } from './core/publish';
import { importProjectFromText, normalizeProject } from './core/transfer';
import { ToastProvider, useToast } from './state/toast';
import StartScreen from './components/StartScreen';
import EditorView from './components/EditorView';
import VerifyView from './components/VerifyView';
import PublishView from './components/PublishView';
import PlayerView from './components/PlayerView';

type Tab = 'edit' | 'verify' | 'publish' | 'play';

interface ReplayPayload {
  snapshotId: string;
  route: RouteStep[];
}

function Workspace() {
  const toast = useToast();
  const [project, setProject] = useState<StoryProject | null>(null);
  const [drafts, setDrafts] = useState<StoryProject[]>([]);
  const [snapshots, setSnapshots] = useState<StorySnapshot[]>([]);
  const [tab, setTab] = useState<Tab>('edit');
  const [activeSnapshotId, setActiveSnapshotId] = useState<string | null>(null);
  const [replay, setReplay] = useState<ReplayPayload | null>(null);
  const saveTimer = useRef<number | null>(null);

  const refreshDrafts = () => listDrafts().then(setDrafts).catch(() => undefined);
  const refreshSnapshots = () => listSnapshots().then(setSnapshots).catch(() => undefined);

  useEffect(() => {
    refreshDrafts();
    refreshSnapshots();
  }, []);

  // 草稿自动保存（防抖）；草稿与快照分库存放，改草稿绝不触碰已发布作品
  const updateProject = (next: StoryProject) => {
    setProject(next);
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      saveDraft(next).catch((e) => toast(`草稿保存失败：${String(e)}`, 'err'));
    }, 400);
  };

  const openProject = (p: StoryProject) => {
    const normalized = normalizeProject(p);
    setProject(normalized);
    setTab('edit');
    saveDraft(normalized).catch(() => undefined);
  };

  const newStory = () => openProject(createEmptyStory());
  const loadSample = () => openProject(createSampleStory());

  const importFile = async (file: File) => {
    const text = await file.text();
    const outcome = importProjectFromText(text);
    if (!outcome.ok || !outcome.project) {
      toast(`导入被拒绝：${outcome.shapeErrors.join('；')}`, 'err');
      return;
    }
    openProject(outcome.project);
    if (outcome.referenceIssues.length > 0) {
      toast(`已载入，但发现 ${outcome.referenceIssues.length} 个引用/校验问题，请在编辑器中修复`, 'err');
    } else {
      toast('工程已导入并通过完整校验', 'ok');
    }
    refreshDrafts();
  };

  const removeDraft = async (id: string) => {
    await deleteDraft(id);
    if (project?.id === id) setProject(null);
    refreshDrafts();
  };

  const doPublish = () => {
    if (!project) return;
    const versions = snapshots.filter((s) => s.projectId === project.id).map((s) => s.version);
    const outcome = publishProject(project, versions, new Date().toISOString());
    if (!outcome.ok || !outcome.snapshot) {
      toast(`发布被阻止：${outcome.errors.join('；')}`, 'err');
      return;
    }
    putSnapshot(outcome.snapshot)
      .then(() => {
        refreshSnapshots();
        toast(`已发布 v${outcome.snapshot!.version} 不可变快照`, 'ok');
      })
      .catch((e) => toast(`快照写入失败：${String(e)}`, 'err'));
  };

  const playSnapshot = (snapshotId: string) => {
    setActiveSnapshotId(snapshotId);
    setReplay(null);
    setTab('play');
  };

  // 验证视图的一键回放：只允许按“与当前草稿同内容”的已发布快照回放
  const startReplay = (route: RouteStep[]) => {
    if (!project) return;
    const match = snapshots.find((s) => s.projectId === project.id && draftMatchesSnapshot(project, s));
    if (!match) {
      toast('当前草稿还没有内容一致的已发布快照，请先发布再回放', 'err');
      setTab('publish');
      return;
    }
    setActiveSnapshotId(match.snapshotId);
    setReplay({ snapshotId: match.snapshotId, route });
    setTab('play');
  };

  const activeSnapshot = useMemo(
    () => snapshots.find((s) => s.snapshotId === activeSnapshotId) ?? null,
    [snapshots, activeSnapshotId],
  );

  if (!project) {
    return (
      <StartScreen
        drafts={drafts}
        snapshots={snapshots}
        onNew={newStory}
        onSample={loadSample}
        onOpen={openProject}
        onDeleteDraft={removeDraft}
        onImport={importFile}
        onPlaySnapshot={playSnapshot}
      />
    );
  }

  return (
    <div className="app">
      <div className="topbar">
        <span className="brand">分支工坊</span>
        <input
          className="title-input"
          value={project.title}
          onChange={(e) => updateProject({ ...project, title: e.target.value })}
          aria-label="作品标题"
        />
        <span className="muted" style={{ color: '#94a3b8' }}>
          草稿自动保存于本地 IndexedDB
        </span>
        <span className="spacer" />
        <button onClick={() => setProject(null)}>返回首页</button>
        <button className="primary" onClick={doPublish}>
          发布快照
        </button>
      </div>
      <div className="tabs">
        <button className={tab === 'edit' ? 'active' : ''} onClick={() => setTab('edit')}>
          编辑
        </button>
        <button className={tab === 'verify' ? 'active' : ''} onClick={() => setTab('verify')}>
          可达性验证
        </button>
        <button className={tab === 'publish' ? 'active' : ''} onClick={() => setTab('publish')}>
          发布与作品（{snapshots.filter((s) => s.projectId === project.id).length}）
        </button>
        <button className={tab === 'play' ? 'active' : ''} onClick={() => setTab('play')}>
          玩家试玩
        </button>
      </div>
      {/* 四个视图保持挂载、按标签隐藏，保留各自的搜索结果/试玩进度等本地状态 */}
      <div style={{ flex: 1, minHeight: 0, display: tab === 'edit' ? 'block' : 'none' }}>
        <EditorView project={project} onChange={updateProject} onPublish={doPublish} />
      </div>
      <div style={{ flex: 1, minHeight: 0, display: tab === 'verify' ? 'block' : 'none' }}>
        <VerifyView project={project} onReplay={startReplay} />
      </div>
      <div style={{ flex: 1, minHeight: 0, display: tab === 'publish' ? 'block' : 'none' }}>
        <PublishView
          project={project}
          snapshots={snapshots}
          onPublish={doPublish}
          onPlay={playSnapshot}
        />
      </div>
      <div style={{ flex: 1, minHeight: 0, display: tab === 'play' ? 'block' : 'none' }}>
        <PlayerView
          snapshots={snapshots}
          projectId={project.id}
          activeSnapshot={activeSnapshot}
          replay={replay}
          onSelectSnapshot={playSnapshot}
          onClearReplay={() => setReplay(null)}
        />
      </div>
    </div>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <Workspace />
    </ToastProvider>
  );
}
