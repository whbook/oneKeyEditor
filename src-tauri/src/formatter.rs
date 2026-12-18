//! “一键排版”核心排版引擎。
//!
//! 原版 oneKeyEditor 是在 IE 里通过 `innerText` 把富文本降级为纯文本后逐行重排的：
//! 表格与图片先被替换成 `#FormatTableID_n#` / `#FormatImgID_n#` 占位符，
//! 其余内容则被拆行、全角转半角、丢弃空白行并重新包成 `<p>` 段落，最后再把图片
//! 居中加边框、把表格原样放回。
//!
//! 这里把这段文本处理逻辑完整地用 Rust 重写，前端只负责 DOM 层面的占位符替换与还原调用，
//! 核心算法与 HTML 转义都在 Rust 侧完成，并带有完整的单元测试。

use serde::{Deserialize, Serialize};

/// 从编辑区抽取出的一张图片。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ImageItem {
    pub src: String,
    pub alt: String,
    pub width: String,
    pub height: String,
}

/// “快速格式化”的三个可选项，与原版界面上的复选框一一对应。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FormatOptions {
    /// 保留表格：表格及其内部内容原封不动地保留。
    pub keep_tables: bool,
    /// 图片加边框：还原图片时加上 `border="1"`。
    pub image_border: bool,
    /// 段前加空格：在每段文字前加两个全角空格（U+3000）。
    pub paragraph_indent: bool,
}

impl Default for FormatOptions {
    fn default() -> Self {
        Self {
            keep_tables: true,
            image_border: true,
            paragraph_indent: false,
        }
    }
}

/// 前端提交给排版引擎的请求。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FormatRequest {
    /// 编辑区 `innerText`（表格与图片已被替换成占位符）。
    pub text: String,
    /// 被抽取出的图片列表，下标与 `#FormatImgID_n#` 中的 n 对应。
    pub images: Vec<ImageItem>,
    /// 被抽取出的表格 `outerHTML` 列表，下标与 `#FormatTableID_n#` 中的 n 对应。
    pub tables: Vec<String>,
    pub options: FormatOptions,
}

/// 排版结果及统计信息。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FormatResult {
    pub html: String,
    pub paragraphs: usize,
    pub images: usize,
    pub tables: usize,
}

impl Default for FormatRequest {
    fn default() -> Self {
        Self {
            text: String::new(),
            images: Vec::new(),
            tables: Vec::new(),
            options: FormatOptions::default(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Placeholder {
    Image(usize),
    Table(usize),
}

/// 全角转半角。
///
/// 与原版 `DBC2SBC` 完全一致：把 U+FF01..U+FF5C（`！` 到 `｜`）整体左移 0xFEE0（65248），
/// 但保留中文全角逗号 `，` 和冒号 `：` 不转换。
pub fn dbc2sbc(input: &str) -> String {
    const OFFSET: u32 = 65248;
    input
        .chars()
        .map(|ch| {
            let code = ch as u32;
            if (65281..65373).contains(&code) && code != 65292 && code != 65306 {
                char::from_u32(code - OFFSET).unwrap_or(ch)
            } else {
                ch
            }
        })
        .collect()
}

/// 转义正文文本中的 HTML 特殊字符，避免用户文章里的 `<`、`>`、`&` 被当作标签解析。
fn escape_text(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 8);
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            _ => out.push(ch),
        }
    }
    out
}

/// 转义 HTML 属性值中的特殊字符。
fn escape_attr(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 8);
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '"' => out.push_str("&quot;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            _ => out.push(ch),
        }
    }
    out
}

