//! Self-contained HTML rendering for hosted task reports.
//!
//! One finished run becomes one single-file HTML document with inline CSS and
//! no external scripts or stylesheets. Every piece of untrusted text is HTML
//! escaped, and links are limited to `https://`, `http://`, and `mailto:` so
//! hosting a report can never introduce script execution.

use chrono::{DateTime, Datelike, Utc};

use crate::notify::{
    RunNotificationPayload, format_duration, format_finished_at, is_english, localized,
    trigger_label,
};
use crate::opencode::{ReportResult, TableResult};

/// Escapes text for HTML text and double-quoted attribute contexts.
fn escape_html(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

fn push_escaped_char(out: &mut String, ch: char) {
    match ch {
        '&' => out.push_str("&amp;"),
        '<' => out.push_str("&lt;"),
        '>' => out.push_str("&gt;"),
        '"' => out.push_str("&quot;"),
        '\'' => out.push_str("&#39;"),
        _ => out.push(ch),
    }
}

fn allowed_link(url: &str) -> bool {
    let trimmed = url.trim();
    if trimmed.is_empty() || trimmed.chars().any(|ch| ch.is_whitespace() || ch.is_control()) {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    let rest = if let Some(rest) = lower.strip_prefix("https://") {
        rest
    } else if let Some(rest) = lower.strip_prefix("http://") {
        rest
    } else if let Some(rest) = lower.strip_prefix("mailto:") {
        rest
    } else {
        return false;
    };
    !rest.is_empty()
}

fn render_inline(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    render_inline_chars(&chars)
}

fn find_double_close(chars: &[char], start: usize, delim: char) -> Option<usize> {
    let mut index = start;
    while index + 1 < chars.len() {
        if chars[index] == '\\' {
            index += 2;
            continue;
        }
        if chars[index] == delim && chars[index + 1] == delim {
            return Some(index);
        }
        index += 1;
    }
    None
}

fn find_link_end(chars: &[char], open: usize) -> Option<usize> {
    let mut depth = 1usize;
    let mut index = open + 1;
    while index < chars.len() {
        if chars[index] == '\\' {
            index += 2;
            continue;
        }
        if chars[index] == '(' {
            depth += 1;
        } else if chars[index] == ')' {
            depth -= 1;
            if depth == 0 {
                return Some(index);
            }
        }
        index += 1;
    }
    None
}

fn find_single_close(chars: &[char], start: usize, delim: char) -> Option<usize> {
    let mut index = start;
    while index < chars.len() {
        if chars[index] == '\\' {
            index += 2;
            continue;
        }
        if chars[index] == delim && (index + 1 >= chars.len() || chars[index + 1] != delim) {
            return Some(index);
        }
        index += 1;
    }
    None
}

fn render_inline_chars(chars: &[char]) -> String {
    let mut out = String::new();
    let mut index = 0usize;
    while index < chars.len() {
        let ch = chars[index];
        if ch == '\\'
            && index + 1 < chars.len()
            && chars[index + 1].is_ascii_punctuation()
        {
            push_escaped_char(&mut out, chars[index + 1]);
            index += 2;
            continue;
        }
        if ch == '`' {
            if let Some(close) = (index + 1..chars.len()).find(|&i| chars[i] == '`') {
                let inner: String = chars[index + 1..close].iter().collect();
                out.push_str("<code>");
                out.push_str(&escape_html(&inner));
                out.push_str("</code>");
                index = close + 1;
                continue;
            }
        }
        if ch == '[' {
            if let Some(close_rel) = chars[index + 1..].iter().position(|&c| c == ']') {
                let close = index + 1 + close_rel;
                if close + 1 < chars.len() && chars[close + 1] == '(' {
                    if let Some(paren_end) = find_link_end(chars, close + 1) {
                        let label_slice = &chars[index + 1..close];
                        let url: String = chars[close + 2..paren_end].iter().collect();
                        if allowed_link(&url) {
                            let label = render_inline_chars(label_slice);
                            out.push_str("<a href=\"");
                            out.push_str(&escape_html(url.trim()));
                            out.push_str("\" rel=\"noopener noreferrer\" target=\"_blank\">");
                            if label.is_empty() {
                                out.push_str(&escape_html(url.trim()));
                            } else {
                                out.push_str(&label);
                            }
                            out.push_str("</a>");
                        } else {
                            out.push_str(&render_inline_chars(label_slice));
                        }
                        index = paren_end + 1;
                        continue;
                    }
                }
            }
        }
        if index + 1 < chars.len()
            && ((ch == '*' && chars[index + 1] == '*')
                || (ch == '_' && chars[index + 1] == '_'))
        {
            if let Some(close) = find_double_close(chars, index + 2, ch) {
                if close > index + 2 {
                    out.push_str("<strong>");
                    out.push_str(&render_inline_chars(&chars[index + 2..close]));
                    out.push_str("</strong>");
                    index = close + 2;
                    continue;
                }
            }
        }
        if (ch == '*' || ch == '_')
            && index + 1 < chars.len()
            && chars[index + 1] != ch
            && !chars[index + 1].is_whitespace()
        {
            let word_boundary = ch != '_' || index == 0 || !chars[index - 1].is_alphanumeric();
            if word_boundary {
                if let Some(close) = find_single_close(chars, index + 1, ch) {
                    if close > index + 1 {
                        let closes_cleanly = ch != '_'
                            || close + 1 >= chars.len()
                            || !chars[close + 1].is_alphanumeric();
                        if closes_cleanly {
                            out.push_str("<em>");
                            out.push_str(&render_inline_chars(&chars[index + 1..close]));
                            out.push_str("</em>");
                            index = close + 1;
                            continue;
                        }
                    }
                }
            }
        }
        push_escaped_char(&mut out, ch);
        index += 1;
    }
    out
}

fn is_markdown_hr(line: &str) -> bool {
    let compact: String = line.chars().filter(|ch| !ch.is_whitespace()).collect();
    if compact.len() < 3 {
        return false;
    }
    let first = compact.chars().next().unwrap_or('\0');
    matches!(first, '-' | '*' | '_') && compact.chars().all(|ch| ch == first)
}

fn split_table_row(line: &str) -> Vec<String> {
    let trimmed = line.trim();
    let trimmed = trimmed.strip_prefix('|').unwrap_or(trimmed);
    let trimmed = trimmed.strip_suffix('|').unwrap_or(trimmed);
    trimmed
        .split('|')
        .map(|cell| cell.trim().to_owned())
        .collect()
}

fn is_table_separator(line: &str) -> bool {
    let trimmed = line.trim();
    if !trimmed.contains('-') || !trimmed.contains('|') {
        return false;
    }
    let cells = split_table_row(trimmed);
    !cells.is_empty()
        && cells.iter().all(|cell| {
            let cell = cell.trim();
            let cell = cell.strip_prefix(':').unwrap_or(cell);
            let cell = cell.strip_suffix(':').unwrap_or(cell);
            !cell.is_empty() && cell.chars().all(|ch| ch == '-')
        })
}

fn list_item(line: &str) -> Option<(bool, &str)> {
    let trimmed = line.trim_start();
    for prefix in ["- ", "* ", "+ "] {
        if let Some(rest) = trimmed.strip_prefix(prefix) {
            return Some((false, rest.trim()));
        }
    }
    let digits = trimmed.chars().take_while(char::is_ascii_digit).count();
    if (1..=9).contains(&digits) {
        let rest = &trimmed[digits..];
        if let Some(after) = rest
            .strip_prefix(". ")
            .or_else(|| rest.strip_prefix(") "))
        {
            return Some((true, after.trim()));
        }
    }
    None
}

fn is_heading(line: &str) -> bool {
    let trimmed = line.trim_start();
    let hashes = trimmed.chars().take_while(|&ch| ch == '#').count();
    if !(1..=6).contains(&hashes) {
        return false;
    }
    let rest = &trimmed[hashes..];
    rest.is_empty() || rest.starts_with(' ') || rest.starts_with('\t')
}

fn starts_block(lines: &[&str], index: usize) -> bool {
    let line = lines[index];
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return true;
    }
    if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
        return true;
    }
    if is_heading(trimmed) || is_markdown_hr(trimmed) || trimmed.starts_with('>') {
        return true;
    }
    if list_item(trimmed).is_some() {
        return true;
    }
    line.contains('|') && index + 1 < lines.len() && is_table_separator(lines[index + 1])
}

