import React from 'react';

interface Props {
  content: string;
  compact?: boolean;
  onCitationClick?: (refIndex: number) => void;
}

/**
 * Strips raw Markdown syntax (*, **, #, `) for plain single-line previews (e.g. inbox list rows).
 */
export function stripMarkdown(raw: string): string {
  return raw
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/(^|[\s(])\*([^*\n]+?)\*(?=[\s).,;:!?]|$)/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s*[-*•]\s+/gm, '')
    .trim();
}

/**
 * Renders inline Markdown (**bold**, *italic*, `code`, and optional clickable [1] citation chips)
 * strictly as safe React elements (no dangerouslySetInnerHTML).
 */
export function renderInlineMarkdown(
  text: string,
  onCitationClick?: (refIndex: number) => void
): React.ReactNode[] {
  const tokenRegex = /(\*\*[^*\n]+?\*\*|__[^_\n]+?__|`[^`\n]+?`|\*[^*\n]+?\*|\[\d+\])/g;
  const parts = text.split(tokenRegex);

  return parts.map((part, idx) => {
    if (!part) return null;

    if ((part.startsWith('**') && part.endsWith('**')) || (part.startsWith('__') && part.endsWith('__'))) {
      return (
        <strong key={idx} style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
          {part.slice(2, -2)}
        </strong>
      );
    }

    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={idx}
          style={{
            fontFamily: 'var(--font-family-code)',
            fontSize: '0.92em',
            background: 'var(--fill-hover)',
            padding: '1px 5px',
            borderRadius: 'var(--radius-4)',
            color: 'var(--text-primary)',
          }}
        >
          {part.slice(1, -1)}
        </code>
      );
    }

    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      return (
        <em key={idx} style={{ fontStyle: 'italic' }}>
          {part.slice(1, -1)}
        </em>
      );
    }

    const citeMatch = part.match(/^\[(\d+)\]$/);
    if (citeMatch) {
      const refNum = Number(citeMatch[1]);
      if (onCitationClick) {
        return (
          <button
            key={idx}
            type="button"
            onClick={() => onCitationClick(refNum)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              height: 18,
              minWidth: 18,
              padding: '0 5px',
              margin: '0 2px',
              borderRadius: 'var(--radius-6)',
              border: 'none',
              background: 'var(--blue-10, rgba(0, 136, 255, 0.12))',
              color: 'var(--state-info)',
              fontSize: 11,
              fontWeight: 600,
              cursor: 'pointer',
              verticalAlign: 'baseline',
            }}
            title={`Open source [${refNum}]`}
          >
            {refNum}
          </button>
        );
      }
      return (
        <span
          key={idx}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            padding: '0 5px',
            margin: '0 2px',
            borderRadius: 'var(--radius-6)',
            background: 'var(--blue-10, rgba(0, 136, 255, 0.12))',
            color: 'var(--state-info)',
            fontSize: 11,
            fontWeight: 600,
          }}
        >
          {refNum}
        </span>
      );
    }

    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

type Block =
  | { type: 'heading'; text: string }
  | { type: 'ul'; items: string[] }
  | { type: 'ol'; items: string[] }
  | { type: 'p'; lines: string[] };

function parseBlocks(content: string): Block[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const headingMatch = line.match(/^#{1,6}\s+(.+)$/);
    if (headingMatch) {
      blocks.push({ type: 'heading', text: headingMatch[1].trim() });
      continue;
    }

    const ulMatch = line.match(/^[-*•]\s+(.+)$/);
    if (ulMatch) {
      const prev = blocks[blocks.length - 1];
      if (prev && prev.type === 'ul') {
        prev.items.push(ulMatch[1].trim());
      } else {
        blocks.push({ type: 'ul', items: [ulMatch[1].trim()] });
      }
      continue;
    }

    const olMatch = line.match(/^\d+[.)]\s+(.+)$/);
    if (olMatch) {
      const prev = blocks[blocks.length - 1];
      if (prev && prev.type === 'ol') {
        prev.items.push(olMatch[1].trim());
      } else {
        blocks.push({ type: 'ol', items: [olMatch[1].trim()] });
      }
      continue;
    }

    const prev = blocks[blocks.length - 1];
    if (prev && prev.type === 'p') {
      prev.lines.push(line);
    } else {
      blocks.push({ type: 'p', lines: [line] });
    }
  }

  return blocks;
}

export const MarkdownText: React.FC<Props> = ({ content, compact = false, onCitationClick }) => {
  const blocks = parseBlocks(content || '');
  const baseFont = compact ? 'var(--Label-regular)' : 'var(--Body2)';
  const lineHeight = compact ? '19px' : '22px';

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: compact ? 6 : 8,
        font: baseFont,
        lineHeight,
        color: compact ? 'var(--text-secondary)' : 'var(--text-primary)',
      }}
    >
      {blocks.map((block, bIdx) => {
        if (block.type === 'heading') {
          return (
            <div
              key={bIdx}
              style={{
                fontWeight: 600,
                color: 'var(--text-primary)',
                marginTop: bIdx > 0 ? 2 : 0,
              }}
            >
              {renderInlineMarkdown(block.text, onCitationClick)}
            </div>
          );
        }

        if (block.type === 'ul') {
          return (
            <ul
              key={bIdx}
              style={{
                margin: 0,
                paddingLeft: 18,
                display: 'flex',
                flexDirection: 'column',
                gap: compact ? 4 : 5,
              }}
            >
              {block.items.map((item, i) => (
                <li key={i} style={{ paddingLeft: 2 }}>
                  {renderInlineMarkdown(item, onCitationClick)}
                </li>
              ))}
            </ul>
          );
        }

        if (block.type === 'ol') {
          return (
            <ol
              key={bIdx}
              style={{
                margin: 0,
                paddingLeft: 20,
                display: 'flex',
                flexDirection: 'column',
                gap: compact ? 4 : 6,
              }}
            >
              {block.items.map((item, i) => (
                <li key={i} style={{ paddingLeft: 2 }}>
                  {renderInlineMarkdown(item, onCitationClick)}
                </li>
              ))}
            </ol>
          );
        }

        return (
          <p key={bIdx} style={{ margin: 0 }}>
            {block.lines.map((l, i) => (
              <React.Fragment key={i}>
                {i > 0 && <br />}
                {renderInlineMarkdown(l, onCitationClick)}
              </React.Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
};
