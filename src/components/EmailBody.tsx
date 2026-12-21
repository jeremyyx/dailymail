import React, { useEffect, useMemo, useRef, useState } from 'react';

interface Props {
  bodyText: string;
  bodyHtml: string | null;
}

function sanitizeEmailHtml(rawHtml: string): string {
  // Strip dangerous tags, inline event handlers, and javascript: URIs
  let clean = rawHtml
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<iframe\b[\s\S]*?<\/iframe>/gi, '')
    .replace(/<object\b[\s\S]*?<\/object>/gi, '')
    .replace(/<embed\b[^>]*>/gi, '')
    .replace(/<meta[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*(["'])\s*javascript:[^"']*\2/gi, '$1="#"');

  const baseHead = `
    <meta charset="utf-8" />
    <meta name="color-scheme" content="light only" />
    <meta name="supported-color-schemes" content="light" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'self' https: http: data: cid: 'unsafe-inline'; script-src 'none'; object-src 'none';" />
    <base target="_blank" />
    <style>
      :root {
        color-scheme: light only !important;
      }
      html, body {
        margin: 0 !important;
        padding: 0 !important;
        background: #ffffff !important;
        color: #111827;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
        font-size: 14px;
        line-height: 1.55;
        overflow-x: auto;
        overflow-y: hidden;
        word-wrap: break-word;
      }
      img {
        max-width: 100% !important;
        height: auto !important;
      }
      table {
        max-width: 100% !important;
      }
      a {
        color: #0088FF;
      }
      pre, code {
        white-space: pre-wrap;
        word-break: break-word;
      }
      details.tiiny-quote-collapse {
        margin-top: 10px;
      }
      details.tiiny-quote-collapse > summary {
        list-style: none;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        padding: 1px 9px;
        border-radius: 999px;
        background: #f3f4f6;
        border: 1px solid #e5e7eb;
        color: #6b7280;
        font-size: 12px;
        font-weight: 600;
        letter-spacing: 1px;
        cursor: pointer;
        user-select: none;
      }
      details.tiiny-quote-collapse > summary::-webkit-details-marker {
        display: none;
      }
      details.tiiny-quote-collapse > summary:hover {
        background: #e5e7eb;
        color: #111827;
      }
      details.tiiny-quote-collapse[open] > summary {
        margin-bottom: 8px;
      }
    </style>
  `;

  // Neutralize @media (prefers-color-scheme: dark) inside HTML emails so light-mode Tiiny Mail never renders black cards
  clean = clean.replace(/prefers-color-scheme\s*:\s*dark/gi, 'prefers-color-scheme: disabled-dark');

  // Auto-collapse standard HTML quoted reply chains (Gmail, Outlook/Exchange, Feishu/Lark, Apple Mail, Yahoo)
  // Guard: ONLY collapse if meaningful visible text exists BEFORE the quoted block so forwards/bottom-posts never collapse to an empty card!
  if (!clean.includes('tiiny-quote-collapse')) {
    const quoteWrappers = [
      /(<div[^>]*class=["'][^"']*\b(?:gmail_quote|lark-mail-quote|feishu-mail-quote|mail-quote|yahoo_quoted)\b[^"']*["'][^>]*>[\s\S]*$)/i,
      /(<div[^>]*id=["'](?:divRplyFwdMsg|appendonsend|mail-editor-reference-message-container)["'][^>]*>[\s\S]*$)/i,
      /(<div[^>]*style=["'][^"']*border-top\s*:\s*solid\s*#[a-z0-9]{3,6}[^"']*["'][^>]*>[\s\S]*?(?:From:|Sent:|发件人[:：]|发送时间[:：])[\s\S]*$)/i,
      /(<hr[^>]*>\s*(?:<[^>]+>\s*)*(?:From:|发件人[:：]|-{2,}\s*Original Message|-{2,}\s*原始邮件)[\s\S]*$)/i,
      /(<blockquote[^>]*type=["']cite["'][^>]*>[\s\S]*?<\/blockquote>)/i,
      /(<blockquote\b[^>]*>[\s\S]*?(?:From:|Sent:|wrote:|发件人[:：]|写道[:：])[\s\S]*?<\/blockquote>)/i,
    ];
    for (const re of quoteWrappers) {
      const m = re.exec(clean);
      if (m && m.index > 0) {
        const beforeVisibleText = clean
          .slice(0, m.index)
          .replace(/<style\b[\s\S]*?<\/style>/gi, '')
          .replace(/<head\b[\s\S]*?<\/head>/gi, '')
          .replace(/<[^>]+>/g, ' ')
          .replace(/&nbsp;|&#160;/gi, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        if (beforeVisibleText.length < 4) continue;

        clean = clean.replace(re, (match) => {
          const trailingEnd = match.match(/(<\/body>\s*<\/html>\s*$|<\/body>\s*$)/i);
          if (trailingEnd) {
            const inner = match.slice(0, match.length - trailingEnd[0].length);
            return `<details class="tiiny-quote-collapse"><summary title="Show quoted history">•••</summary>${inner}</details>${trailingEnd[0]}`;
          }
          return `<details class="tiiny-quote-collapse"><summary title="Show quoted history">•••</summary>${match}</details>`;
        });
        break;
      }
    }
  }

  if (/<head[\s>]/i.test(clean)) {
    clean = clean.replace(/<head([^>]*)>/i, `<head$1>${baseHead}`);
  } else if (/<html[\s>]/i.test(clean)) {
    clean = clean.replace(/<html([^>]*)>/i, `<html$1><head>${baseHead}</head>`);
  } else {
    clean = `<!doctype html><html><head>${baseHead}</head><body>${clean}</body></html>`;
  }

  return clean;
}

function renderPlainTextWithLinks(text: string): React.ReactNode[] {
  const urlRegex = /(https?:\/\/[^\s<>()]+[^\s<>().,;:'"!?\]])/g;
  const parts = text.split(urlRegex);
  return parts.map((part, idx) => {
    if (part.startsWith('http://') || part.startsWith('https://')) {
      const display = part.length > 72 ? `${part.slice(0, 68)}…` : part;
      return (
        <a
          key={idx}
          href={part}
          target="_blank"
          rel="noreferrer"
          style={{
            color: 'var(--state-info)',
            textDecoration: 'none',
            overflowWrap: 'anywhere',
            wordBreak: 'break-all',
          }}
          title={part}
        >
          {display}
        </a>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function splitQuotedPlainText(text: string): { main: string; quoted: string | null } {
  const lines = text.split('\n');
  const markerPatterns = [
    /^On\s+.{6,140}\s+wrote:\s*$/i,
    /^-{4,}\s*Original Message\s*-{4,}$/i,
    /^-{5,}\s*Forwarded message\s*-{5,}$/i,
    /^在\s*.{4,100}写道[:：]\s*$/,
    /^发件人[:：]\s*.+$/,
    /^From:\s*.+<[^>]+>\s*$/i,
  ];

  for (let i = 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (markerPatterns.some((re) => re.test(trimmed))) {
      const main = lines.slice(0, i).join('\n').trimEnd();
      const quoted = lines.slice(i).join('\n').trim();
      if (main.length > 0 && quoted.length > 0) {
        return { main, quoted };
      }
    }
    if (
      trimmed.startsWith('>') &&
      i + 2 < lines.length &&
      lines[i + 1].trim().startsWith('>') &&
      lines[i + 2].trim().startsWith('>')
    ) {
      const main = lines.slice(0, i).join('\n').trimEnd();
      const quoted = lines.slice(i).join('\n').trim();
      if (main.length > 0 && quoted.length > 0) {
        return { main, quoted };
      }
    }
  }
  return { main: text, quoted: null };
}

export const EmailBody: React.FC<Props> = ({ bodyText, bodyHtml }) => {
  const hasHtml = Boolean(bodyHtml && bodyHtml.trim().length > 0);
  const [viewMode, setViewMode] = useState<'html' | 'text'>(hasHtml ? 'html' : 'text');
  const [quoteExpanded, setQuoteExpanded] = useState<boolean>(false);
  const [iframeHeight, setIframeHeight] = useState<number>(240);
  const [iframeLoaded, setIframeLoaded] = useState<boolean>(false);
  const [showSkeleton, setShowSkeleton] = useState<boolean>(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const prevBodyHtmlRef = useRef<string | null>(bodyHtml);

  useEffect(() => {
    setViewMode(hasHtml ? 'html' : 'text');
    setQuoteExpanded(false);
    // Only reset iframeLoaded when bodyHtml actually changed after mount — avoids racing fast srcDoc onLoad into permanent opacity: 0
    if (prevBodyHtmlRef.current !== bodyHtml) {
      prevBodyHtmlRef.current = bodyHtml;
      setIframeLoaded(false);
    }
    setShowSkeleton(false);
    if (!hasHtml) return;
    // Delay skeleton so fast local srcDoc loads never blink gray bars
    const t = setTimeout(() => setShowSkeleton(true), 180);
    // Safety net: if srcDoc already finished loading synchronously, mark loaded immediately
    const doc = iframeRef.current?.contentDocument;
    if (doc && doc.readyState === 'complete' && (doc.body?.innerHTML?.length || 0) > 0) {
      measureIframe();
      setIframeLoaded(true);
      setShowSkeleton(false);
    }
    return () => clearTimeout(t);
  }, [hasHtml, bodyHtml]);

  const srcDoc = useMemo(() => (hasHtml && bodyHtml ? sanitizeEmailHtml(bodyHtml) : ''), [hasHtml, bodyHtml]);
  // Keep every hook above the HTML early-return below; otherwise switching to
  // plain text changes the hook count and React throws error #310.
  const { main, quoted } = useMemo(() => splitQuotedPlainText(bodyText), [bodyText]);

  const measureIframe = () => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    try {
      const doc = iframe.contentDocument;
      if (!doc) return;
      const prevHeight = iframe.style.height;
      iframe.style.height = '0px';
      const h = Math.max(
        doc.body?.scrollHeight || 0,
        doc.documentElement?.scrollHeight || 0,
        44
      );
      const nextHeight = Math.min(h + 16, 40000);
      iframe.style.height = prevHeight;
      setIframeHeight(nextHeight);
    } catch {
      // ignore cross-origin guard
    }
  };

  if (viewMode === 'html' && hasHtml) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div
          style={{
            background: '#ffffff',
            borderRadius: 'var(--radius-10)',
            padding: '10px 8px',
            overflow: 'hidden',
            position: 'relative',
            minHeight: iframeLoaded ? undefined : 160,
          }}
        >
          {!iframeLoaded && showSkeleton && (
            <div style={{ padding: '12px 10px', display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="tiiny-skeleton" style={{ height: 14, width: '55%' }} />
              <div className="tiiny-skeleton" style={{ height: 12, width: '92%' }} />
              <div className="tiiny-skeleton" style={{ height: 12, width: '84%' }} />
              <div className="tiiny-skeleton" style={{ height: 12, width: '68%' }} />
            </div>
          )}
          <iframe
            ref={iframeRef}
            title="Email content"
            sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
            srcDoc={srcDoc}
            onLoad={() => {
              measureIframe();
              setIframeLoaded(true);
              setShowSkeleton(false);
              // Re-measure after external images finish loading
              const doc = iframeRef.current?.contentDocument;
              if (doc) {
                doc.querySelectorAll('img').forEach((img) => {
                  img.addEventListener('load', measureIframe, { once: true });
                  img.addEventListener('error', measureIframe, { once: true });
                });
                doc.querySelectorAll('details.tiiny-quote-collapse').forEach((det) => {
                  det.addEventListener('toggle', () => setTimeout(measureIframe, 30));
                });
              }
              setTimeout(measureIframe, 350);
              setTimeout(measureIframe, 1200);
            }}
            style={{
              width: '100%',
              height: iframeLoaded ? iframeHeight : showSkeleton ? 0 : iframeHeight,
              border: 'none',
              display: 'block',
              background: '#ffffff',
              colorScheme: 'light',
              opacity: iframeLoaded ? 1 : 0,
              transition: showSkeleton ? 'opacity 140ms ease' : 'none',
            }}
          />
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            style={{ color: 'var(--text-tertiary)', height: 22 }}
            onClick={() => setViewMode('text')}
          >
            View plain text
          </button>
        </div>
      </div>
    );
  }


  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div
        style={{
          font: 'var(--Body2)',
          color: 'var(--text-primary)',
          whiteSpace: 'pre-wrap',
          lineHeight: '23px',
          overflowWrap: 'anywhere',
          wordBreak: 'break-word',
        }}
      >
        {renderPlainTextWithLinks(main)}
      </div>
      {quoted && (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 8 }}>
          <button
            type="button"
            className="chip-btn"
            style={{ height: 22, padding: '0 10px', letterSpacing: 1, fontWeight: 600 }}
            onClick={() => setQuoteExpanded((v) => !v)}
            title={quoteExpanded ? 'Hide quoted history' : 'Show quoted history'}
          >
            {quoteExpanded ? 'Hide quoted history' : '•••'}
          </button>
          {quoteExpanded && (
            <div
              style={{
                width: '100%',
                borderLeft: '2px solid var(--border-default)',
                paddingLeft: 12,
                font: 'var(--Body2)',
                color: 'var(--text-secondary)',
                whiteSpace: 'pre-wrap',
                lineHeight: '22px',
                overflowWrap: 'anywhere',
                wordBreak: 'break-word',
              }}
            >
              {renderPlainTextWithLinks(quoted)}
            </div>
          )}
        </div>
      )}

      {hasHtml && (
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            style={{ color: 'var(--text-tertiary)', height: 22 }}
            onClick={() => setViewMode('html')}
          >
            View rich email
          </button>
        </div>
      )}
    </div>
  );
};
