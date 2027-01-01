export {};
/**
 * 推送正文统一格式转换层。
 * 所有提醒内容先保持原有纯文本，再按目标格式转换；系统模板不生成链接或 IP。
 */

export type PushRenderFormat = 'text' | 'markdown' | 'html' | 'card';

export interface PushCardField {
    label: string;
    value: string;
}

export interface PushCardModel {
    title: string;
    fields: PushCardField[];
    paragraphs: string[];
}

export interface RenderedPushContent {
    title: string;
    rawContent: string;
    /** 按目标格式渲染后的正文（text=原文，markdown=Markdown，html=HTML，card=原文由卡片发送器使用）。 */
    content: string;
    markdown: string;
    html: string;
    card: PushCardModel;
}

const HTML_BLOCK_STYLE = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;font-size:14px;line-height:1.7;color:#1e293b;padding:12px 14px;border-left:4px solid #2563eb;border-radius:10px;background:#f8fafc;";

export function escapeHtml(value: unknown): string {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function normalizeLines(content: unknown): string[] {
    return String(content ?? '')
        .replace(/\r\n/g, '\n')
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean);
}

function parseFieldLine(line: string): PushCardField | null {
    const match = /^([^：:]{1,24})[：:]\s*(.*)$/.exec(line);
    if (!match) return null;
    const label = match[1].trim();
    const value = match[2].trim();
    return label && value ? { label, value } : null;
}

export function buildPushCard(title: unknown, content: unknown): PushCardModel {
    const fields: PushCardField[] = [];
    const paragraphs: string[] = [];
    for (const line of normalizeLines(content)) {
        const field = parseFieldLine(line);
        if (field) fields.push(field);
        else paragraphs.push(line);
    }
    return { title: String(title ?? '').trim(), fields, paragraphs };
}

export function renderMarkdownBody(content: unknown): string {
    return normalizeLines(content)
        .map((line) => {
            const field = parseFieldLine(line);
            return field ? `**${field.label}：**${field.value}` : line;
        })
        .join('  \n');
}

export function composeMarkdownTitle(title: unknown, body: string): string {
    const heading = String(title ?? '').trim();
    if (!heading) return body;
    return body ? `**${heading}**\n\n${body}` : `**${heading}**`;
}

export function renderHtmlBody(content: unknown): string {
    const parts: string[] = [];
    for (const line of normalizeLines(content)) {
        const field = parseFieldLine(line);
        if (field) {
            parts.push(`<p style="margin:4px 0;"><strong>${escapeHtml(field.label)}：</strong>${escapeHtml(field.value)}</p>`);
        } else {
            parts.push(`<p style="margin:4px 0;">${escapeHtml(line)}</p>`);
        }
    }
    return `<div style="${HTML_BLOCK_STYLE}">${parts.join('')}</div>`;
}

export function renderHtmlDocument(content: unknown): string {
    return `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;padding:16px;background:#ffffff;">${renderHtmlBody(content)}</body></html>`;
}

export function renderPushContent(title: unknown, content: unknown, format: PushRenderFormat): RenderedPushContent {
    const normalizedTitle = String(title ?? '').trim();
    const rawContent = String(content ?? '');
    const markdown = renderMarkdownBody(rawContent);
    const html = renderHtmlBody(rawContent);
    const card = buildPushCard(normalizedTitle, rawContent);
    const rendered = format === 'markdown' ? markdown : format === 'html' ? html : rawContent;
    return { title: normalizedTitle, rawContent, content: rendered, markdown, html, card };
}

function escapeTelegramMarkdownV2(value: unknown): string {
    return String(value ?? '').replace(/([_*\[\]()~`>#+\-=|{}.!\\])/g, '\\$1');
}

export function renderTelegramMarkdown(title: unknown, content: unknown): string {
    const heading = String(title ?? '').trim();
    const lines = normalizeLines(content).map((line) => {
        const field = parseFieldLine(line);
        if (!field) return escapeTelegramMarkdownV2(line);
        return `*${escapeTelegramMarkdownV2(field.label)}：*${escapeTelegramMarkdownV2(field.value)}`;
    });
    const body = lines.join('\n');
    const titleLine = heading ? `*${escapeTelegramMarkdownV2(heading)}*` : '';
    if (titleLine && body) return `${titleLine}\n\n${body}`;
    return titleLine || body;
}

export function renderTelegramHtml(title: unknown, content: unknown): string {
    const heading = String(title ?? '').trim();
    const lines = normalizeLines(content).map((line) => {
        const field = parseFieldLine(line);
        if (!field) return escapeHtml(line);
        return `<b>${escapeHtml(field.label)}：</b>${escapeHtml(field.value)}`;
    });
    const body = lines.join('\n');
    const titleLine = heading ? `<b>${escapeHtml(heading)}</b>` : '';
    if (titleLine && body) return `${titleLine}\n\n${body}`;
    return titleLine || body;
}

module.exports = {
    buildPushCard,
    composeMarkdownTitle,
    escapeHtml,
    renderHtmlBody,
    renderHtmlDocument,
    renderMarkdownBody,
    renderPushContent,
    renderTelegramHtml,
    renderTelegramMarkdown,
};