//! PiDeck 的 NSH 原生核心（nshm）。
//!
//! TSX 通过 `import { Core } from "pideck-core"` 调用这里的模块；
//! 领域实现按域放在同目录的独立文件里，本文件只做导出与线程切换。

use nsh_core::prelude::*;

mod acp;
mod ai_workflows;
mod catalog;
mod chat;
mod codes;
mod commerce;
mod config_sync;
mod editors;
mod export;
mod files;
mod fonts;
mod git;
mod history;
mod imports;
mod index;
mod memory;
mod model;
mod model_config;
mod network;
mod paste;
mod paths;
mod pi_resources;
mod plugin_records;
mod settings;
mod store;
mod terminal;
mod todo;
mod turn_notice;
mod updater;
mod watch;
mod workspace;

#[native_module("pideck-core")]
fn native(registry: &mut Registry) {
    registry.module::<Core>();
}

/// PiDeck 原生能力入口。
#[module]
pub struct Core;

#[module]
impl Core {
    /// 按 `route` 分派本地数据查询；`body` 为 JSON 字符串，返回 JSON 字符串。
    ///
    /// 所有文件系统与 JSON 解析都放到阻塞线程池，避免占用 UI 引擎线程。
    pub async fn request(route: String, body: String) -> Result<String, String> {
        blocking(move || store::dispatch(&route, &body))
            .await
            .map_err(|e| format!("原生任务执行失败: {e}"))?
    }
}
