/**
 * Pure priority-ordered Escape stack registry so overlays always dismiss
 * topmost-first without competing capture/bubble listeners or DOM scraping.
 */

export const ESCAPE_PRIORITY = {
  chatSheet: 10,
  pastChat: 20,
  projectPicker: 25,
  dockPanel: 30,
  inspectorDrawer: 40,
  fieldNoteDrawer: 45,
  cliDrawer: 50,
  mobileRail: 55,
  quickSwitcher: 60,
  shortcutsModal: 65,
  artifactViewer: 70,
  modelPicker: 75,
  contextMenu: 80,
} as const;

export interface EscapeLayerEntry {
  id: number;
  priority: number;
  seq: number;
  onClose: () => void;
}

export class EscapeStackController {
  private entries: EscapeLayerEntry[] = [];
  private nextId = 1;
  private nextSeq = 1;

  get size(): number {
    return this.entries.length;
  }

  register(priority: number, onClose: () => void): () => void {
    const id = this.nextId++;
    const seq = this.nextSeq++;
    this.entries.push({ id, priority, seq, onClose });
    return () => {
      this.entries = this.entries.filter((entry) => entry.id !== id);
    };
  }

  /** Picks the highest-priority layer (breaking ties by most-recently registered). */
  getTop(): EscapeLayerEntry | null {
    if (this.entries.length === 0) return null;
    let top = this.entries[0];
    for (let i = 1; i < this.entries.length; i++) {
      const candidate = this.entries[i];
      if (
        candidate.priority > top.priority ||
        (candidate.priority === top.priority && candidate.seq > top.seq)
      ) {
        top = candidate;
      }
    }
    return top;
  }

  /** Closes the topmost layer and returns true if one was handled. */
  dispatchTop(): boolean {
    const top = this.getTop();
    if (!top) return false;
    top.onClose();
    return true;
  }
}

export const sharedEscapeStack = new EscapeStackController();