/// 在一行文本中查找下一个占位符，返回（起始字节偏移，结束字节偏移，占位符类型）。
///
/// 支持占位符出现在行内任意位置，例如 `前文#FormatImgID_0#后文`。
fn find_token(line: &str, from: usize) -> Option<(usize, usize, Placeholder)> {
    const MARKER: &str = "#Format";
    const IMG_PREFIX: &str = "#FormatImgID_";
    const TABLE_PREFIX: &str = "#FormatTableID_";

    let mut search = from;
    while search < line.len() {
        let rel = line[search..].find(MARKER)?;
        let start = search + rel;
        let rest = &line[start..];

        let (prefix_len, is_image) = if rest.starts_with(IMG_PREFIX) {
            (IMG_PREFIX.len(), Some(true))
        } else if rest.starts_with(TABLE_PREFIX) {
            (TABLE_PREFIX.len(), Some(false))
        } else {
            (0, None)
        };

        if let Some(is_image) = is_image {
            let num_start = start + prefix_len;
            if let Some(hash_rel) = line[num_start..].find('#') {
                let digits = &line[num_start..num_start + hash_rel];
                if !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()) {
                    if let Ok(index) = digits.parse::<usize>() {
                        let end = num_start + hash_rel + 1;
                        let kind = if is_image {
                            Placeholder::Image(index)
                        } else {
                            Placeholder::Table(index)
                        };
                        return Some((start, end, kind));
                    }
                }
            }
        }

        // 当前 #Format 不是合法占位符，跳过它继续向后找。
        search = start + MARKER.len();
    }
    None
}

/// 把一段普通文字包装成 `<p>` 段落并追加到输出块列表。
fn push_paragraph(blocks: &mut Vec<String>, text: &str, indent: bool, count: &mut usize) {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return;
    }
    let escaped = escape_text(trimmed);
    if indent {
        blocks.push(format!("<p>　　{escaped}</p>"));
    } else {
        blocks.push(format!("<p>{escaped}</p>"));
    }
    *count += 1;
}

/// 还原一张图片：默认居中，可选的 1 像素边框与原版输出保持一致。
fn render_image(img: &ImageItem, border: bool) -> String {
    let mut out = String::from("<center><img src=\"");
    out.push_str(&escape_attr(&img.src));
    out.push_str("\" alt=\"");
    out.push_str(&escape_attr(&img.alt));
    out.push('"');

    let width = img.width.trim();
    if !width.is_empty() {
        out.push_str(" width=\"");
        out.push_str(&escape_attr(width));
        out.push('"');
    }
    let height = img.height.trim();
    if !height.is_empty() {
        out.push_str(" height=\"");
        out.push_str(&escape_attr(height));
        out.push('"');
    }
    if border {
        out.push_str(" border=\"1\"");
    }
    out.push_str("></center>");
    out
}

fn emit_line(
    line: &str,
    req: &FormatRequest,
    blocks: &mut Vec<String>,
    paragraphs: &mut usize,
    images_out: &mut usize,
    tables_out: &mut usize,
) {
    let opts = &req.options;
    let mut cursor = 0usize;

    while let Some((start, end, kind)) = find_token(line, cursor) {
        if start > cursor {
            push_paragraph(
                blocks,
                &line[cursor..start],
                opts.paragraph_indent,
                paragraphs,
            );
        }

        match kind {
            Placeholder::Image(index) => {
                if let Some(img) = req.images.get(index) {
                    blocks.push(render_image(img, opts.image_border));
                    *images_out += 1;
                }
            }
            Placeholder::Table(index) => {
                if opts.keep_tables {
                    if let Some(table) = req.tables.get(index) {
                        let table = table.trim();
                        if !table.is_empty() {
                            blocks.push(table.to_string());
                            *tables_out += 1;
                        }
                    }
                }
            }
        }

        cursor = end;
    }

    if cursor < line.len() {
        push_paragraph(
            blocks,
            &line[cursor..],
            opts.paragraph_indent,
            paragraphs,
        );
    }
}

