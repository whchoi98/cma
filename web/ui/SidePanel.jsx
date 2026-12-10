// The panel on the right: the files the agent saved, the skills it can use and the MCP
// servers it is connected to. Names (a file, a skill, a server) are set in the terminal's
// face, what is said about them in the frame's.
import { fileUrl } from './api.js';
import { STRINGS, regionName, t } from './i18n.js';

// What the server sends as an image to show in the page (files.js); everything else,
// SVG and HTML included, is a download.
const IMAGE = /\.(png|jpe?g|gif|webp)$/i;
export const isImage = (name) => typeof name === 'string' && IMAGE.test(name);

// `812 B`, `47.2 kB`, `3.4 MB`; nothing for a size that is not known.
export function formatSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function Files({ sessionId, files, failed }) {
  if (!sessionId) return <p className="panel-note">{t('files.closed')}</p>;
  return (
    <>
      {failed ? (
        <p className="panel-note is-error" role="alert">
          {t('files.failed')}
        </p>
      ) : null}
      {files && files.length === 0 && !failed ? <p className="panel-note">{t('files.empty')}</p> : null}
      {files && files.length > 0 ? (
        <ul className="file-list">
          {files.map((file) => {
            const url = fileUrl(sessionId, file.name);
            return (
              <li key={file.name} className="file">
                <div className="file-line">
                  <a className="file-name" href={url} download>
                    {file.name}
                  </a>
                  <span className="file-size">{formatSize(file.size)}</span>
                </div>
                {isImage(file.name) ? (
                  <a className="file-preview" href={url} target="_blank" rel="noopener" aria-label={t('files.open', { name: file.name })}>
                    <img src={url} alt={file.name} loading="lazy" />
                  </a>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </>
  );
}

// `files` is the list of the open session, null until it has arrived. `onSkill(name)` puts
// the skill in the prompt.
export function SidePanel({ sessionId, files, filesFailed = false, skills, mcp, regions, onRefresh, onSkill }) {
  const about = (name) => (Object.hasOwn(STRINGS.en, `mcp.${name}`) ? t(`mcp.${name}`) : '');
  const servers = mcp ?? [];
  return (
    <aside className="panel" aria-label={t('panel.label')}>
      <section className="panel-section" aria-labelledby="panel-files">
        <div className="panel-head">
          <h2 id="panel-files">{t('files.title')}</h2>
          {sessionId ? (
            <button type="button" className="text-button" onClick={onRefresh}>
              {t('files.refresh')}
            </button>
          ) : null}
        </div>
        <p className="panel-note">{t('files.note')}</p>
        <Files sessionId={sessionId} files={files} failed={filesFailed} />
      </section>
      <section className="panel-section" aria-labelledby="panel-skills">
        <div className="panel-head">
          <h2 id="panel-skills">{t('skills.title')}</h2>
        </div>
        {skills && skills.length > 0 ? (
          <ul className="skill-list">
            {skills.map((skill) => (
              <li key={skill.name}>
                <button type="button" className="skill-name" title={t('skills.fill', { name: skill.name })} onClick={() => onSkill?.(skill.name)}>
                  {`/${skill.name}`}
                </button>
                {skill.description ? <p className="skill-about">{skill.description}</p> : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="panel-note">{t('skills.empty')}</p>
        )}
      </section>
      <section className="panel-section" aria-labelledby="panel-mcp">
        <div className="panel-head">
          <h2 id="panel-mcp">{t('mcp.title')}</h2>
        </div>
        <dl className="mcp-list">
          {servers.map((server) => (
            <div key={server.name} className="mcp-item">
              <dt>{server.name}</dt>
              <dd>{about(server.name)}</dd>
            </div>
          ))}
        </dl>
        {servers.some((server) => server.name === 'web') ? <p className="panel-note">{t('mcp.webRegion', { region: regionName(regions?.webSearch) })}</p> : null}
      </section>
    </aside>
  );
}
