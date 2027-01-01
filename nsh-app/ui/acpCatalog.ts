import { signal } from "nsh";
import { supportsChatAcpProtocol, type AcpPreview, type AcpToolInfo, type AcpToolState, type PideckApi } from "./api";

export function acpDefaultModel(tool: AcpToolInfo, preview = tool.sessionPreview) {
  const lookup = (id?: string | null) => preview?.models.find((m) => m.id === id);
  return lookup(tool.defaultModelId) ?? lookup(preview?.defaultModelId) ?? null;
}

// settings.get 也会在打开设置和修改无关偏好时执行。每个启用的启动配置只自动探测一次。
export function createAcpCatalog(api: PideckApi, publish: (id: string, preview: AcpPreview) => void) {
  type Job = { id: string; revision: string; status: "loading" | "ready" | "failed" };
  const jobs = signal(new Map<string, Job>());
  const queue: Job[] = [];
  let running = 0;

  function drain() {
    while (running < 2 && queue.length) {
      const job = queue.shift()!;
      if (jobs().get(job.id) !== job) continue;
      running++;
      void run(job);
    }
  }

  async function run(job: Job) {
    try {
      const preview = await api.acpRefreshModels!(job.id, job.revision);
      if (jobs().get(job.id) !== job) return;
      publish(job.id, preview);
      job.status = "ready";
    } catch {
      job.status = "failed";
    } finally {
      running--;
      if (jobs().get(job.id) === job) jobs.set(new Map(jobs()));
      drain();
    }
  }

  function enqueue(id: string, revision: string) {
    const job: Job = { id, revision, status: "loading" };
    jobs.set(new Map(jobs()).set(id, job));
    queue.push(job);
    drain();
  }

  return {
    sync(acp: AcpToolState) {
      if (!api.acpRefreshModels) return;
      const active = new Set<string>();
      for (const tool of acp.tools) {
        const revision = tool.sessionPreview?.revision;
        if (!acp.enabled || !tool.enabled || !revision || tool.status === "missing" || !supportsChatAcpProtocol(tool.protocol)) continue;
        active.add(tool.id);
        if (jobs().get(tool.id)?.revision !== revision) enqueue(tool.id, revision);
      }
      if (jobs().size > active.size) jobs.set(new Map([...jobs()].filter(([id]) => active.has(id))));
    },
    status: (id: string) => jobs().get(id)?.status,
    refresh(id: string) {
      const job = jobs().get(id);
      if (job && job.status !== "loading") enqueue(id, job.revision);
    },
  };
}