/// 执行“快速格式化 / 一键排版”。
///
/// 输出示例（默认选项 + 段前空格关闭）：
/// ```text
/// <p>　　第一段</p>
/// <center><img src="pic.jpg" alt="" width="200" height="100" border="1"></center>
/// <table>...</table>
/// ```
pub fn format_article(req: &FormatRequest) -> FormatResult {
    // 统一换行符，再按原版规则做全角转半角。
    let normalized = req.text.replace("\r\n", "\n").replace('\r', "\n");
    let normalized = dbc2sbc(&normalized);

    let mut blocks: Vec<String> = Vec::new();
    let mut paragraphs = 0usize;
    let mut images_out = 0usize;
    let mut tables_out = 0usize;

    for raw_line in normalized.split('\n') {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        emit_line(
            line,
            req,
            &mut blocks,
            &mut paragraphs,
            &mut images_out,
            &mut tables_out,
        );
    }

    FormatResult {
        html: blocks.join("\n"),
        paragraphs,
        images: images_out,
        tables: tables_out,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req(text: &str) -> FormatRequest {
        FormatRequest {
            text: text.to_string(),
            ..Default::default()
        }
    }

    fn img() -> ImageItem {
        ImageItem {
            src: "https://example.com/a.jpg".into(),
            alt: "示例".into(),
            width: "200".into(),
            height: "100".into(),
        }
    }

    #[test]
    fn dbc2sbc_matches_original_rules() {
        assert_eq!(
            dbc2sbc("ＡＢＣ１２３！，：ｘ｜"),
            "ABC123!，：x|",
            "全角字母数字与标点转半角，但全角逗号和冒号保持不变"
        );
        assert_eq!(dbc2sbc("中文。内容"), "中文。内容");
        assert_eq!(dbc2sbc("　全角空格不变　"), "　全角空格不变　");
    }

    #[test]
    fn formats_paragraphs_and_drops_blank_lines() {
        let r = req("第一段\r\n\r\n  第二段  \n第三段");
        let out = format_article(&r);
        assert_eq!(
            out.html,
            "<p>第一段</p>\n<p>第二段</p>\n<p>第三段</p>"
        );
        assert_eq!(out.paragraphs, 3);
        assert_eq!(out.images, 0);
        assert_eq!(out.tables, 0);
    }

    #[test]
    fn paragraph_indent_adds_two_full_width_spaces() {
        let mut r = req("第一段\n第二段");
        r.options.paragraph_indent = true;
        let out = format_article(&r);
        assert_eq!(out.html, "<p>　　第一段</p>\n<p>　　第二段</p>");
        assert_eq!(out.paragraphs, 2);
    }

    #[test]
    fn converts_full_width_to_half_width_inside_paragraphs() {
        let out = format_article(&req("第１段：测试，完成！"));
        assert_eq!(out.html, "<p>第1段：测试，完成!</p>");
    }

    #[test]
    fn escapes_html_special_characters_in_text() {
        let out = format_article(&req("a < b & c > d \"quoted\""));
        assert_eq!(
            out.html,
            "<p>a &lt; b &amp; c &gt; d \"quoted\"</p>"
        );
    }

    #[test]
    fn restores_images_with_border_and_tables() {
        let mut r = req("开头\n#FormatImgID_0#\n#FormatTableID_0#\n结尾");
        r.images = vec![img()];
        r.tables = vec!["<table><tr><td>内容</td></tr></table>".into()];
        let out = format_article(&r);
        assert_eq!(
            out.html,
            "<p>开头</p>\n\
             <center><img src=\"https://example.com/a.jpg\" alt=\"示例\" width=\"200\" height=\"100\" border=\"1\"></center>\n\
             <table><tr><td>内容</td></tr></table>\n\
             <p>结尾</p>"
        );
        assert_eq!(out.paragraphs, 2);
        assert_eq!(out.images, 1);
        assert_eq!(out.tables, 1);
    }

    #[test]
    fn image_border_can_be_removed() {
        let mut r = req("#FormatImgID_0#");
        r.images = vec![img()];
        r.options.image_border = false;
        let out = format_article(&r);
        assert_eq!(
            out.html,
            "<center><img src=\"https://example.com/a.jpg\" alt=\"示例\" width=\"200\" height=\"100\"></center>"
        );
    }

    #[test]
    fn image_without_dimensions_omits_size_attributes() {
        let mut r = req("#FormatImgID_0#");
        r.images = vec![ImageItem {
            src: "a.png".into(),
            alt: String::new(),
            width: String::new(),
            height: String::new(),
        }];
        let out = format_article(&r);
        assert_eq!(
            out.html,
            "<center><img src=\"a.png\" alt=\"\" border=\"1\"></center>"
        );
    }

    #[test]
    fn image_attributes_are_escaped() {
        let mut r = req("#FormatImgID_0#");
        r.images = vec![ImageItem {
            src: "https://example.com/a.jpg?x=1&y=\"2\"".into(),
            alt: "<图>".into(),
            width: "200".into(),
            height: "100".into(),
        }];
        let out = format_article(&r);
        assert_eq!(
            out.html,
            "<center><img src=\"https://example.com/a.jpg?x=1&amp;y=&quot;2&quot;\" alt=\"&lt;图&gt;\" width=\"200\" height=\"100\" border=\"1\"></center>"
        );
    }

    #[test]
    fn inline_placeholder_splits_surrounding_text_into_paragraphs() {
        let mut r = req("前文#FormatImgID_0#后文");
        r.images = vec![img()];
        let out = format_article(&r);
        assert_eq!(
            out.html,
            "<p>前文</p>\n\
             <center><img src=\"https://example.com/a.jpg\" alt=\"示例\" width=\"200\" height=\"100\" border=\"1\"></center>\n\
             <p>后文</p>"
        );
        assert_eq!(out.paragraphs, 2);
        assert_eq!(out.images, 1);
    }

    #[test]
    fn inline_table_placeholder_keeps_order() {
        let mut r = req("上面\n#FormatTableID_0#\n下面");
        r.tables = vec!["<table><tr><td>A</td></tr></table>".into()];
        let out = format_article(&r);
        assert_eq!(
            out.html,
            "<p>上面</p>\n<table><tr><td>A</td></tr></table>\n<p>下面</p>"
        );
        assert_eq!(out.tables, 1);
    }

    #[test]
    fn table_placeholder_is_dropped_when_keep_tables_disabled() {
        let mut r = req("上面\n#FormatTableID_0#\n下面");
        r.tables = vec!["<table><tr><td>A</td></tr></table>".into()];
        r.options.keep_tables = false;
        let out = format_article(&r);
        assert_eq!(out.html, "<p>上面</p>\n<p>下面</p>");
        assert_eq!(out.tables, 0);
    }

    #[test]
    fn missing_image_index_is_ignored() {
        let r = req("前文\n#FormatImgID_3#\n后文");
        let out = format_article(&r);
        assert_eq!(out.html, "<p>前文</p>\n<p>后文</p>");
        assert_eq!(out.images, 0);
    }

    #[test]
    fn malformed_placeholder_is_kept_as_plain_text() {
        let out = format_article(&req("正文#FormatImgID_abc#结束"));
        assert_eq!(out.html, "<p>正文#FormatImgID_abc#结束</p>");
    }

    #[test]
    fn empty_input_produces_empty_output() {
        let out = format_article(&req(" \n　\n\t\n"));
        assert_eq!(out.html, "");
        assert_eq!(out.paragraphs, 0);
    }

    #[test]
    fn literal_placeholder_like_text_is_safe() {
        // 正文里出现 `#FormatXXX#` 但不是合法占位符时应当作为普通文字保留并转义。
        let out = format_article(&req("价格 #FormatPrice_0# <b>不是标签</b>"));
        assert_eq!(
            out.html,
            "<p>价格 #FormatPrice_0# &lt;b&gt;不是标签&lt;/b&gt;</p>"
        );
    }
}
