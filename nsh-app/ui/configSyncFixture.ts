import type { PideckApi } from "./api";

// Only virtual paths and invented names. Never delegate to desktop dialogs, Core or GitHub.
export function fixtureConfigSync(): Pick<PideckApi, "pickConfigPath" | "configSync"> {
  const output = "C:\\fixture\\new-config.json";
  const backup = "C:\\fixture\\backup.json";
  let exported = false;
  let revision = "";
  let sequence = 0;
  return {
    pickConfigPath: async action => action === "export" ? output : backup,
    async configSync(req) {
      const online = req.action === "pull" || req.action === "push";
      if (online) {
        if ("repository" in req || !req.token || req.path || !req.providers || !req.auth || req.preferences) throw Error("同步范围错误");
        if (req.token === "fixture-slow") await new Promise(resolve => setTimeout(resolve, 600));
        if (req.token === "fixture-error") throw Error("无法读取远端快照");
        if (req.token === "fixture-new" && req.action === "pull") throw Error("未找到 PiDeck 同步 Gist，请先在原设备上传");
      } else if (req.token || req.path !== (req.action === "export" ? output : backup)) throw Error("文件选择错误");
      if (req.action === "export") {
        if (req.revision || req.overwrite || exported) throw Error("文件已存在，请选择新文件");
        exported = true;
      } else if (req.revision === undefined) {
        if (req.overwrite) throw Error("预览不允许覆盖");
        revision = `snapshot-${++sequence}`;
      } else if (!revision || req.revision !== revision) throw Error("请重新预览");
      const reading = req.action === "pull" || req.action === "import";
      const plain = req.action === "import" && !req.password;
      const providers = req.providers && !plain ? 1 : 0;
      const auth = req.auth && !plain ? 1 : 0;
      return {
        revision, providers, auth, preferences: req.preferences, remoteExists: online && req.token !== "fixture-new",
        added: reading && providers ? ["供应商：Aurora"] : [],
        conflicts: reading ? [...(auth ? ["凭证：Orion"] : []), ...(req.preferences ? ["偏好：主题"] : [])] : [],
      };
    },
  };
}
