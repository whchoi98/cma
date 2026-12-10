// The agent's text as Markdown, drawn the way a terminal draws it. Raw HTML in the text is
// never turned into elements (react-markdown shows it as text), links open only http and
// https addresses, and no element gets an inline style (the page's CSP forbids them).
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

// The address to open for a link, or null when it is not an absolute http or https URL.
export function safeHref(href) {
  if (typeof href !== 'string') return null;
  const value = href.trim();
  if (!/^https?:\/\/[^/]/i.test(value)) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? value : null;
  } catch {
    return null;
  }
}

export function ExternalLink({ href, children, className }) {
  const safe = safeHref(href);
  if (!safe) return <span className={className}>{children}</span>;
  return (
    <a className={className} href={safe} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

// A table cell's alignment arrives as an inline style; it becomes a class.
const cell = (Tag) =>
  function Cell({ node, style, children, ...rest }) {
    const align = style?.textAlign;
    return (
      <Tag {...rest} className={align ? `align-${align}` : undefined}>
        {children}
      </Tag>
    );
  };

const components = {
  a: ({ node, href, children }) => <ExternalLink href={href}>{children}</ExternalLink>,
  // The page loads pictures from its own origin only, so a picture is a link to it.
  img: ({ node, src, alt }) => <ExternalLink href={src}>{alt || src}</ExternalLink>,
  table: ({ node, children }) => (
    <div className="md-table">
      <table>{children}</table>
    </div>
  ),
  td: cell('td'),
  th: cell('th'),
};

// Korean text writes ranges with one tilde (12~13일), so only `~~text~~` strikes text out.
const plugins = [[remarkGfm, { singleTilde: false }]];

export function Markdown({ text }) {
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={plugins} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
}
