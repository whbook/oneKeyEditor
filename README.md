# 一键排版

一键排版（oneKeyEditor）是一个桌面文章排版工具。把从网页、Word 或其他编辑器复制来的文章整理成段落统一的正文，方便继续修改和发布。

程序使用 Tauri 2、Rust 和原生 HTML/CSS/JavaScript，不需要单独的前端构建步骤。Windows 上可以打出一个单独的安装程序。

## 功能

- 设计、HTML 源码、预览三种模式可以随时切换。
- 快速格式化会去掉杂乱的颜色、加粗和链接样式，整理成段落，并把全角字符转为半角。中文全角逗号、冒号会保留。
- 格式化时可以选择保留表格、给图片加边框并居中，也可以在段首加上两个全角空格。
- 工具栏可以设置标题、字体、字号、颜色、对齐和列表，也能插入表格、图片、链接和分隔线。
- 内置常见错别字检查，以及简体、繁体互转。
- 可以打开、保存 HTML 文件，也可以从剪贴板粘贴文章、把排好的结果复制出去。

## 环境

开发或自行打包需要：

- Node.js 18 或更高版本
- Rust 1.77 或更高版本（含 cargo）
- Windows 10/11 建议已安装 [WebView2](https://developer.microsoft.com/microsoft-edge/webview2/)。较新的系统通常已经自带。

在 macOS 或 Linux 上编译时，还需要安装 [Tauri 对应系统的依赖](https://tauri.app/start/prerequisites/)。

## 开发

```bash
npm install
npm run dev
```

`npm run dev` 会启动带热更新的桌面窗口。界面文件在 `web/`，改完保存即可看到变化。排版核心在 `src-tauri/src/formatter.rs`，改动后需要重新编译。

## 测试

```bash
npm test
```

这会运行排版引擎的 Rust 单元测试。

## 打包

```bash
npm run build
```

Windows 上会生成 NSIS 安装程序，路径类似：

```text
src-tauri/target/release/bundle/nsis/一键排版_1.0.0_x64-setup.exe
```

安装程序使用简体中文，安装到当前用户。本机已经有 WebView2 时可以直接安装；没有时，安装过程会再下载运行库。

只编译可执行文件、不打安装包：

```bash
npm run build:debug
```

发布版可执行文件在 `src-tauri/target/release/onekeyeditor.exe`。

## 目录

```text
web/                  界面、样式和前端逻辑
web/data/             错别字词表与简繁对照表
src-tauri/src/        Rust 程序与排版引擎
src-tauri/icons/      应用图标
app-icon.png          图标源文件
```

## 联系

陕西龙脉云信息科技有限公司

- 电话：400-8580933
- 邮箱：system@longmaiyun.cn
