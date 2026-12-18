//! 一键排版（oneKeyEditor）跨平台桌面版。
//!
//! 架构：
//! - `formatter`：Rust 实现的“快速格式化 / 一键排版”核心排版引擎；
//! - `commands`：Tauri 命令，负责排版调用、文件读写、系统剪贴板与程序信息；
//! - `web/`：原生 HTML/CSS/JS 前端，提供所见即所得编辑区、源码模式、预览模式与工具栏。

pub mod commands;
pub mod formatter;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            commands::format_article,
            commands::open_html_file,
            commands::save_html_file,
            commands::read_clipboard,
            commands::write_clipboard,
            commands::app_info,
        ])
        .run(tauri::generate_context!())
        .expect("启动一键排版主程序失败");
}