/// Converts a small, safe subset of Markdown to HTML. All raw text is
/// HTML-escaped, and links outside `https://`, `http://`, and `mailto:` are
/// rendered as plain label text instead of anchors.
pub fn markdown_to_html(markdown: &str) -> String {
    let normalized = markdown.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<&str> = normalized.lines().collect();
    let mut out = String::new();
    let mut index = 0usize;

    while index < lines.len() {
        let line = lines[index];
        let trimmed = line.trim();
        if trimmed.is_empty() {
            index += 1;
            continue;
        }

        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            let fence_char = trimmed.chars().next().unwrap_or('`');
            let fence_len = trimmed.chars().take_while(|&ch| ch == fence_char).count();
            index += 1;
            let mut code_lines: Vec<&str> = Vec::new();
            while index < lines.len() {
                let candidate = lines[index].trim();
                let candidate_len = candidate.chars().take_while(|&ch| ch == fence_char).count();
                if candidate_len >= fence_len && candidate.chars().all(|ch| ch == fence_char) {
                    index += 1;
                    break;
                }
                code_lines.push(lines[index]);
                index += 1;
            }
            out.push_str("<pre><code>");
            out.push_str(&escape_html(&code_lines.join("\n")));
            out.push_str("</code></pre>");
            continue;
        }

        if is_heading(trimmed) {
            let hashes = trimmed.chars().take_while(|&ch| ch == '#').count();
            let text = trimmed[hashes..].trim();
            out.push_str(&format!("<h{hashes}>"));
            out.push_str(&render_inline(text));
            out.push_str(&format!("</h{hashes}>"));
            index += 1;
            continue;
        }

        if is_markdown_hr(trimmed) {
            out.push_str("<hr>");
            index += 1;
            continue;
        }

        if trimmed.starts_with('>') {
            let mut quote_lines: Vec<String> = Vec::new();
            while index < lines.len() && lines[index].trim_start().starts_with('>') {
                let content = lines[index].trim_start();
                let rest = content.strip_prefix('>').unwrap_or(content);
                let rest = rest.strip_prefix(' ').unwrap_or(rest);
                quote_lines.push(rest.to_owned());
                index += 1;
            }
            out.push_str("<blockquote>");
            out.push_str(&markdown_to_html(&quote_lines.join("\n")));
            out.push_str("</blockquote>");
            continue;
        }

        if line.contains('|')
            && index + 1 < lines.len()
            && is_table_separator(lines[index + 1])
        {
            let headers = split_table_row(line);
            index += 2;
            out.push_str("<div class=\"table-wrap\"><table><thead><tr>");
            for header in &headers {
                out.push_str("<th>");
                out.push_str(&render_inline(header));
                out.push_str("</th>");
            }
            out.push_str("</tr></thead><tbody>");
            while index < lines.len() {
                let row_line = lines[index];
                if row_line.trim().is_empty() || !row_line.contains('|') {
                    break;
                }
                let mut cells = split_table_row(row_line);
                cells.truncate(headers.len());
                while cells.len() < headers.len() {
                    cells.push(String::new());
                }
                out.push_str("<tr>");
                for cell in &cells {
                    out.push_str("<td>");
                    out.push_str(&render_inline(cell));
                    out.push_str("</td>");
                }
                out.push_str("</tr>");
                index += 1;
            }
            out.push_str("</tbody></table></div>");
            continue;
        }

        if let Some((ordered, _)) = list_item(trimmed) {
            let tag = if ordered { "ol" } else { "ul" };
            out.push_str(&format!("<{tag}>"));
            loop {
                if index >= lines.len() {
                    break;
                }
                let Some((candidate_ordered, item)) = list_item(lines[index].trim()) else {
                    break;
                };
                if candidate_ordered != ordered {
                    break;
                }
                out.push_str("<li>");
                out.push_str(&render_inline(item));
                out.push_str("</li>");
                index += 1;
            }
            out.push_str(&format!("</{tag}>"));
            continue;
        }

        let mut paragraph_lines: Vec<&str> = Vec::new();
        while index < lines.len() {
            let candidate = lines[index];
            if candidate.trim().is_empty() {
                break;
            }
            if !paragraph_lines.is_empty() && starts_block(&lines, index) {
                break;
            }
            paragraph_lines.push(candidate.trim());
            index += 1;
        }
        out.push_str("<p>");
        out.push_str(&render_inline(&paragraph_lines.join(" ")));
        out.push_str("</p>");
    }

    out
}

