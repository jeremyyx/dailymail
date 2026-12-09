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
    </style>
  `;

  // Neutralize @media (prefers-color-scheme: dark) inside HTML emails so light-mode Tiiny Mail never renders black cards
  clean = clean.replace(/prefers-color-scheme\s*:\s*dark/gi, 'prefers-color-scheme: disabled-dark');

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

export const EmailBody: React.FC<Props> = ({ bodyText, bodyHtml }) => {
  const hasHtml = Boolean(bodyHtml && bodyHtml.trim().length > 0);
  const [viewMode, setViewMode] = useState<'html' | 'text'>(hasHtml ? 'html' : 'text');
  const [iframeHeight, setIframeHeight] = useState<number>(240);
  const [iframeLoaded, setIframeLoaded] = useState<boolean>(false);
  const [showSkeleton, setShowSkeleton] = useState<boolean>(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    setViewMode(hasHtml ? 'html' : 'text');
    setIframeLoaded(false);
    setShowSkeleton(false);
    if (!hasHtml) return;
    // Delay skeleton so fast local srcDoc loads never blink gray bars
    const t = setTimeout(() => setShowSkeleton(true), 180);
    return () => clearTimeout(t);
  }, [hasHtml, bodyHtml]);

  const srcDoc = useMemo(() => (hasHtml && bodyHtml ? sanitizeEmailHtml(bodyHtml) : ''), [hasHtml, bodyHtml]);

  const measureIframe = () => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    try {
      const doc = iframe.contentDocument;
      if (!doc) return;
      const h = Math.max(
        doc.body?.scrollHeight || 0,
        doc.documentElement?.scrollHeight || 0,
        80
      );
      setIframeHeight(Math.min(h + 16, 6000));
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
        {renderPlainTextWithLinks(bodyText)}
      </div>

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
