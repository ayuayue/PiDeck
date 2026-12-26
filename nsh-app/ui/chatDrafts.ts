import { signal, type Signal } from "nsh";

export interface QueuedMessage {
  id: number;
  text: string;
}

/** 草稿只在工作台内存中保存。首页和未落盘的新会话共用项目草稿，已有会话按稳定 ID 隔离。 */
export function createChatDrafts(projectId: () => string | null, sessionId: () => string | null) {
  const texts = signal(new Map<string, string>());
  const sessionKey = (id: string) => `session:${id}`;
  const key = () => {
    const id = sessionId();
    return id ? sessionKey(id) : `new:${projectId() ?? ""}`;
  };

  const queues = signal(new Map<string, QueuedMessage[]>());
  let nextId = 0;
  const queued = () => queues().get(key()) ?? [];
  function setQueue(owner: string, items: QueuedMessage[]) {
    const next = new Map(queues());
    if (items.length) next.set(owner, items);
    else next.delete(owner);
    queues.set(next);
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
    enqueue(text: string) {
      setQueue(key(), [...queued(), { id: ++nextId, text }]);
    },
    remove(id: number) {
      setQueue(key(), queued().filter((item) => item.id !== id));
    },
    requeue(owner: string, item: QueuedMessage) {
      setQueue(owner, [item, ...(queues().get(owner) ?? [])]);
    },
    // 发送失败时按发起位置还原，不覆盖用户在等待期间新写的内容。
    restore(owner: string, text: string) {
      if (!texts().has(owner)) write(owner, text);
    },
    // 首轮结算时用户可能已经写好下一条，把它一起带到正式会话。
    adopt(id: string) {
      const items = queued();
      if (items.length) {
        setQueue(sessionKey(id), [...(queues().get(sessionKey(id)) ?? []), ...items]);
        setQueue(key(), []);
      }
      const text = read();
      if (!text) return;
      write(sessionKey(id), text);
      draft.set("");
    },
    forget(id: string) {
      write(sessionKey(id), "");
      setQueue(sessionKey(id), []);
    },
  };
}