fn normalize_whitespace(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn note_is_duplicate(note: &str, summary_line: Option<&str>) -> bool {
    summary_line.is_some_and(|summary| normalize_whitespace(note) == normalize_whitespace(summary))
}

fn render_kpis(parsed: &ReportResult) -> String {
    if parsed.kpis.is_empty() {
        return String::new();
    }
    let mut out = String::from("<section class=\"kpis\">");
    for kpi in &parsed.kpis {
        out.push_str("<div class=\"kpi\"><div class=\"kpi-label\">");
        out.push_str(&escape_html(kpi.label.trim()));
        out.push_str("</div><div class=\"kpi-value\">");
        out.push_str(&escape_html(kpi.value.trim()));
        out.push_str("</div>");
        if let Some(trend) = kpi
            .trend
            .as_deref()
            .map(str::trim)
            .filter(|trend| !trend.is_empty())
        {
            let direction = if trend.starts_with('-') {
                "is-down"
            } else {
                "is-up"
            };
            out.push_str(&format!("<div class=\"kpi-trend {direction}\">"));
            out.push_str(&escape_html(trend));
            out.push_str("</div>");
        } else {
            out.push_str("<div class=\"kpi-trend\"></div>");
        }
        out.push_str("</div>");
    }
    out.push_str("</section>");
    out
}

fn render_report(parsed: &ReportResult, summary_line: Option<&str>) -> String {
    let mut out = render_kpis(parsed);
    if let Some(note) = parsed
        .note
        .as_deref()
        .map(str::trim)
        .filter(|note| !note.is_empty())
        .filter(|note| !note_is_duplicate(note, summary_line))
    {
        out.push_str("<p class=\"note\">");
        out.push_str(&escape_html(note));
        out.push_str("</p>");
    }
    for section in &parsed.sections {
        out.push_str("<section class=\"report-section\">");
        let heading = section.heading.trim();
        if !heading.is_empty() {
            out.push_str("<h2>");
            out.push_str(&escape_html(heading));
            out.push_str("</h2>");
        }
        let body = section.body.trim();
        if !body.is_empty() {
            out.push_str("<div class=\"section-body\">");
            out.push_str(&markdown_to_html(body));
            out.push_str("</div>");
        }
        out.push_str("</section>");
    }
    out
}

fn render_table(parsed: &TableResult, summary_line: Option<&str>) -> String {
    let mut out = String::new();
    let has_columns = !parsed.columns.is_empty();
    if has_columns {
        out.push_str("<div class=\"table-wrap\"><table><thead><tr>");
        for column in &parsed.columns {
            out.push_str("<th>");
            out.push_str(&escape_html(column.trim()));
            out.push_str("</th>");
        }
        out.push_str("</tr></thead><tbody>");
        for row in &parsed.rows {
            out.push_str("<tr>");
            for column_index in 0..parsed.columns.len() {
                let cell = row.get(column_index).map(String::as_str).unwrap_or("");
                out.push_str("<td>");
                out.push_str(&escape_html(cell.trim()));
                out.push_str("</td>");
            }
            out.push_str("</tr>");
        }
        out.push_str("</tbody></table></div>");
    }
    if let Some(note) = parsed
        .note
        .as_deref()
        .map(str::trim)
        .filter(|note| !note.is_empty())
        .filter(|note| !note_is_duplicate(note, summary_line))
    {
        out.push_str("<p class=\"note\">");
        out.push_str(&escape_html(note));
        out.push_str("</p>");
    }
    out
}

fn copyright_year(finished_at: Option<i64>) -> i32 {
    finished_at
        .and_then(DateTime::<Utc>::from_timestamp_millis)
        .map(|moment| moment.year())
        .unwrap_or(2026)
}

fn render_footer(locale: &str, finished_at: Option<i64>) -> String {
    let year = copyright_year(finished_at);
    let left = localized(locale, "由 Cadence 自动生成", "Generated by Cadence");
    format!(
        "<footer class=\"report-footer\"><span>{}</span><span>© {} Cadence. All rights reserved.</span></footer>",
        escape_html(&left),
        year
    )
}

fn render_error(raw: &str, locale: &str) -> String {
    let label = localized(locale, "执行出错", "Error");
    let mut out = String::from("<section class=\"error-block\"><h2>");
    out.push_str(&escape_html(&label));
    out.push_str("</h2>");
    let message = raw.trim();
    if !message.is_empty() {
        out.push_str("<pre class=\"error-message\">");
        out.push_str(&escape_html(message));
        out.push_str("</pre>");
    }
    out.push_str("</section>");
    out
}

fn render_content(
    payload: &RunNotificationPayload,
    locale: &str,
    summary_line: Option<&str>,
) -> String {
    let result_type = payload
        .result_type
        .as_deref()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let raw = payload.result_payload.as_deref().unwrap_or("");
    match result_type.as_str() {
        "report" => match serde_json::from_str::<ReportResult>(raw) {
            Ok(parsed) => {
                let rendered = render_report(&parsed, summary_line);
                if rendered.is_empty() {
                    String::new()
                } else {
                    rendered
                }
            }
            Err(_) => markdown_to_html(raw),
        },
        "table" => match serde_json::from_str::<TableResult>(raw) {
            Ok(parsed) => render_table(&parsed, summary_line),
            Err(_) => markdown_to_html(raw),
        },
        "error" => render_error(raw, locale),
        _ => markdown_to_html(raw),
    }
}

const REPORT_CSS: &str = r#"
:root {
  color-scheme: light dark;
  --bg: #ffffff;
  --text: #161616;
  --muted: #666666;
  --border: #e5e5e5;
  --border-strong: #cfcfd4;
  --accent: #7f56e9;
  --accent-tag: #7f56e9;
  --accent-soft: #f2edfc;
  --trend-up: #2E7156;
  --trend-down: #D97777;
  --code-bg: #f5f5f5;
  --error-bg: #fcf4f3;
  --error-rule: #b3261e;
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body {
  background: var(--bg);
  color: var(--text);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC",
    "Hiragino Sans GB", "Microsoft YaHei", Roboto, Helvetica, Arial, sans-serif;
  font-size: 16px;
  line-height: 1.65;
  -webkit-font-smoothing: antialiased;
}
.report {
  max-width: 760px;
  margin: 0 auto;
  padding: 40px 24px 64px;
}
.report-header {
  margin-bottom: 28px;
  padding-bottom: 20px;
  border-bottom: 1px solid var(--border);
}
.report-header h1 {
  margin: 0 0 12px;
  font-size: clamp(1.6rem, 3.2vw, 2.05rem);
  line-height: 1.25;
  letter-spacing: -0.015em;
}
.meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  color: var(--muted);
  font-size: 0.78rem;
}
.meta-item { display: inline-flex; align-items: center; gap: 4px; }
.meta-label { font-weight: 600; color: var(--muted); }
.device-name {
  background: var(--accent-tag);
  color: #ffffff;
  padding: 1px 7px;
  border-radius: 3px;
  font-weight: 500;
  font-size: 0.72rem;
  line-height: 1.45;
  letter-spacing: 0.02em;
}
.meta-sep {
  color: var(--muted);
  opacity: 0.65;
}
.summary {
  margin: 16px 0 0;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  font-size: 1.04rem;
  line-height: 1.7;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.kpis {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: 14px 20px;
  margin: 0 0 20px;
  padding: 4px 0 16px;
  border-top: 0;
  border-bottom: 1px solid var(--border);
}
.kpi {
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
}
.kpi-label {
  flex: 1 0 auto;
  color: var(--muted);
  font-size: 0.8rem;
  font-weight: 600;
  letter-spacing: 0.02em;
  overflow-wrap: anywhere;
}
.kpi-value {
  margin-top: 6px;
  font-size: 1.5rem;
  font-weight: 650;
  line-height: 1.25;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.kpi-trend {
  min-height: 1.25em;
  margin-top: 3px;
  font-size: 0.86rem;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.kpi-trend.is-up { color: var(--trend-up); }
.kpi-trend.is-down { color: var(--trend-down); }
.note {
  margin: 20px 0 0;
  padding: 2px 0 2px 14px;
  border-left: 2px solid var(--accent);
  border-radius: 0;
  background: transparent;
  color: var(--muted);
  font-size: 0.94rem;
  overflow-wrap: anywhere;
}
.report-section {
  margin: 0;
  padding: 28px 0;
  border: 0;
  border-top: 1px solid var(--border);
  border-radius: 0;
  background: transparent;
}
.report > .report-section:first-child,
.kpis + .report-section,
.kpis + .note + .report-section {
  border-top: 0;
}
.report-section h2 {
  margin: 0 0 12px;
  font-size: 1.18rem;
  line-height: 1.35;
  letter-spacing: -0.005em;
}
.section-body > :first-child { margin-top: 0; }
.section-body > :last-child { margin-bottom: 0; }
h1, h2, h3, h4, h5, h6 { line-height: 1.3; margin: 1.3em 0 0.55em; }
p { margin: 0 0 1em; overflow-wrap: anywhere; }
ul, ol { margin: 0 0 1em; padding-left: 1.5em; }
li { margin: 0.25em 0; overflow-wrap: anywhere; }
a { color: var(--accent); text-decoration: underline; text-underline-offset: 2px; }
hr { border: 0; border-top: 1px solid var(--border); margin: 1.5em 0; }
blockquote {
  margin: 1em 0;
  padding: 2px 0 2px 14px;
  border-left: 2px solid var(--border);
  color: var(--muted);
}
code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 0.9em;
  background: var(--code-bg);
  border-radius: 2px;
  padding: 1px 4px;
  overflow-wrap: anywhere;
}
pre {
  margin: 1em 0;
  padding: 12px 14px;
  background: var(--code-bg);
  border: 0;
  border-radius: 0;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
}
pre code { padding: 0; background: transparent; border-radius: 0; overflow-wrap: normal; }
.table-wrap {
  margin: 1em 0;
  width: 100%;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
  border: 0;
  border-radius: 0;
  background: transparent;
}
table { width: 100%; border-collapse: collapse; font-size: 0.9rem; }
th, td {
  padding: 8px 12px;
  text-align: left;
  vertical-align: top;
  border: 1px solid var(--border);
}
th {
  background: transparent;
  color: var(--text);
  font-weight: 600;
  border-bottom: 1.5px solid var(--border-strong);
  white-space: nowrap;
}
td {
  white-space: normal;
  overflow-wrap: anywhere;
}
.report-footer {
  margin-top: 32px;
  padding-top: 16px;
  border-top: 1px solid var(--border);
  color: var(--muted);
  font-size: 0.78rem;
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 6px 16px;
}
.error-block {
  margin: 0 0 24px;
  padding: 14px 16px;
  border: 0;
  border-left: 3px solid var(--error-rule);
  border-radius: 0;
  background: var(--error-bg);
}
.error-block h2 { margin: 0 0 10px; font-size: 1.1rem; }
.error-message {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 0.9rem;
  background: transparent;
  padding: 0;
}
@media (max-width: 600px) {
  .report { padding: 24px 16px 44px; }
  .report-section { padding: 22px 0; }
  .kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  th, td { padding: 8px; }
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #141416;
    --text: #e6e6e6;
    --muted: #9a9a9a;
    --border: #2c2c30;
    --border-strong: #46464d;
    --accent: #a78bfa;
    --accent-tag: #7f56e9;
    --accent-soft: rgba(127, 86, 233, 0.18);
    --trend-up: #72C4A1;
    --trend-down: #D97777;
    --code-bg: #1d1d20;
    --error-bg: #241a1a;
    --error-rule: #f28b82;
  }
}
"#;

/// Renders one finished run into a self-contained HTML report document.
pub fn render_report_html(payload: &RunNotificationPayload) -> String {
    let raw_locale = payload.locale.trim();
    let locale = if raw_locale.is_empty() {
        "zh-CN"
    } else {
        raw_locale
    };
    let lang = if is_english(locale) { "en" } else { "zh-CN" };
    let title = payload.task_title.trim();
    let title = if title.is_empty() { "Cadence" } else { title };
    let device_name = payload
        .device_name
        .as_deref()
        .map(str::trim)
        .filter(|name| !name.is_empty());
    let finished_at = format_finished_at(payload.finished_at);
    let duration = format_duration(payload.duration_ms, locale);
    let trigger = trigger_label(&payload.trigger_type, locale);
    let summary_line = payload
        .summary_line
        .as_deref()
        .map(str::trim)
        .filter(|summary| !summary.is_empty());

    let mut html = String::new();
    html.push_str("<!DOCTYPE html>\n<html lang=\"");
    html.push_str(lang);
    html.push_str("\">\n<head>\n<meta charset=\"utf-8\">\n");
    html.push_str("<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n");
    html.push_str("<meta name=\"robots\" content=\"noindex, nofollow\">\n");
    html.push_str(
        "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src https: data:; form-action 'none'; base-uri 'none'\">\n",
    );
    html.push_str("<title>");
    html.push_str(&escape_html(title));
    html.push_str("</title>\n<style>");
    html.push_str(REPORT_CSS);
    html.push_str("</style>\n</head>\n<body>\n<main class=\"report\">\n<header class=\"report-header\">\n<h1>");
    html.push_str(&escape_html(title));
    html.push_str("</h1>\n<div class=\"meta\">");
    let mut first_meta = true;
    let mut push_sep = |html: &mut String| {
        if !first_meta {
            html.push_str("<span class=\"meta-sep\" aria-hidden=\"true\">·</span>");
        }
        first_meta = false;
    };
    if let Some(device_name) = device_name {
        push_sep(&mut html);
        html.push_str("<span class=\"device-name\">");
        html.push_str(&escape_html(device_name));
        html.push_str("</span>");
    }
    push_sep(&mut html);
    html.push_str("<span class=\"meta-item\"><span class=\"meta-label\">");
    html.push_str(&escape_html(&localized(locale, "完成时间", "Finished at")));
    html.push_str("</span>");
    html.push_str(&escape_html(&finished_at));
    html.push_str("</span>");
    push_sep(&mut html);
    html.push_str("<span class=\"meta-item\"><span class=\"meta-label\">");
    html.push_str(&escape_html(&localized(locale, "耗时", "Duration")));
    html.push_str("</span>");
    html.push_str(&escape_html(&duration));
    html.push_str("</span>");
    push_sep(&mut html);
    html.push_str("<span class=\"meta-item\"><span class=\"meta-label\">");
    html.push_str(&escape_html(&localized(locale, "触发方式", "Trigger")));
    html.push_str("</span>");
    html.push_str(&escape_html(&trigger));
    html.push_str("</span></div>\n");
    if let Some(summary_line) = summary_line {
        html.push_str("<p class=\"summary\">");
        html.push_str(&escape_html(summary_line));
        html.push_str("</p>\n");
    }
    html.push_str("</header>\n");
    html.push_str(&render_content(payload, locale, summary_line));
    html.push_str(&render_footer(locale, payload.finished_at));
    html.push_str("\n</main>\n</body>\n</html>\n");
    html
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_payload(result_type: &str, result_payload: &str) -> RunNotificationPayload {
        RunNotificationPayload {
            task_id: "task-1".to_owned(),
            run_id: "run-1".to_owned(),
            task_title: "Daily <Brief> & Notes".to_owned(),
            status: "success".to_owned(),
            trigger_type: "schedule".to_owned(),
            duration_ms: Some(65_000),
            finished_at: Some(1_773_000_000_000),
            result_type: Some(result_type.to_owned()),
            result_payload: Some(result_payload.to_owned()),
            summary_line: Some("Summary <script>alert(1)</script>".to_owned()),
            schedule_human: Some("Daily at 09:00".to_owned()),
            locale: "en".to_owned(),
            device_name: Some("Home <Mac>".to_owned()),
            device_id: Some("0123456789ab".to_owned()),
            report_url: None,
        }
    }

    #[test]
    fn report_document_has_security_meta_dark_mode_and_header_fields() {
        let payload = sample_payload(
            "report",
            &serde_json::json!({
                "kpis": [{"label": "S&P 500", "value": "+0.84%", "trend": "+0.84%"}],
                "sections": [{"heading": "Overview", "body": "Markets **closed** higher."}],
                "note": "Overnight strength."
            })
            .to_string(),
        );
        let html = render_report_html(&payload);
        assert!(html.starts_with("<!DOCTYPE html>"));
        assert!(html.contains("<meta name=\"robots\" content=\"noindex, nofollow\">"));
        assert!(html.contains(
            "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src https: data:; form-action 'none'; base-uri 'none'\">"
        ));
        assert!(html.contains("@media (prefers-color-scheme: dark)"));
        assert!(!html.contains("<script"));
        assert!(!html.contains("<link"));
        assert!(html.contains("Daily &lt;Brief&gt; &amp; Notes"));
        assert!(html.contains("Home &lt;Mac&gt;"));
        assert!(html.contains("Summary &lt;script&gt;alert(1)&lt;/script&gt;"));
        assert!(html.contains("Finished at"));
        assert!(html.contains("Duration"));
        assert!(html.contains("Trigger"));
        assert!(html.contains("Scheduled"));
        assert!(html.contains("S&amp;P 500"));
        assert!(html.contains("+0.84%"));
        assert!(html.contains("Overnight strength."));
        assert!(html.contains("<strong>closed</strong>"));
        assert!(html.contains("overflow-x: auto"));
    }

    #[test]
    fn table_result_renders_responsive_table_and_escapes_cells() {
        let payload = sample_payload(
            "table",
            &serde_json::json!({
                "columns": ["Name", "<b>Value</b>"],
                "rows": [["A & B", "<script>x</script>"]],
                "note": "Note <i>here</i>"
            })
            .to_string(),
        );
        let html = render_report_html(&payload);
        assert!(html.contains("<div class=\"table-wrap\"><table>"));
        assert!(html.contains("<th>&lt;b&gt;Value&lt;/b&gt;</th>"));
        assert!(html.contains("<td>A &amp; B</td>"));
        assert!(html.contains("<td>&lt;script&gt;x&lt;/script&gt;</td>"));
        assert!(html.contains("Note &lt;i&gt;here&lt;/i&gt;"));
    }

    #[test]
    fn markdown_and_summary_results_render_markdown_body() {
        for result_type in ["markdown", "summary"] {
            let payload = sample_payload(
                result_type,
                "# Title\n\n- **bold** and *italic* with `code`\n\n> quote\n\n---\n\n```\n<tag>\n```",
            );
            let html = render_report_html(&payload);
            assert!(html.contains("<h1>Title</h1>"));
            assert!(html.contains("<ul><li><strong>bold</strong> and <em>italic</em> with <code>code</code></li></ul>"));
            assert!(html.contains("<blockquote><p>quote</p></blockquote>"));
            assert!(html.contains("<hr>"));
            assert!(html.contains("<pre><code>&lt;tag&gt;</code></pre>"));
        }
    }

    #[test]
    fn markdown_tables_and_links_are_safe() {
        let html = markdown_to_html(
            "| A | B |\n| --- | --- |\n| [ok](https://example.com/a?b=1&c=2) | [bad](javascript:alert(1)) |\n\n[mail](mailto:hi@example.com)",
        );
        assert!(html.contains("<table>"));
        assert!(html.contains("href=\"https://example.com/a?b=1&amp;c=2\""));
        assert!(!html.contains("javascript:"));
        assert!(html.contains("<td>bad</td>"));
        assert!(html.contains("href=\"mailto:hi@example.com\""));
        assert!(!html.contains("<script"));
    }

    #[test]
    fn error_result_renders_formatted_error_block() {
        let payload = sample_payload("error", "Could not reach <provider>\nTry again.");
        let html = render_report_html(&payload);
        assert!(html.contains("<section class=\"error-block\">"));
        assert!(html.contains("Could not reach &lt;provider&gt;\nTry again."));
    }

    #[test]
    fn duplicate_summary_note_is_rendered_only_once() {
        let summary = "Markets closed higher on broad strength.";
        let note_with_extra_whitespace = "  Markets closed   higher on\n broad strength.  ";

        let mut report_payload = sample_payload(
            "report",
            &serde_json::json!({
                "kpis": [{"label": "S&P 500", "value": "+0.84%"}],
                "sections": [{"heading": "Overview", "body": "Steady."}],
                "note": note_with_extra_whitespace
            })
            .to_string(),
        );
        report_payload.summary_line = Some(summary.to_owned());
        let html = render_report_html(&report_payload);
        assert_eq!(html.matches("class=\"summary\"").count(), 1);
        assert_eq!(html.matches("class=\"note\"").count(), 0);
        assert!(html.contains("Markets closed higher on broad strength."));

        let mut table_payload = sample_payload(
            "table",
            &serde_json::json!({
                "columns": ["Metric", "Value"],
                "rows": [["Move driver", "Rates"]],
                "note": note_with_extra_whitespace
            })
            .to_string(),
        );
        table_payload.summary_line = Some(summary.to_owned());
        let html = render_report_html(&table_payload);
        assert_eq!(html.matches("class=\"summary\"").count(), 1);
        assert_eq!(html.matches("class=\"note\"").count(), 0);
    }

    #[test]
    fn distinct_note_is_still_rendered() {
        let mut payload = sample_payload(
            "report",
            &serde_json::json!({
                "kpis": [],
                "sections": [],
                "note": "A separate note."
            })
            .to_string(),
        );
        payload.summary_line = Some("Different summary.".to_owned());
        let html = render_report_html(&payload);
        assert_eq!(html.matches("class=\"note\"").count(), 1);
        assert!(html.contains("A separate note."));
    }

    #[test]
    fn footer_renders_localized_text_and_copyright_for_both_locales() {
        for (locale, expected_left) in [
            ("zh-CN", "由 Cadence 自动生成"),
            ("en", "Generated by Cadence"),
        ] {
            let mut payload = sample_payload("markdown", "Body text");
            payload.locale = locale.to_owned();
            let html = render_report_html(&payload);
            assert!(html.contains("<footer class=\"report-footer\">"));
            assert!(html.contains(expected_left));
            assert!(html.contains("© 2026 Cadence. All rights reserved."));
            assert!(html.contains("</footer>\n</main>"));
        }
    }

    #[test]
    fn css_uses_single_kpi_divider_aligned_values_and_wrapping_cells() {
        assert!(REPORT_CSS.contains("border-top: 0;"));
        assert!(REPORT_CSS.contains(".kpi {\n  display: flex;\n  flex-direction: column;"));
        assert!(REPORT_CSS.contains("flex: 1 0 auto;"));
        assert!(REPORT_CSS.contains("min-height: 1.25em;"));
        assert!(REPORT_CSS.contains("td {\n  white-space: normal;\n  overflow-wrap: anywhere;"));
    }

    #[test]
    fn kpi_trend_uses_app_direction_classes_and_colors() {
        let payload = sample_payload(
            "report",
            &serde_json::json!({
                "kpis": [
                    {"label": "Gain", "value": "100", "trend": "+1.46%"},
                    {"label": "Loss", "value": "85", "trend": "-14.67%"},
                    {"label": "Placeholder", "value": "0"}
                ],
                "sections": []
            })
            .to_string(),
        );
        let html = render_report_html(&payload);
        assert!(html.contains("<div class=\"kpi-trend is-up\">+1.46%</div>"));
        assert!(html.contains("<div class=\"kpi-trend is-down\">-14.67%</div>"));
        assert!(html.contains("<div class=\"kpi-trend\"></div>"));
        assert!(REPORT_CSS.contains("--trend-up: #2E7156;"));
        assert!(REPORT_CSS.contains("--trend-up: #72C4A1;"));
        assert!(REPORT_CSS.contains("--trend-down: #D97777;"));
        assert!(REPORT_CSS.contains(".kpi-trend.is-up { color: var(--trend-up); }"));
        assert!(REPORT_CSS.contains(".kpi-trend.is-down { color: var(--trend-down); }"));
    }
}
