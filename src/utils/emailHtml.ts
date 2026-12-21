import type { MailAccount, MailMessage } from '../types';

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatInlineRichText(raw: string): string {
  // Extract markdown links first so bare-URL linkifier does not double-wrap them
  const links: string[] = [];
  let text = escapeHtml(raw).replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/gi,
    (_m, label: string, url: string) => {
      const idx = links.length;
      links.push(
        `<a href="${url}" style="color:#007AFF;text-decoration:underline;" target="_blank" rel="noopener noreferrer">${label}</a>`
      );
      return `\u0000LINK${idx}\u0000`;
    }
  );

  // Auto-link bare http(s) URLs
  text = text.replace(
    /(https?:\/\/[^\s<>"']+)/gi,
    (url) =>
      `<a href="${url}" style="color:#007AFF;text-decoration:underline;" target="_blank" rel="noopener noreferrer">${url}</a>`
  );

  // Inline code, bold, italic
  text = text
    .replace(
      /`([^`\n]+)`/g,
      '<code style="background:#f3f4f6;padding:1px 4px;border-radius:4px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px;">$1</code>'
    )
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');

  // Restore explicit markdown links
  text = text.replace(/\u0000LINK(\d+)\u0000/g, (_m, i: string) => links[Number(i)] || '');
  return text;
}

export function richTextToEmailHtml(rawText: string): string {
  const lines = rawText.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let listType: 'ul' | 'ol' | null = null;
  let quoteLines: string[] = [];
  let paraLines: string[] = [];

  const flushPara = () => {
    if (paraLines.length === 0) return;
    out.push(`<p style="margin:0 0 10px 0;">${paraLines.join('<br/>')}</p>`);
    paraLines = [];
  };

  const flushList = () => {
    if (!listType) return;
    out.push(`</${listType}>`);
    listType = null;
  };

  const flushQuote = () => {
    if (quoteLines.length === 0) return;
    out.push(
      `<blockquote style="margin:6px 0 10px 0;padding:2px 0 2px 12px;border-left:2px solid #d1d5db;color:#4b5563;">${quoteLines.join('<br/>')}</blockquote>`
    );
    quoteLines = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushPara();
      flushList();
      flushQuote();
      continue;
    }

    const bulletMatch = rawLine.match(/^\s*[-•*]\s+(.+)$/);
    if (bulletMatch) {
      flushPara();
      flushQuote();
      if (listType !== 'ul') {
        flushList();
        out.push('<ul style="margin:6px 0 10px 0;padding-left:20px;">');
        listType = 'ul';
      }
      out.push(`<li style="margin:2px 0;">${formatInlineRichText(bulletMatch[1])}</li>`);
      continue;
    }

    const numMatch = rawLine.match(/^\s*\d+[.)]\s+(.+)$/);
    if (numMatch) {
      flushPara();
      flushQuote();
      if (listType !== 'ol') {
        flushList();
        out.push('<ol style="margin:6px 0 10px 0;padding-left:20px;">');
        listType = 'ol';
      }
      out.push(`<li style="margin:2px 0;">${formatInlineRichText(numMatch[1])}</li>`);
      continue;
    }

    const quoteMatch = rawLine.match(/^\s*>\s?(.*)$/);
    if (quoteMatch) {
      flushPara();
      flushList();
      quoteLines.push(formatInlineRichText(quoteMatch[1]));
      continue;
    }

    flushList();
    flushQuote();
    paraLines.push(formatInlineRichText(rawLine));
  }

  flushPara();
  flushList();
  flushQuote();
  return out.join('');
}

export function resolveAccountSignature(account?: MailAccount | null): string {
  if (!account) return '';
  if (account.signatureEnabled === false) return '';
  return (account.signature || '').trim();
}

export function bodyAlreadyContainsSignature(body: string, signature: string): boolean {
  const sig = signature.trim();
  if (!sig) return false;
  const normBody = body.replace(/\r\n/g, '\n').trim().toLowerCase();
  const normSig = sig.replace(/\r\n/g, '\n').trim().toLowerCase();
  if (normBody.endsWith(normSig)) return true;
  // Also check if the last 400 chars already contain the non-trivial signature lines
  const tail = normBody.slice(-400);
  const sigLines = normSig
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length >= 4);
  if (sigLines.length >= 2 && sigLines.every((l) => tail.includes(l))) {
    return true;
  }
  return false;
}

export function renderSignatureHtml(signature: string): string {
  const lines = signature
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trimEnd());
  if (lines.length === 0) return '';

  const formattedLines = lines.map((line, idx) => {
    if (!line.trim()) return '<br/>';
    let htmlLine = formatInlineRichText(line);
    // Auto-link bare email addresses in signature lines
    htmlLine = htmlLine.replace(
      /(?<!["'=/:])([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g,
      '<a href="mailto:$1" style="color:#4b5563;text-decoration:none;">$1</a>'
    );
    if (idx === 0) {
      return `<div style="font-weight:600;color:#111827;">${htmlLine}</div>`;
    }
    return `<div>${htmlLine}</div>`;
  });

  return `<div class="tiiny-signature" style="margin-top:16px;padding-top:10px;border-top:1px solid #e5e7eb;color:#4b5563;font-size:13px;line-height:1.5;">${formattedLines.join('')}</div>`;
}

function formatQuoteDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function sanitizeQuotedInnerHtml(rawHtml: string): string {
  let inner = rawHtml
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style>/gi, '')
    .replace(/<head\b[\s\S]*?<\/head>/gi, '')
    .replace(/<\/?(?:html|body|meta|title|base)\b[^>]*>/gi, '')
    .trim();
  if (inner.length > 100_000) {
    inner = inner.slice(0, 100_000);
  }
  return inner;
}

export function buildQuotedBlock(
  msg: MailMessage,
  mode: 'reply' | 'replyAll' | 'forward'
): { text: string; html: string } {
  const dateStr = formatQuoteDate(msg.sentAt);
  const senderDisplay = msg.fromName && msg.fromName !== msg.fromEmail
    ? `${msg.fromName} <${msg.fromEmail}>`
    : msg.fromEmail;

  const cleanText = (msg.bodyText || '').replace(/\r\n/g, '\n').trim();
  const innerHtml = msg.bodyHtml
    ? sanitizeQuotedInnerHtml(msg.bodyHtml)
    : `<div style="white-space:pre-wrap;">${escapeHtml(cleanText)}</div>`;

  if (mode === 'forward') {
    const toDisplay = (msg.to || [])
      .map((t) => (t.name && t.name !== t.email ? `${t.name} <${t.email}>` : t.email))
      .join(', ');
    const headerLines = [
      '---------- Forwarded message ---------',
      `From: ${senderDisplay}`,
      `Date: ${dateStr}`,
      `Subject: ${msg.subject || '(No subject)'}`,
      ...(toDisplay ? [`To: ${toDisplay}`] : []),
    ];
    const text = `${headerLines.join('\n')}\n\n${cleanText}`;
    const html = `<div class="gmail_quote" style="margin-top:18px;color:#374151;font-size:13.5px;">
  <div class="gmail_attr" style="color:#6b7280;margin-bottom:10px;font-size:12.5px;line-height:1.5;">
    ---------- Forwarded message ---------<br/>
    From: <strong>${escapeHtml(msg.fromName || msg.fromEmail)}</strong> &lt;${escapeHtml(msg.fromEmail)}&gt;<br/>
    Date: ${escapeHtml(dateStr)}<br/>
    Subject: ${escapeHtml(msg.subject || '(No subject)')}${toDisplay ? `<br/>To: ${escapeHtml(toDisplay)}` : ''}
  </div>
  <div>${innerHtml}</div>
</div>`;
    return { text, html };
  }

  const header = `On ${dateStr}, ${senderDisplay} wrote:`;
  const quotedPlainLines = cleanText
    .split('\n')
    .map((line) => (line.startsWith('>') ? `>${line}` : `> ${line}`))
    .join('\n');
  const text = `${header}\n${quotedPlainLines}`;
  const html = `<div class="gmail_quote" style="margin-top:18px;">
  <div class="gmail_attr" style="color:#6b7280;font-size:12.5px;margin-bottom:6px;">${escapeHtml(header)}</div>
  <blockquote class="gmail_quote" style="margin:0 0 0 0.8ex;border-left:1px solid #cccccc;padding-left:1ex;color:#374151;">${innerHtml}</blockquote>
</div>`;
  return { text, html };
}

export function composeEmailPayload(params: {
  body: string;
  signature?: string;
  includeSignature?: boolean;
  quotedMessage?: MailMessage | null;
  includeQuote?: boolean;
  mode?: 'new' | 'reply' | 'replyAll' | 'forward';
}): { bodyText: string; bodyHtml: string | null } {
  const cleanBody = params.body.replace(/\r\n/g, '\n').trim();
  const sig = params.includeSignature !== false ? (params.signature || '').trim() : '';
  const shouldAppendSig = Boolean(sig) && !bodyAlreadyContainsSignature(cleanBody, sig);

  const textParts: string[] = [cleanBody];
  if (shouldAppendSig) {
    textParts.push(`--\n${sig}`);
  }

  let quoteBlock: { text: string; html: string } | null = null;
  if (params.includeQuote && params.quotedMessage && params.mode && params.mode !== 'new') {
    quoteBlock = buildQuotedBlock(params.quotedMessage, params.mode);
    textParts.push(quoteBlock.text);
  }

  const bodyText = textParts.join('\n\n');

  const hasRichFormatting =
    /\*\*|\*|`|\[[^\]]+\]\(https?:\/\/|^[-•*]\s+|^\d+[.)]\s+|^>\s+/m.test(cleanBody) ||
    /https?:\/\//i.test(cleanBody);

  const needsHtml = hasRichFormatting || shouldAppendSig || Boolean(quoteBlock);
  if (!needsHtml) {
    return { bodyText, bodyHtml: null };
  }

  const htmlParts: string[] = [richTextToEmailHtml(cleanBody)];
  if (shouldAppendSig) {
    htmlParts.push(renderSignatureHtml(sig));
  }
  if (quoteBlock) {
    htmlParts.push(quoteBlock.html);
  }

  const bodyHtml = `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.55;color:#111827;">${htmlParts.join('')}</div>`;
  return { bodyText, bodyHtml };
}
