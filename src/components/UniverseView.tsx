import { memo, useMemo, type MouseEvent } from 'react';
import { chatMark, type TreeItem } from '../engine/chatTree';
import { everyChat, pressingFirst, systemSays, type UniverseRoom } from '../engine/universeLayout';
import { formatShortAge } from '../engine/workGraph';

const status = (item: TreeItem) => {
  const mark = chatMark(item.node);
  if (mark === 'running') return { label: 'Running', color: 'var(--ink)' };
  if (mark === 'waiting') return { label: 'Needs you', color: 'var(--accent)' };
  if (mark === 'failed') return { label: 'Failed', color: 'var(--danger)' };
  if (item.node?.status === 'queued') return { label: 'Queued', color: 'var(--muted)' };
  return { label: item.node?.updatedMinutesAgo != null ? formatShortAge(item.node.updatedMinutesAgo) : '', color: 'var(--ok)' };
};

const slots = [
  { left: '8%', top: '10%', side: 'left' },
  { left: '92%', top: '25%', side: 'right' },
  { left: '92%', top: '77%', side: 'right' },
  { left: '8%', top: '91%', side: 'left' },
] as const;

export const UniverseView = memo(function UniverseView({
  root, room, onEnter, onOpenChat, onOpenFiles, onMenu,
}: {
  root: TreeItem;
  room: UniverseRoom;
  onEnter: (project: TreeItem) => void;
  onOpenChat: (chat: TreeItem) => void;
  onOpenFiles: (project: TreeItem) => void;
  onMenu: (e: MouseEvent, item: TreeItem) => void;
  menuOpen?: boolean;
}) {
  const projects = root.inside.filter((i) => i.kind === 'project');
  const own = root.inside.filter((i) => i.kind === 'chat');
  const all = useMemo(() => everyChat(root), [root]);
  const chats = all.filter((i) => i.kind === 'chat');
  const active = all.filter((i) => i.node?.status === 'running').length;
  const waiting = all.filter((i) => i.node?.status === 'needs_you').length;

  return (
    <div data-testid="universe-view" className="cosmic-canvas absolute inset-0 z-10 overflow-y-auto" style={{padding: `${room.top}px ${room.right}px ${room.bottom}px ${room.left}px`}}>
      <header className="mx-auto flex max-w-[1600px] flex-wrap items-baseline justify-between gap-3 px-2 pb-4">
        <h1 className="font-editorial text-[24px] text-[var(--ink)]">Projects</h1>
        <div className="flex flex-wrap gap-3 text-[12px] text-[var(--muted)]">
          <span>{projects.length} {projects.length === 1 ? 'project' : 'projects'}</span><span>{chats.length} {chats.length === 1 ? 'chat' : 'chats'}</span>
          {active > 0 && <span className="text-[var(--ink)]">● {active} running</span>}
          {waiting > 0 && <span className="text-[var(--accent)]">● {waiting} need you</span>}
        </div>
      </header>
      <div className="relative mx-auto grid max-w-[1600px] gap-x-5 gap-y-1 rounded-[48%] p-2" style={{gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 290px), 1fr))'}}>
        {projects.map((project) => {
          const children = pressingFirst(everyChat(project));
          const satellites = children.slice(0, 4);
          return (
            <section key={project.key} aria-label={project.label} className="relative min-w-0">
              <div className="relative h-[clamp(168px,25vh,224px)]">
                <div aria-hidden className="pointer-events-none absolute inset-x-[8%] inset-y-[22%] -rotate-[12deg] rounded-[50%] border border-[var(--border)]/75" />
                <div aria-hidden className="pointer-events-none absolute inset-x-[20%] inset-y-[30%] rotate-[13deg] rounded-[50%] border border-[var(--border)]/60" />
                <button type="button" data-testid={`universe-system-${project.repoId}`} onClick={() => onEnter(project)} onContextMenu={(e) => onMenu(e, project)} title={`Open ${project.label}`} className="group absolute left-1/2 top-[46%] flex max-w-[68%] -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-2 rounded-xl px-2 py-1 text-center">
                  <span aria-hidden className="h-14 w-14 rounded-full border border-[#f6ab89]/30 bg-[radial-gradient(circle_at_35%_28%,#ffe0c6_0%,#e89a78_36%,#b96041_90%)] shadow-[0_0_38px_8px_rgba(214,119,72,.25)] transition-transform group-hover:scale-110" />
                  <span className="max-w-full truncate text-[14px] font-semibold text-[var(--ink)]">{project.label}</span>
                  <span className="text-[11px] text-[var(--muted)]">{systemSays(project)}</span>
                </button>
                {satellites.map((chat, i) => {
                  const slot = slots[i];
                  const meta = status(chat);
                  return <button type="button" key={chat.key} data-testid={`universe-planet-${chat.node?.id}`} onClick={() => onOpenChat(chat)} onContextMenu={(e) => onMenu(e, chat)} title={`${chat.label} · ${meta.label}`} style={{left: slot.left, top: slot.top, transform: slot.side === 'right' ? 'translate(-100%, -50%)' : 'translateY(-50%)'}} className={`absolute flex max-w-[48%] items-center gap-1.5 rounded-md px-1 py-1 text-left hover:bg-[var(--bg-hover)] ${slot.side === 'right' ? 'flex-row-reverse text-right' : ''}`}>
                    <span aria-hidden className={`h-3.5 w-3.5 shrink-0 rounded-full border border-white/20 ${chat.node?.status === 'running' ? 'orbit-pulse' : ''}`} style={{background: meta.color, boxShadow: `0 0 12px ${meta.color}`}} />
                    <span className="min-w-0"><span className="block truncate text-[11.5px] font-medium text-[var(--ink)]">{chat.label}</span><span className="block truncate text-[10.5px]" style={{color: meta.color}}>{meta.label}</span></span>
                  </button>;
                })}
              </div>
              <div className="flex items-center justify-center gap-3 pb-1 text-[11px] text-[var(--muted)]">
                <button type="button" onClick={() => onEnter(project)} className="rounded px-2 py-1 hover:bg-[var(--bg-hover)] hover:text-[var(--ink)]">{children.length > 4 ? `View all ${children.length} chats` : 'Open project'}</button>
                <button type="button" onClick={() => onOpenFiles(project)} className="rounded px-2 py-1 hover:bg-[var(--bg-hover)] hover:text-[var(--ink)]">Files</button>
              </div>
            </section>
          );
        })}
      </div>
      {own.length > 0 && <section className="mx-auto mt-4 max-w-[1600px] border-t border-[var(--border)] pt-3"><h2 className="mb-2 text-[12px] font-semibold text-[var(--ink)]">Across projects</h2><div className="grid gap-1 sm:grid-cols-2 lg:grid-cols-3">{pressingFirst(own).map((chat) => { const meta = status(chat); return <button key={chat.key} type="button" onClick={() => onOpenChat(chat)} onContextMenu={(e) => onMenu(e, chat)} className="flex min-w-0 items-center gap-2 rounded-md px-2 py-2 text-left hover:bg-[var(--bg-hover)]"><span className="h-2 w-2 shrink-0 rounded-full" style={{background:meta.color}}/><span className="flex-1 truncate text-[12px]">{chat.label}</span><span className="text-[11px] text-[var(--muted)]">{meta.label}</span></button>; })}</div></section>}
      {!projects.length && !own.length && <p className="mx-auto mt-24 text-center text-sm text-[var(--muted)]">Add a project from the sidebar to get started.</p>}
    </div>
  );
});
