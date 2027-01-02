import { signal, type Signal } from "nsh";

import type { ChatImage } from "./api";

export interface QueuedMessage {
  images: ChatImage[];
  id: number;
  text: string;
  mode?: "steer" | "followUp";
  editingText?: string;
  submitting?: boolean;
}

/** 草稿只在工作台内存中保存。首页和未落盘的新会话共用项目草稿，已有会话按稳定 ID 隔离。 */
export function createChatDrafts(projectId: () => string | null, sessionId: () => string | null) {
  const texts = signal(new Map<string, string>());
  const sessionKey = (id: string) => `session:${id}`;
  const key = () => {
    const id = sessionId();
    return id ? sessionKey(id) : `new:${projectId() ?? ""}`;
  };

  const attachments = signal(new Map<string, ChatImage[]>());
  const images = () => attachments().get(key()) ?? [];
  function writeImages(owner: string, items: ChatImage[]) {
    if (!items.length && !attachments().has(owner)) return;
    const next = new Map(attachments());
    if (items.length) next.set(owner, items);
    else next.delete(owner);
    attachments.set(next);
  }

  const queues = signal(new Map<string, QueuedMessage[]>());
  let nextId = 0;
  const queued = () => queues().get(key()) ?? [];
  function setQueue(owner: string, items: QueuedMessage[]) {
    const next = new Map(queues());
    if (items.length) next.set(owner, items);
    else next.delete(owner);
    queues.set(next);
  }

  function requeue(owner: string, item: QueuedMessage | Omit<QueuedMessage, "id">) {
    const head = "id" in item ? item : { ...item, id: ++nextId };
    setQueue(owner, [head, ...(queues().get(owner) ?? [])]);
  }

  function write(owner: string, text: string) {
    const current = texts();
    if ((current.get(owner) ?? "") === text) return;
    const next = new Map(current);
    if (text) next.set(owner, text);
    else next.delete(owner);
    texts.set(next);
  }

  const read = () => texts().get(key()) ?? "";
  const draft: Signal<string> = Object.assign(read, {
    set: (text: string) => write(key(), text),
    update: (change: (text: string) => string) => write(key(), change(read())),
  });

  return {
    draft,
    key,
    queued,
    images,
    setImages: (items: ChatImage[]) => writeImages(key(), items),
    beginImageRead() {
      const owner = key();
      const before = attachments().get(owner);
      return {
        current: before ?? [],
        apply(items: ChatImage[]) {
          // 文件选择与读取可能跨过切换会话、重新编辑或发送失败回填。
          if (owner === key() && attachments().get(owner) === before) writeImages(owner, items);
        },
      };
    },
    clear() {
      draft.set("");
      writeImages(key(), []);
    },
    enqueue(text: string, images: ChatImage[]) {
      setQueue(key(), [...queued(), { id: ++nextId, text, images }]);
    },
    updateQueued(id: number, patch: Partial<Pick<QueuedMessage, "text" | "mode" | "editingText" | "submitting">>) {
      setQueue(key(), queued().map((item) => item.id === id ? { ...item, ...patch } : item));
    },
    // pi 的确认可能晚于切换会话或首发草稿迁移。队列 ID 在工作台内唯一。
    finishSubmission(id: number, accepted: boolean) {
      for (const [owner, items] of queues()) {
        if (!items.some((item) => item.id === id)) continue;
        setQueue(owner, accepted ? items.filter((item) => item.id !== id)
          : items.map((item) => item.id === id ? { ...item, submitting: false } : item));
        return;
      }
    },
    remove(id: number) {
      setQueue(key(), queued().filter((item) => item.id !== id || item.submitting));
    },
    requeue,
    // 发送失败时按发起位置还原，不覆盖用户在等待期间新写的内容。
    restore(owner: string, text: string, images: ChatImage[]) {
      if (!texts().has(owner) && !attachments().has(owner)) {
        write(owner, text);
        writeImages(owner, images);
      } else if (!text.trimStart().startsWith("/")) {
        requeue(owner, { text, images });
      }
    },
    // 首发完成时可能已在另一会话，不能从当前输入框取草稿。
    adopt(projectId: string, id: string) {
      const owner = `new:${projectId}`;
      const target = sessionKey(id);
      const items = queues().get(owner);
      if (items?.length) {
        setQueue(target, [...(queues().get(target) ?? []), ...items]);
        setQueue(owner, []);
      }
      const text = texts().get(owner) ?? "";
      const attached = attachments().get(owner) ?? [];
      if (!text && !attached.length) return;
      if (texts().has(target) || attachments().has(target)) requeue(target, { text, images: attached });
      else {
        write(target, text);
        writeImages(target, attached);
      }
      write(owner, "");
      writeImages(owner, []);
    },
    forget(id: string) {
      write(sessionKey(id), "");
      writeImages(sessionKey(id), []);
      setQueue(sessionKey(id), []);
    },
    hasDraft(id: string) {
      const owner = sessionKey(id);
      return (
        !!texts().get(owner)?.trim() ||
        (attachments().get(owner)?.length ?? 0) > 0 ||
        (queues().get(owner)?.length ?? 0) > 0
      );
    },
  };
}
