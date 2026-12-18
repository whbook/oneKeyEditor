//! Tauri 命令：排版、文件读写与程序信息。

use std::path::PathBuf;
use std::sync::mpsc::Sender;

use serde::Serialize;
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

use crate::formatter::{format_article as run_format, FormatRequest, FormatResult};

/// 调用 Rust 侧“一键排版”核心引擎。
#[tauri::command]
pub fn format_article(request: FormatRequest) -> FormatResult {
    run_format(&request)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub name: &'static str,
    pub version: &'static str,
    pub engine: &'static str,
}

#[tauri::command]
pub fn app_info() -> AppInfo {
    AppInfo {
        name: "一键排版",
        version: env!("CARGO_PKG_VERSION"),
        engine: "Tauri 2 + Rust",
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedFile {
    pub path: String,
    pub name: String,
    pub content: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardData {
    /// 剪贴板里的 HTML 富文本（例如从网页、Word 中复制的文章）。
    pub html: Option<String>,
    /// 剪贴板里的纯文本（退化为普通文本时使用）。
    pub text: Option<String>,
}

/// 直接通过原生系统剪贴板读取富文本或纯文本，避免 WebView 弹出剪贴板权限提示。
#[tauri::command]
pub fn read_clipboard() -> Result<ClipboardData, String> {
    use clipboard_rs::{Clipboard, ClipboardContext};

    let ctx = ClipboardContext::new().map_err(|e| format!("无法访问系统剪贴板：{e}"))?;
    let html = ctx
        .get_html()
        .ok()
        .filter(|html| !html.trim().is_empty());
    let text = ctx
        .get_text()
        .ok()
        .filter(|text| !text.trim().is_empty());

    if html.is_none() && text.is_none() {
        return Err("剪贴板中没有可粘贴的文本或 HTML 内容".to_string());
    }
    Ok(ClipboardData { html, text })
}

/// 把排版后的文章以 HTML + 纯文本两种格式同时写入系统剪贴板。
///
/// 粘贴到 Word / 网页 / 邮件等富文本目标时保留排版与图片，粘贴到纯文本编辑器时得到干净的纯文本。
#[tauri::command]
pub fn write_clipboard(html: String, text: String) -> Result<(), String> {
    use clipboard_rs::{Clipboard, ClipboardContent, ClipboardContext};

    let mut contents: Vec<ClipboardContent> = Vec::new();
    if !text.trim().is_empty() {
        contents.push(ClipboardContent::Text(text));
    }
    if !html.trim().is_empty() {
        contents.push(ClipboardContent::Html(html));
    }
    if contents.is_empty() {
        return Err("没有可复制的内容".to_string());
    }

    let ctx = ClipboardContext::new().map_err(|e| format!("无法访问系统剪贴板：{e}"))?;
    ctx.set(contents)
        .map_err(|e| format!("写入剪贴板失败：{e}"))
}

/// 在后台线程等待模态文件对话框回调的结果。
///
/// `tauri-plugin-dialog` 的异步回调风格 API 在 Windows / macOS / Linux 上行为一致，
/// 避免了阻塞式 API 在 macOS 主线程上的限制。
async fn wait_for<T: Send + 'static>(
    schedule: impl FnOnce(Sender<T>) + Send + 'static,
) -> Result<Option<T>, String> {
    let (tx, rx) = std::sync::mpsc::channel::<T>();
    schedule(tx);
    tauri::async_runtime::spawn_blocking(move || rx.recv().ok())
        .await
        .map_err(|e| format!("等待文件对话框失败：{e}"))
}

/// 打开一个本地 HTML 文件，返回文件内容供前端载入编辑区。
#[tauri::command]
pub async fn open_html_file(app: AppHandle) -> Result<Option<OpenedFile>, String> {
    let picked = wait_for(move |tx| {
        app.dialog()
            .file()
            .add_filter("HTML 文件", &["html", "htm"])
            .add_filter("所有文件", &["*"])
            .pick_file(move |file_path| {
                let _ = tx.send(file_path);
            });
    })
    .await?;

    let Some(file_path) = picked.flatten() else {
        return Ok(None);
    };
    let path: PathBuf = file_path
        .into_path()
        .map_err(|e| format!("无效的文件路径：{e}"))?;
    let content = std::fs::read_to_string(&path).map_err(|e| format!("读取文件失败：{e}"))?;
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_else(|| "未命名.html".to_string());

    Ok(Some(OpenedFile {
        path: path.to_string_lossy().to_string(),
        name,
        content,
    }))
}

/// 把导出的完整 HTML 文档保存到用户选择的位置，返回保存路径。
#[tauri::command]
pub async fn save_html_file(
    app: AppHandle,
    content: String,
    suggested_name: Option<String>,
) -> Result<Option<String>, String> {
    let file_name = suggested_name.unwrap_or_else(|| "article.html".to_string());
    let picked = wait_for(move |tx| {
        app.dialog()
            .file()
            .add_filter("HTML 文件", &["html", "htm"])
            .set_file_name(file_name)
            .save_file(move |file_path| {
                let _ = tx.send(file_path);
            });
    })
    .await?;

    let Some(file_path) = picked.flatten() else {
        return Ok(None);
    };
    let path: PathBuf = file_path
        .into_path()
        .map_err(|e| format!("无效的文件路径：{e}"))?;
    std::fs::write(&path, content.as_bytes()).map_err(|e| format!("写入文件失败：{e}"))?;

    Ok(Some(path.to_string_lossy().to_string()))
}
